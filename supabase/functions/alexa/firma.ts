// Verifica que un pedido venga de verdad de Amazon (Alexa).
//
// Amazon firma cada pedido a una skill: manda la URL de su certificado en
// SignatureCertChainUrl y la firma del cuerpo en Signature-256. Sin revisarlo,
// cualquiera que conozca la direccion de la funcion podria escribir en la
// lista o leer los gastos. Se comprueba:
//   1. que la URL del certificado sea de Amazon (s3.amazonaws.com/echo.api/),
//   2. que el certificado este vigente y sea para echo-api.amazon.com,
//   3. que la firma del cuerpo cuadre con la clave del certificado,
//   4. (en index.ts) que la hora del pedido sea de hace menos de 150 s.
//
// Sin dependencias: un lector minimo de DER y WebCrypto, que existen igual en
// Deno (Supabase) y en Node, asi se prueba fuera de Supabase.

// ---------------------------------------------------------------- DER

interface Nodo { tag: number; ini: number; fin: number; cont: number }

function leer(b: Uint8Array, p: number): Nodo {
  const tag = b[p];
  let largo = b[p + 1];
  let cont = p + 2;
  if (largo & 0x80) {
    const n = largo & 0x7f;
    largo = 0;
    for (let i = 0; i < n; i++) largo = largo * 256 + b[p + 2 + i];
    cont = p + 2 + n;
  }
  return { tag, ini: p, fin: cont + largo, cont };
}

function hijos(b: Uint8Array, n: Nodo): Nodo[] {
  const out: Nodo[] = [];
  for (let p = n.cont; p < n.fin;) { const h = leer(b, p); out.push(h); p = h.fin; }
  return out;
}

function fecha(b: Uint8Array, n: Nodo): Date {
  const s = new TextDecoder().decode(b.subarray(n.cont, n.fin));
  // UTCTime (0x17): YYMMDDHHMMSSZ; GeneralizedTime (0x18): YYYYMMDDHHMMSSZ
  const iso = n.tag === 0x17
    ? `${Number(s.slice(0, 2)) >= 50 ? '19' : '20'}${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:${s.slice(10, 12)}Z`
    : `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`;
  return new Date(iso);
}

const OID_SAN = [0x55, 0x1d, 0x11]; // 2.5.29.17

export interface Certificado { spki: Uint8Array; desde: Date; hasta: Date; nombres: string[] }

/** Lo que hace falta de un certificado X.509: clave, vigencia y nombres (SAN). */
export function leerCertificado(der: Uint8Array): Certificado {
  const cert = leer(der, 0);
  const tbs = hijos(der, cert)[0];
  const c = hijos(der, tbs);
  const i = c[0].tag === 0xa0 ? 1 : 0; // [0] version, opcional
  // serial, algoritmo, emisor, vigencia, sujeto, clave publica, [3] extensiones
  const [desde, hasta] = hijos(der, c[i + 3]).map((n) => fecha(der, n));
  const spkiNodo = c[i + 5];
  const nombres: string[] = [];
  const ext = c.find((n) => n.tag === 0xa3);
  if (ext) {
    for (const e of hijos(der, hijos(der, ext)[0])) {
      const partes = hijos(der, e);
      const oid = der.subarray(partes[0].cont, partes[0].fin);
      if (oid.length !== 3 || oid.some((x, k) => x !== OID_SAN[k])) continue;
      const valor = partes[partes.length - 1]; // OCTET STRING con el SAN dentro
      for (const g of hijos(der, leer(der, valor.cont))) {
        if (g.tag === 0x82) nombres.push(new TextDecoder().decode(der.subarray(g.cont, g.fin)));
      }
    }
  }
  return { spki: der.slice(spkiNodo.ini, spkiNodo.fin), desde, hasta, nombres };
}

/** El primer certificado de una cadena PEM, en DER. */
export function primerPem(pem: string): Uint8Array {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);
  if (!m) throw new Error('certificado ilegible');
  const bin = atob(m[1].replace(/\s+/g, ''));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

// ---------------------------------------------------------------- reglas de Amazon

/** La URL del certificado tiene que ser de Amazon, con la forma exacta que Amazon exige. */
export function urlCertificadoValida(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  // URL normaliza "/echo.api/../" y el esquema y host a minusculas
  return u.protocol === 'https:'
    && u.hostname === 's3.amazonaws.com'
    && (u.port === '' || u.port === '443')
    && u.pathname.startsWith('/echo.api/');
}

const cacheCert = new Map<string, Certificado>();

/**
 * Devuelve null si el pedido es de Amazon, o el motivo del rechazo.
 * `traer` se inyecta para poder probarlo sin internet.
 */
export async function verificarFirma(
  cuerpo: Uint8Array, urlCert: string | null, firma64: string | null,
  traer: (u: string) => Promise<string> = (u) => fetch(u).then((r) => r.text()),
  ahora = new Date(),
): Promise<string | null> {
  if (!urlCert || !firma64) return 'faltan las cabeceras de firma';
  if (!urlCertificadoValida(urlCert)) return 'URL de certificado ajena a Amazon';

  let cert = cacheCert.get(urlCert);
  if (!cert) {
    try { cert = leerCertificado(primerPem(await traer(urlCert))); }
    catch (e) { return 'no se pudo leer el certificado: ' + String(e).slice(0, 80); }
    cacheCert.set(urlCert, cert);
  }
  if (ahora < cert.desde || ahora > cert.hasta) return 'certificado vencido';
  if (!cert.nombres.includes('echo-api.amazon.com')) return 'el certificado no es de echo-api.amazon.com';

  try {
    const clave = await crypto.subtle.importKey(
      'spki', cert.spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const firma = Uint8Array.from(atob(firma64), (ch) => ch.charCodeAt(0));
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', clave, firma, cuerpo);
    return ok ? null : 'firma invalida';
  } catch (e) {
    return 'no se pudo verificar la firma: ' + String(e).slice(0, 80);
  }
}
