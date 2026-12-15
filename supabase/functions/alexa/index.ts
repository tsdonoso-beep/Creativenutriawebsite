// alexa · la skill "la nutria": la Nutria App por voz, y cocina con Gemini.
//
// "Alexa, pídele a la nutria que agregue leche"        -> Lista de compras
// "Alexa, pregúntale a la nutria qué planta toca regar" -> Plantinutrias
// "Alexa, pregúntale a la nutria cuánto llevamos gastado"
// "Alexa, pregúntale a la nutria cómo hago ají de gallina" -> Gemini
//
// Seguridad: solo se atienden pedidos firmados por Amazon (firma.ts), de hace
// menos de 150 s y de NUESTRA skill (configuracion.alexa_skill_id). Cualquier
// otra skill que apunte aqui queda anotada en alexa_registro y no recibe nada.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { verificarFirma } from './firma.ts';

const MODELO = Deno.env.get('GEMINI_MODEL') || 'gemini-3.1-flash-lite-preview';

/** Las mismas claves que usa la lectura de boletas (GEMINI_API_KEY, _2, ...). */
function clavesGemini(): string[] {
  const out: string[] = [];
  for (const n of ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4', 'GEMINI_API_KEY_5']) {
    for (const k of (Deno.env.get(n) || '').split(',').map((x) => x.trim()).filter(Boolean)) out.push(k);
  }
  return out;
}

// ---------------------------------------------------------------- respuestas

/**
 * 'abierta' (lo normal): responde y deja la conversacion abierta sin volver a
 * preguntar, para encadenar otra orden sin repetir "la nutria". Hace falta:
 * con la sesion cerrada, "como hago arroz con pollo" lo contesta la Alexa
 * normal, que no tiene recetas en este idioma y region.
 * 'preguntar': espera una respuesta y la vuelve a pedir si no llega.
 * 'cerrar': solo para "para" y "cancela".
 */
const decir = (texto: string, modo: 'abierta' | 'preguntar' | 'cerrar' = 'abierta') => new Response(JSON.stringify({
  version: '1.0',
  response: {
    outputSpeech: { type: 'PlainText', text: texto },
    ...(modo === 'preguntar' ? { reprompt: { outputSpeech: { type: 'PlainText', text: '¿Qué más necesitas?' } } } : {}),
    shouldEndSession: modo === 'cerrar',
  },
}), { headers: { 'Content-Type': 'application/json' } });

const rechazo = (s = 400) => new Response('', { status: s });

/** 94.11 -> "94 soles con 11 céntimos", como se dice en voz alta. */
function soles(n: number): string {
  const total = Math.round(Math.abs(n) * 100);
  const s = Math.floor(total / 100), c = total % 100;
  const parteS = s === 1 ? '1 sol' : `${s} soles`;
  return c ? `${parteS} con ${c} céntimos` : parteS;
}

const sinTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const lista = (xs: string[]) => xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;

function hoyLima() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, periodo: `${p.year}-${p.month}` };
}

function valorSlot(intent: any, nombre: string): string {
  const s = intent?.slots?.[nombre];
  const r = s?.resolutions?.resolutionsPerAuthority?.find((x: any) => x.status?.code === 'ER_SUCCESS_MATCH');
  return (r?.values?.[0]?.value?.name || s?.value || '').trim();
}

// ---------------------------------------------------------------- Gemini

async function preguntarGemini(pregunta: string): Promise<string> {
  const claves = clavesGemini();
  if (!claves.length) return 'Todavía no tengo una clave de Gemini para responder eso.';
  const instruccion =
    'Eres la asistente de cocina de una casa en Lima, Perú. Tu respuesta la lee Alexa en voz alta: ' +
    'escribe en español peruano, en frases cortas, sin markdown, sin viñetas, sin emojis y en máximo 90 palabras. ' +
    'Si es una receta, di primero los ingredientes clave y luego los pasos en orden. ' +
    'Si no es de cocina o comida, responde igual pero muy breve.';
  // Alexa espera unos 8 s: se corta antes para alcanzar a decir algo
  const corte = AbortSignal.timeout(6500);
  const inicio = Math.floor(Math.random() * claves.length);
  for (let i = 0; i < claves.length; i++) {
    const k = claves[(inicio + i) % claves.length];
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent?key=${k}`, {
        method: 'POST', signal: corte,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: instruccion }] },
          contents: [{ role: 'user', parts: [{ text: pregunta }] }],
          generationConfig: { maxOutputTokens: 400, temperature: 0.6 },
        }),
      });
      if (r.status === 429) continue; // esa clave llego a su limite: la siguiente
      const j = await r.json();
      const texto = (j.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('').trim();
      if (texto) return texto.replace(/[*#_`]/g, '');
    } catch (e) {
      if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError') break;
    }
  }
  return 'Me demoré en pensar la respuesta. Pregúntame de nuevo, por favor.';
}

