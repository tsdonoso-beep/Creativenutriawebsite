// avisos · manda los recordatorios de la casa al telefono (Web Push).
//
// Dos formas de llamarla:
//  - pg_cron, cada hora, con el token x-avisos-token. Si la hora de Lima es
//    una de las elegidas en Ajustes de Casa, arma un aviso con lo pendiente
//    (riegos, servicios por vencer, tareas atrasadas) y lo manda a todos los
//    telefonos suscritos.
//  - La app, con la sesion del usuario y { prueba: true, endpoint }, para el
//    boton "Probar aviso": manda uno solo a ese telefono.
//  - La app, con { clave_publica: true }, para suscribirse. La clave publica
//    no es secreta; la privada nunca sale del servidor.
//
// Las claves viven en Vault. La privada VAPID se genera aqui la primera vez.
//
// verify_jwt esta apagado porque el cron no trae un JWT; por eso la sesion
// del usuario se valida aqui contra Auth, no se lee a ciegas.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cargarVapid, enviarPush } from './webpush.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// El "sujeto" VAPID identifica quien manda los avisos ante Apple/Google.
// Se usa la URL de la app y no un correo, para no exponer el de nadie.
const SUJETO = 'https://tsdonoso-beep.github.io/Creativenutriawebsite/';

/** Fecha, hora y periodo en Lima. */
function ahoraLima() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour), periodo: `${p.year}-${p.month}` };
}

/** La clave VAPID desde Vault; si no existe, se crea y se guarda. */
async function vapidDeVault(supa: any) {
  let { data: jwk } = await supa.rpc('avisos_secreto', { p_nombre: 'vapid_jwk' });
  if (!jwk) {
    const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const { d, x, y } = await crypto.subtle.exportKey('jwk', par.privateKey) as any;
    await supa.rpc('avisos_guardar_secreto', { p_nombre: 'vapid_jwk', p_valor: JSON.stringify({ d, x, y }) });
    // Se relee: si otra llamada gano la carrera, vale la suya
    ({ data: jwk } = await supa.rpc('avisos_secreto', { p_nombre: 'vapid_jwk' }));
  }
  if (!jwk) throw new Error('No se pudo leer la clave de los avisos.');
  return cargarVapid(jwk, SUJETO);
}

const dias = (n: number) => (n === 1 ? '1 día' : `${n} días`);

