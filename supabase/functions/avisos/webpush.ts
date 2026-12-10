// Web Push sin dependencias: VAPID (RFC 8292) y cifrado aes128gcm (RFC 8291)
// con WebCrypto, que existe igual en Deno (Supabase) y en Node. Asi se puede
// probar fuera de Supabase descifrando con una implementacion independiente.
//
// Este archivo se copia dentro de cada funcion que lo usa: Supabase despliega
// cada funcion como una unidad independiente.

const te = new TextEncoder();

export function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function deB64u(s: string): Uint8Array {
  const r = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(r + '='.repeat((4 - (r.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function unir(...partes: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(partes.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of partes) { out.set(p, o); o += p.length; }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}

export interface Vapid { privada: CryptoKey; publica: string; sujeto: string }

/** La clave VAPID se guarda como JWK (secreto de Supabase); la publica sale de x,y. */
export async function cargarVapid(jwkTexto: string, sujeto: string): Promise<Vapid> {
  const jwk = JSON.parse(jwkTexto);
  const privada = await crypto.subtle.importKey(
    'jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const publica = b64u(unir(new Uint8Array([4]), deB64u(jwk.x), deB64u(jwk.y)));
  return { privada, publica, sujeto };
}

async function jwtVapid(endpoint: string, v: Vapid): Promise<string> {
  const cab = b64u(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const cuerpo = b64u(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: v.sujeto,
  })));
  // WebCrypto firma ECDSA en formato r||s (64 bytes): justo lo que pide JWS
  const firma = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, v.privada, te.encode(`${cab}.${cuerpo}`));
  return `${cab}.${cuerpo}.${b64u(firma)}`;
}

/** Cifra el mensaje para una suscripcion (RFC 8291, un solo registro). */
export async function cifrar(mensaje: Uint8Array, p256dh: string, auth: string): Promise<Uint8Array> {
  const uaPublica = deB64u(p256dh);
  const secretoAuth = deB64u(auth);

  const par = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublica = new Uint8Array(await crypto.subtle.exportKey('raw', par.publicKey));
  const claveUa = await crypto.subtle.importKey(
    'raw', uaPublica, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const compartido = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: claveUa }, par.privateKey, 256));

  const ikm = await hkdf(secretoAuth, compartido,
    unir(te.encode('WebPush: info\0'), uaPublica, asPublica), 32);
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(sal, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(sal, ikm, te.encode('Content-Encoding: nonce\0'), 12);

  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marca el ultimo (y unico) registro
  const cifrado = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, k, unir(mensaje, new Uint8Array([2]))));

  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return unir(sal, rs, new Uint8Array([asPublica.length]), asPublica, cifrado);
}

export interface Suscripcion { endpoint: string; p256dh: string; auth: string }

/**
 * Manda un aviso. `vencida` es true cuando el servicio de push dice que la
 * suscripcion ya no existe (404/410): el telefono la borro y hay que olvidarla.
 */
export async function enviarPush(s: Suscripcion, datos: unknown, v: Vapid, ttl = 12 * 3600) {
  const cuerpo = await cifrar(te.encode(JSON.stringify(datos)), s.p256dh, s.auth);
  const r = await fetch(s.endpoint, {
    method: 'POST',
    headers: {
      TTL: String(ttl),
      Urgency: 'normal',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${await jwtVapid(s.endpoint, v)}, k=${v.publica}`,
    },
    body: cuerpo,
  });
  const texto = r.ok ? '' : (await r.text()).slice(0, 200);
  return { ok: r.ok, estado: r.status, vencida: r.status === 404 || r.status === 410, texto };
}