// ---------------------------------------------------------------- intenciones

async function agregar(supa: any, producto: string) {
  if (!producto) return decir('¿Qué quieres que agregue a la lista?', 'preguntar');
  const nombres = producto.split(/,| y | e /).map((x) => x.trim()).filter(Boolean)
    .map((x) => x[0].toUpperCase() + x.slice(1));
  const { count } = await supa.from('lista_items').select('id', { count: 'exact', head: true });
  const filas = nombres.map((nombre, i) => ({ client_uuid: crypto.randomUUID(), nombre, orden: (count || 0) + i }));
  const { error } = await supa.from('lista_items').insert(filas);
  if (error) return decir('No pude agregarlo a la lista. Inténtalo de nuevo.');
  return decir(`Listo, agregué ${lista(nombres.map((n) => n.toLowerCase()))} a la lista.`);
}

async function leerLista(supa: any) {
  const { data } = await supa.from('lista_items').select('nombre').eq('comprado', false).order('orden');
  const xs = (data || []).map((x: any) => x.nombre.toLowerCase());
  if (!xs.length) return decir('La lista está vacía. No falta nada por comprar.');
  const primeros = xs.slice(0, 8);
  return decir(`En la lista hay ${xs.length === 1 ? 'una cosa' : `${xs.length} cosas`}: ${lista(primeros)}` +
    (xs.length > 8 ? `, y ${xs.length - 8} más.` : '.'));
}

async function plantasHoy(supa: any) {
  const { data } = await supa.from('v_plantas').select('nombre, accion, cantidad_actual, dias_restantes, ultimo_riego').order('orden');
  const ps = data || [];
  const tocan = ps.filter((p: any) => p.dias_restantes != null && p.dias_restantes <= 0);
  const sinFecha = ps.filter((p: any) => p.ultimo_riego == null).map((p: any) => p.nombre);
  let t = tocan.length
    ? 'Hoy toca: ' + lista(tocan.map((p: any) => {
        const que = `${p.accion.toLowerCase()}${p.cantidad_actual ? ' ' + p.cantidad_actual.replace('¾', 'tres cuartos de').replace('½', 'medio').replace(' L', ' litro') : ''}`;
        return `${p.nombre}, ${que}${p.dias_restantes < 0 ? `, que lleva ${-p.dias_restantes} ${p.dias_restantes === -1 ? 'día' : 'días'} de atraso` : ''}`;
      })) + '.'
    : 'Hoy no toca regar ninguna planta.';
  if (sinFecha.length) t += ` Todavía falta la fecha del último riego de ${lista(sinFecha)}.`;
  return decir(t);
}

async function regue(supa: any, dicho: string) {
  if (!dicho) return decir('¿A qué planta regaste?', 'preguntar');
  const { data } = await supa.from('plantas').select('id, nombre, ultimo_riego').eq('activa', true);
  const p = (data || []).find((x: any) => sinTildes(x.nombre) === sinTildes(dicho))
    || (data || []).find((x: any) => sinTildes(dicho).includes(sinTildes(x.nombre)));
  if (!p) return decir(`No encontré una planta llamada ${dicho}.`);
  const { fecha } = hoyLima();
  await supa.from('riegos').insert({ planta_id: p.id, fecha });
  // Igual que regar_planta(): nunca retrocede un riego mas reciente. No se sabe
  // quien hablo, asi que el riego queda sin nombre.
  if (!p.ultimo_riego || fecha >= p.ultimo_riego) {
    await supa.from('plantas').update({ ultimo_riego: fecha, ultimo_por: null }).eq('id', p.id);
  }
  return decir(`Anotado: regaste a ${p.nombre} hoy.`);
}

async function gastos(supa: any) {
  const { periodo } = hoyLima();
  const [t, b] = await Promise.all([
    supa.from('v_resumen_periodo').select('total_pen').eq('periodo', periodo).maybeSingle(),
    supa.from('v_balance_mes').select('nombre, total_pagado, saldo').eq('periodo', periodo),
  ]);
  const total = Number(t.data?.total_pen || 0);
  if (!total) return decir('Este mes todavía no hay gastos registrados.');
  const filas = b.data || [];
  const puso = filas.map((f: any) => `${f.nombre} puso ${soles(Number(f.total_pagado))}`);
  const debe = filas.find((f: any) => Number(f.saldo) < -0.009);
  const cobra = filas.find((f: any) => Number(f.saldo) > 0.009);
  const cuentas = debe && cobra ? `${debe.nombre} le debe a ${cobra.nombre} ${soles(Number(debe.saldo))}.` : 'Están a mano.';
  return decir(`Este mes llevan ${soles(total)}. ${lista(puso)}. ${cuentas}`);
}