/** Lo pendiente de hoy, una linea por tema. */
async function armarAviso(supa: any, a: any, periodo: string) {
  const lineas: string[] = [];
  let destino = '';
  // Sin "insistir", solo se avisa el dia en que toca; con el, tambien los atrasados
  const toca = (d: number) => d === 0 || (a.avisos_insistir && d < 0);

  if (a.avisos_plantas) {
    const { data } = await supa.from('v_plantas').select('nombre, accion, cantidad_actual, dias_restantes')
      .not('dias_restantes', 'is', null).order('dias_restantes');
    const ps = (data || []).filter((p: any) => toca(p.dias_restantes));
    if (ps.length) {
      lineas.push('🌱 ' + ps.map((p: any) => {
        const que = `${p.accion}${p.cantidad_actual ? ' ' + p.cantidad_actual : ''}`;
        return `${p.nombre} (${p.dias_restantes < 0 ? `atrasada ${dias(-p.dias_restantes)}` : que})`;
      }).join(', '));
      destino ||= './?vista=tareas&seg=plantas';
    }
  }

  if (a.avisos_servicios) {
    const { data } = await supa.from('v_servicios').select('nombre, monto, monto_estimado, dias_faltantes, aviso_dias_antes, estado')
      .eq('periodo', periodo).neq('estado', 'pagado');
    const ss = (data || []).filter((s: any) => s.dias_faltantes === (s.aviso_dias_antes ?? 3) || toca(s.dias_faltantes));
    if (ss.length) {
      lineas.push('🧾 ' + ss.map((s: any) => {
        const d = s.dias_faltantes;
        const cuando = d > 0 ? `vence en ${dias(d)}` : d === 0 ? 'vence hoy' : `venció hace ${dias(-d)}`;
        const m = s.monto ?? s.monto_estimado;
        return `${s.nombre} ${cuando}${m ? ` (S/ ${Number(m).toFixed(2)})` : ''}`;
      }).join(', '));
      destino ||= './?vista=servicios';
    }
  }

  if (a.avisos_tareas) {
    const { data } = await supa.from('v_tareas_pendientes').select('titulo, asignado_nombre, dias_restantes');
    const ts = (data || []).filter((t: any) => toca(t.dias_restantes));
    if (ts.length) {
      lineas.push('🧹 ' + ts.slice(0, 4).map((t: any) =>
        `${t.titulo}${t.asignado_nombre ? ` (${t.asignado_nombre})` : ''}`).join(', ')
        + (ts.length > 4 ? ` y ${ts.length - 4} más` : ''));
      destino ||= './?vista=tareas&seg=tareas';
    }
  }
  return { lineas, destino: destino || './' };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const body = await req.json().catch(() => ({}));
  let vapid;
  try { vapid = await vapidDeVault(supa); } catch (e) { return json({ error: String(e) }, 500); }

  if (body.clave_publica) return json({ clave: vapid.publica });

  // ---- Boton "Probar aviso"
  if (body.prueba) {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await supa.auth.getUser(jwt);
    if (!u?.user?.email) return json({ error: 'Necesitas iniciar sesion.' }, 401);
    const { data: cfg } = await supa.from('configuracion').select('emails_permitidos').eq('id', 1).single();
    if (!(cfg?.emails_permitidos || []).includes(u.user.email.toLowerCase())) {
      return json({ error: 'Sin acceso.' }, 403);
    }
    const { data: s } = await supa.from('push_suscripciones').select('*').eq('endpoint', body.endpoint || '').maybeSingle();
    if (!s) return json({ error: 'Este teléfono no tiene los avisos activos.' }, 404);
    const r = await enviarPush(s, {
      title: 'LA NUTRIA APP', body: '🦦 Así se ven los avisos. Todo listo en este teléfono.',
      url: './?vista=tareas&seg=plantas', tag: 'nutria-prueba',
    }, vapid);
    if (r.vencida) await supa.from('push_suscripciones').delete().eq('id', s.id);
    else if (r.ok) await supa.from('push_suscripciones').update({ ultimo_ok: new Date().toISOString(), fallos: 0 }).eq('id', s.id);
    return json({ ok: r.ok, estado: r.estado, detalle: r.texto || undefined }, r.ok ? 200 : 502);
  }

  // ---- Corrida programada
  const { data: token } = await supa.rpc('avisos_secreto', { p_nombre: 'avisos_token' });
  if (!token || req.headers.get('x-avisos-token') !== token) return json({ error: 'No autorizado.' }, 401);

  const { fecha, hora, periodo } = ahoraLima();
  const { data: a } = await supa.from('ajustes_casa').select('*').eq('id', 1).single();
  if (!a) return json({ error: 'Faltan los ajustes de Casa.' }, 500);

  // `soloRevisar` arma el aviso sin mandarlo ni anotar la corrida: sirve para
  // probar el mensaje a cualquier hora sin molestar a nadie.
  const soloRevisar = body.solo_revisar === true;
  if (!soloRevisar) {
    if (!a.avisos_activos) return json({ ok: true, motivo: 'avisos apagados' });
    if (!a.avisos_horas.includes(hora)) return json({ ok: true, motivo: `no es hora (${hora}:00)` });
    const ins = await supa.from('avisos_corridas').insert({ fecha, hora });
    if (ins.error) return json({ ok: true, motivo: 'ya corrió esta hora' });
  }

  const { lineas, destino } = await armarAviso(supa, a, periodo);
  if (soloRevisar) return json({ ok: true, fecha, hora, lineas, destino });
  if (!lineas.length) return json({ ok: true, motivo: 'nada pendiente' });

  const datos = { title: 'LA NUTRIA APP', body: lineas.join('\n'), url: destino, tag: 'nutria-diario' };
  const { data: subs } = await supa.from('push_suscripciones').select('*');
  let enviados = 0;
  const resultados: unknown[] = [];
  for (const s of subs || []) {
    try {
      const r = await enviarPush(s, datos, vapid);
      resultados.push({ usuario: s.usuario_id, estado: r.estado, detalle: r.texto || undefined });
      if (r.ok) {
        enviados++;
        await supa.from('push_suscripciones').update({ ultimo_ok: new Date().toISOString(), fallos: 0 }).eq('id', s.id);
      } else if (r.vencida) {
        await supa.from('push_suscripciones').delete().eq('id', s.id);
      } else {
        await supa.from('push_suscripciones').update({ fallos: (s.fallos || 0) + 1 }).eq('id', s.id);
      }
    } catch (e) {
      resultados.push({ usuario: s.usuario_id, error: String(e).slice(0, 200) });
    }
  }
  await supa.from('avisos_corridas').update({ enviados, detalle: { lineas, resultados } }).eq('fecha', fecha).eq('hora', hora);
  return json({ ok: true, enviados, lineas });
});