async function cocinarConLoComprado(supa: any) {
  const desde = new Date(Date.now() - 21 * 86400e3).toISOString().slice(0, 10);
  const { data } = await supa.from('v_gasto_items').select('nombre, detalle, fecha_gasto')
    .gte('fecha_gasto', desde).order('fecha_gasto', { ascending: false }).limit(60);
  const productos = [...new Set((data || []).map((x: any) => x.detalle ? `${x.nombre} (${x.detalle})` : x.nombre))];
  if (!productos.length) return decir('No tengo boletas con detalle de las últimas semanas. Pregúntame por una receta en concreto.');
  return decir(await preguntarGemini(
    'Estas son las compras de las últimas tres semanas, tal como salen en las boletas (los nombres pueden venir abreviados): ' +
    productos.join('; ') + '. Propón una o dos comidas que se puedan hacer principalmente con eso, y di qué faltaría comprar.'));
}

const AYUDA = 'Puedes pedirme que agregue algo a la lista, que te diga qué hay en la lista, qué planta toca regar, ' +
  'que anote que regaste una planta, cuánto llevan gastado este mes, o preguntarme cualquier cosa de cocina.';

// ---------------------------------------------------------------- servidor

Deno.serve(async (req) => {
  if (req.method !== 'POST') return rechazo(405);
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const crudo = new Uint8Array(await req.arrayBuffer());

  // Pruebas internas: un token que solo vive en Vault reemplaza la firma de
  // Amazon, para probar la skill sin un Echo. Nadie fuera de la base lo conoce.
  const tokenPrueba = req.headers.get('x-nutria-prueba');
  let esPrueba = false;
  if (tokenPrueba) {
    const { data: t } = await supa.rpc('avisos_secreto', { p_nombre: 'alexa_prueba_token' });
    esPrueba = !!t && tokenPrueba === t;
    if (!esPrueba) return rechazo(401);
  } else {
    const motivo = await verificarFirma(crudo, req.headers.get('SignatureCertChainUrl'), req.headers.get('Signature-256'));
    if (motivo) { console.error('alexa: rechazado,', motivo); return rechazo(400); }
  }

  let cuerpo: any;
  try { cuerpo = JSON.parse(new TextDecoder().decode(crudo)); } catch { return rechazo(400); }
  const r = cuerpo.request || {};
  if (!esPrueba && Math.abs(Date.now() - Date.parse(r.timestamp || '')) > 150_000) return rechazo(400);

  // Solo nuestra skill
  const appId = cuerpo.context?.System?.application?.applicationId || cuerpo.session?.application?.applicationId || '';
  const { data: cfg } = await supa.from('configuracion').select('alexa_skill_id').eq('id', 1).single();
  const nuestra = !!cfg?.alexa_skill_id && appId === cfg.alexa_skill_id;
  await supa.from('alexa_registro').insert({
    application_id: appId, tipo: r.type, intencion: r.intent?.name || null, aceptado: nuestra || esPrueba,
  });
  if (!nuestra && !esPrueba) {
    return decir('Esta skill todavía no está habilitada. Avísale a Tomás.');
  }

  if (r.type === 'LaunchRequest') return decir('Hola, soy la nutria. ' + AYUDA + ' ¿Qué necesitas?', 'preguntar');
  if (r.type === 'SessionEndedRequest') return new Response(JSON.stringify({ version: '1.0', response: {} }));
  if (r.type !== 'IntentRequest') return decir('No entendí eso.');

  const intent = r.intent || {};
  try {
    switch (intent.name) {
      case 'AgregarIntent': return await agregar(supa, valorSlot(intent, 'producto'));
      case 'ListaIntent': return await leerLista(supa);
      case 'PlantasIntent': return await plantasHoy(supa);
      case 'RegueIntent': return await regue(supa, valorSlot(intent, 'planta'));
      case 'GastosIntent': return await gastos(supa);
      case 'CocinaIntent': {
        const q = valorSlot(intent, 'pregunta');
        return q ? decir(await preguntarGemini(q)) : decir('¿Qué quieres cocinar?', 'preguntar');
      }
      case 'CocinarCompradoIntent': return await cocinarConLoComprado(supa);
      case 'AMAZON.HelpIntent': return decir(AYUDA + ' ¿Qué necesitas?', 'preguntar');
      case 'AMAZON.StopIntent':
      case 'AMAZON.CancelIntent':
      case 'AMAZON.NavigateHomeIntent': return decir('Listo.', 'cerrar');
      case 'AMAZON.FallbackIntent': return decir('No entendí. ' + AYUDA, 'preguntar');
      default: return decir('No sé hacer eso todavía.');
    }
  } catch (e) {
    console.error('alexa:', intent.name, String(e));
    return decir('Algo falló de mi lado. Inténtalo de nuevo en un rato.');
  }
});
