import * as api from './api.js';
import * as cola from './cola.js';
import { iconos, nutria, nutriaDormida } from './iconos.js';
import { REINTENTO_MS, PALETA, PALETA_OSCURA, GRIS_OTROS, MAX_SEGMENTOS } from './config.js';

// ---------------------------------------------------------------- utilidades

const $ = (s) => document.querySelector(s);
// La fecha local, no la UTC: con toISOString() la app pasaba al mes siguiente a
// las 7 pm del ultimo dia (Lima va 5 horas detras de UTC) y un gasto del
// atardecer del 31 quedaba fechado el 1.
const fechaLocal = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hoy = () => fechaLocal(new Date());
const periodoDe = (f) => f.slice(0, 7);

/** Mueve un periodo "2026-10" n meses (negativo = atras). */
function sumarMes(periodo, n) {
  const [a, m] = periodo.split('-').map(Number);
  const t = a * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const nf = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plata = (n) => nf.format(Number(n || 0));
const soles = (n) => `<span class="moneda">S/</span> ${plata(n)}`;
/** La misma cifra sin marcado, para cuando va dentro de otra frase. */
const solesTxt = (n) => `S/ ${plata(n)}`;

const escapar = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
               'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function mesLargo(periodo) {
  const [a, m] = periodo.split('-');
  return `${MESES[+m - 1]} ${a}`;
}

function fechaCorta(f) {
  const d = new Date(f + 'T12:00:00');
  const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);
  if (f === hoy()) return 'Hoy';
  if (f === fechaLocal(ayer)) return 'Ayer';
  return `${d.getDate()} ${MESES[d.getMonth()].slice(0, 3)}`;
}

/** "este mes" si se mira el actual; "en septiembre" si es uno anterior. */
const etiquetaMes = () => estado.periodo === periodoDe(hoy())
  ? 'este mes' : `en ${MESES[+estado.periodo.slice(5) - 1]}`;

/**
 * Fecha con la que arranca un gasto nuevo. Si se esta mirando un mes pasado
 * (porque se olvido registrar algo), hoy lo mandaria al mes actual y el gasto
 * desapareceria de la pantalla: se propone el ultimo dia del mes que se mira.
 */
function fechaPorDefecto() {
  if (estado.periodo >= periodoDe(hoy())) return hoy();
  const [a, m] = estado.periodo.split('-').map(Number);
  return fechaLocal(new Date(a, m, 0));
}

function cuandoTarea(dias) {
  if (dias < -1) return `Atrasada ${Math.abs(dias)} días`;
  if (dias === -1) return 'Atrasada 1 día';
  if (dias === 0) return 'Toca hoy';
  if (dias === 1) return 'Mañana';
  return `En ${dias} días`;
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    }));

const vibrar = (ms = 8) => navigator.vibrate?.(ms);

function brindis(texto) {
  const el = $('#brindis');
  el.textContent = texto;
  el.dataset.visible = '1';
  clearTimeout(brindis._t);
  brindis._t = setTimeout(() => (el.dataset.visible = '0'), 2600);
}

function avatar(u, grande = false) {
  if (!u) return '';
  const ini = (u.nombre || u.asignado_nombre || '?').trim()[0].toUpperCase();
  const color = u.color || u.asignado_color || '#6C9066';
  return `<span class="avatar${grande ? ' g' : ''}" style="background:${color}">${ini}</span>`;
}

/** Un PDF no se puede comprimir como imagen: se manda tal cual. */
function leerComoBase64(archivo) {
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => ok({
      base64: String(lector.result).split(',')[1],
      mime: archivo.type || 'application/pdf',
    });
    lector.onerror = mal;
    lector.readAsDataURL(archivo);
  });
}

/** Reduce la foto antes de mandarla: menos datos por la red y Gemini lee igual. */
function comprimir(archivo, ladoMax = 1400, calidad = 0.72) {
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => {
      const img = new Image();
      img.onload = () => {
        const escala = Math.min(1, ladoMax / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * escala);
        c.height = Math.round(img.height * escala);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        ok({ base64: c.toDataURL('image/jpeg', calidad).split(',')[1], mime: 'image/jpeg' });
      };
      img.onerror = mal;
      img.src = lector.result;
    };
    lector.onerror = mal;
    lector.readAsDataURL(archivo);
  });
}

// -------------------------------------------------------------------- estado

const estado = {
  usuario: null,
  usuarios: [],
  categorias: [],
  periodo: periodoDe(hoy()),
  periodoInicio: null,   // primer mes navegable; null hasta que se lea
  vista: 'inicio',
  tipos: [],
  d: { gastos: [], balance: [], balanceMes: [], total: [], resumen: [], lista: [], tareas: [], servicios: [], plantas: [] },
  ajustes: null,          // ajustes de Casa: temporada y avisos
  casaSeg: (() => { try { return localStorage.getItem('nutria_casa_seg') || 'tareas'; } catch { return 'tareas'; } })(),
  enCola: 0,
  cargando: true,
  fotoPendiente: null,
  reciboPendiente: null,
  lecturaIA: null,
};

const SECCIONES = [
  { id: 'inicio',    txt: 'Inicio',    ic: 'casa' },
  { id: 'gastos',    txt: 'Gastos',    ic: 'recibo' },
  { id: 'servicios', txt: 'Servicios', ic: 'calendario' },
  { id: 'lista',     txt: 'Lista',     ic: 'carrito' },
  { id: 'tareas',    txt: 'Casa',      ic: 'escoba' },   // Tareas + Plantinutrias
];

// ------------------------------------------------------- barra de distribucion

const temaOscuro = () =>
  document.documentElement.dataset.tema === 'oscuro' ||
  (document.documentElement.dataset.tema !== 'claro' &&
   matchMedia('(prefers-color-scheme: dark)').matches);

/**
 * Barra apilada con su leyenda. Los segmentos llevan 2px de separacion y
 * extremos redondeados. La identidad nunca queda solo en el color: cada
 * segmento aparece nombrado y con su monto en la leyenda, que es lo que
 * salva la lectura a quien no distingue bien los tonos.
 */
function barraDist(items, etiqueta) {
  const total = items.reduce((a, i) => a + i.valor, 0);
  if (!total) return '';
  return `
    <div class="barra-dist" role="img" aria-label="${escapar(etiqueta)}">
      ${items.map((i) => `<span style="flex:${i.valor};background:${i.color}"></span>`).join('')}
    </div>
    <div class="leyenda">
      ${items.map((i) => `
        <span><i style="background:${i.color}"></i>${escapar(i.nombre)}
          <b>${soles(i.valor)}</b></span>`).join('')}
    </div>`;
}

/** Las categorias del mes, de mayor a menor. Pasadas 6, el resto va a "Otros". */
function segmentosCategorias() {
  const paleta = temaOscuro() ? PALETA_OSCURA : PALETA;
  const r = [...(estado.d.resumen || [])]
    .filter((c) => Number(c.total_pen) > 0)
    .sort((a, b) => Number(b.total_pen) - Number(a.total_pen));

  const segs = r.slice(0, MAX_SEGMENTOS).map((c, i) => ({
    nombre: c.categoria || 'Sin categoria',
    valor: Number(c.total_pen),
    color: paleta[i],
  }));
  const resto = r.slice(MAX_SEGMENTOS)
    .reduce((a, c) => a + Number(c.total_pen), 0);
  if (resto > 0) segs.push({ nombre: 'Otros', valor: resto, color: GRIS_OTROS });
  return segs;
}

/**
 * Cuanto puso cada uno este mes y que porcentaje representa.
 * Se calcula sobre los gastos del periodo, no sobre el balance historico:
 * la pregunta es "como vamos este mes", no "desde siempre".
 */
function aportesDelMes() {
  const porPersona = new Map();
  for (const g of estado.d.gastos || []) {
    const k = g.pagado_por_nombre;
    porPersona.set(k, (porPersona.get(k) || 0) + Number(g.monto_pen || 0));
  }
  const total = [...porPersona.values()].reduce((a, b) => a + b, 0);
  return estado.usuarios.map((u) => {
    const puesto = porPersona.get(u.nombre) || 0;
    return {
      nombre: u.nombre,
      color: u.color || '#6C9066',
      puesto,
      pct: total ? (puesto / total) * 100 : 0,
      meta: Number(u.porcentaje_default || 0),
    };
  });
}

// -------------------------------------------------------------------- vistas

function cabecera() {
  const nom = estado.usuario?.nombre?.split(' ')[0] || '';
  const h = new Date().getHours();
  const saludo = h < 6 ? 'Buenas noches' : h < 13 ? 'Buenos días'
                : h < 20 ? 'Buenas tardes' : 'Buenas noches';
  const titulos = {
    inicio: `${saludo},<br><span class="suave">${escapar(nom)}</span>`,
    gastos: `Gastos de<br><span class="suave">${mesLargo(estado.periodo)}</span>`,
    servicios: 'Servicios<br><span class="suave">por pagar</span>',
    lista:  'Lista de<br><span class="suave">compras</span>',
    tareas: 'Cosas de<br><span class="suave">la casa</span>',
  };
  const cola = estado.enCola
    ? `<span class="cola-pastilla">${iconos.nube} ${estado.enCola} en cola</span>` : '';

  return `
    <div style="display:flex;align-items:flex-start;gap:12px">
      <div style="flex:1;min-width:0">
        <div class="saludo"><span class="marca">${nutria(19, 'currentColor')}</span>
          LA NUTRIA APP ${cola}</div>
        <h1 class="titulo-grande">${titulos[estado.vista]}</h1>
      </div>
      <button data-accion="cambiar-usuario" aria-label="Cambiar de persona"
              style="margin-top:6px">${avatar(estado.usuario, true)}</button>
    </div>
    ${['inicio', 'gastos', 'servicios'].includes(estado.vista) ? selectorMes() : ''}`;
}

/**
 * Navegacion entre meses. Solo se puede ir desde el primer mes del historial
 * hasta el actual: no hay nada que ver en el futuro, y agosto fue de prueba.
 * Tocar el nombre del mes vuelve al actual.
 */
function selectorMes() {
  const actual = periodoDe(hoy());
  const min = estado.periodoInicio && estado.periodoInicio < actual ? estado.periodoInicio : actual;
  const hayAntes = estado.periodo > min;
  const hayDespues = estado.periodo < actual;
  const esActual = estado.periodo === actual;
  return `
    <div class="selector-mes" role="group" aria-label="Mes que se está viendo">
      <button data-accion="mes" data-delta="-1" aria-label="Mes anterior"
              ${hayAntes ? '' : 'disabled'}>${iconos.izq}</button>
      <button data-accion="mes" data-delta="hoy" class="mes-nombre"
              aria-label="${esActual ? 'Mes actual' : 'Volver al mes actual'}"
              ${esActual ? 'disabled' : ''}>
        ${escapar(mesLargo(estado.periodo))}${esActual ? '' : '<small>volver a hoy</small>'}
      </button>
      <button data-accion="mes" data-delta="1" aria-label="Mes siguiente"
              ${hayDespues ? '' : 'disabled'}>${iconos.der}</button>
    </div>`;
}

function vInicio() {
  if (!estado.usuario) return '';
  const { balance, balanceMes, total, lista, tareas, servicios } = estado.d;
  // Esta tarjeta habla del mes, asi que el saldo tambien tiene que ser del mes.
  // Con el historico decia "Renata te debe" en un mes en el que Tomas habia
  // puesto menos del 60% que le toca: la cifra venia de agosto.
  const yo    = (balanceMes || []).find((b) => b.usuario_id === estado.usuario.id);
  // El nombre sale de usuarios y no del balance: un mes sin gastos no tiene
  // filas en v_balance_mes y dejaria la frase sin destinatario.
  const otro  = estado.usuarios.find((u) => u.id !== estado.usuario.id);
  const saldo = Number(yo?.saldo || 0);
  const acum  = Number(balance.find((b) => b.usuario_id === estado.usuario.id)?.saldo || 0);
  const gastado = Number(total?.[0]?.total_pen || 0);

  const segs    = segmentosCategorias();
  const aportes = aportesDelMes();
  const puesto  = aportes.reduce((a, x) => a + x.puesto, 0);

  const porVencer = (servicios || [])
    .filter((s) => s.estado !== 'pagado')
    .sort((a, b) => a.dias_faltantes - b.dias_faltantes)
    .slice(0, 3);
  const pendientes = lista.filter((i) => !i.comprado);
  const urgentes   = tareas.filter((t) => t.dias_restantes <= 0);
  const mias       = tareas.filter((t) => t.asignado_a === estado.usuario.id && t.dias_restantes <= 1);
  const aRegar     = (estado.d.plantas || []).filter((p) => p.dias_restantes != null && p.dias_restantes <= 0);

  const nombreOtro = escapar(otro?.nombre || '');
  const frase = Math.abs(saldo) < 0.01
    ? `Están a mano ${etiquetaMes()}`
    : saldo > 0
      ? `${nombreOtro} te debe ${etiquetaMes()}`
      : `Le debes a ${nombreOtro} ${etiquetaMes()}`;

  // El acumulado solo aparece cuando dice algo distinto del mes: si arrastran
  // saldo de meses anteriores, verlo solo del mes enganaria igual que antes.
  const fraseAcum = acum > 0 ? `${nombreOtro} te debe en total`
    : `Le debes a ${nombreOtro} en total`;
  const mostrarAcum = Math.abs(acum - saldo) >= 0.01;

  const sinSubir = (estado.d.gastos || [])
    .filter((g) => g.drive_estado === 'error' || g.drive_estado === 'pendiente').length;

  return `
  <div class="deslizar-entrada">

    ${sinSubir ? `
      <div class="aviso malo" style="margin-bottom:14px">
        ${iconos.alerta}
        <span>${sinSubir} boleta${sinSubir > 1 ? 's' : ''} sin llegar a Drive.
        Están guardadas y se suben solas al reconectar Google.</span>
      </div>` : ''}

    <div class="tarjeta">
      <div class="saludo" style="letter-spacing:.08em">EN QUÉ SE FUE ${mesLargo(estado.periodo).toUpperCase()}</div>
      <div class="monto-grande">${soles(gastado)}</div>
      ${segs.length
        ? barraDist(segs, 'Distribución del gasto por categoría')
        : `<div class="fila-sub" style="margin-top:10px">Todavía no hay gastos ${etiquetaMes()}</div>`}
    </div>

    <div class="tarjeta">
      <div class="tarjeta-cab">
        <span class="chapa verde">${iconos.balanza}</span>
        <h2>Quién puso cuánto</h2>
      </div>
      ${puesto
        ? barraDist(
            aportes.filter((a) => a.puesto > 0).map((a) => ({
              nombre: a.nombre, valor: a.puesto, color: a.color,
            })),
            `Aporte de cada uno ${etiquetaMes()}`)
        : ''}
      <div class="aporte">
        ${aportes.map((a) => `
          <div>
            <div class="quien">${avatar({ nombre: a.nombre, color: a.color })} ${escapar(a.nombre)}</div>
            <div class="cuanto">${soles(a.puesto)}</div>
            <div class="pct">${a.pct.toFixed(0)}% <span class="meta">· le toca ${a.meta.toFixed(0)}%</span></div>
          </div>`).join('')}
      </div>
      <div class="fila" style="margin-top:14px">
        <div class="fila-txt"><div class="fila-sub">${frase}</div></div>
        <div class="fila-val ${Math.abs(saldo) < 0.01 ? '' : saldo > 0 ? 'positivo' : 'negativo'}">
          ${soles(Math.abs(saldo))}
        </div>
      </div>
      ${mostrarAcum ? `
        <div class="fila">
          <div class="fila-txt"><div class="fila-sub">${fraseAcum}</div></div>
          <div class="fila-val tenue">${soles(Math.abs(acum))}</div>
        </div>` : ''}
      ${Math.abs(saldo) >= 0.01 && otro ? `
        <button class="btn suave" type="button" data-accion="saldar" style="margin-top:6px">
          ${saldo < 0 ? `Ya le pagué a ${nombreOtro}` : `${nombreOtro} ya me pagó`}
        </button>` : ''}
    </div>

    <div class="tarjeta">
      <div class="tarjeta-cab">
        <span class="chapa naranja">${iconos.calendario}</span>
        <h2>Por pagar</h2>
        ${porVencer.filter((s) => s.dias_faltantes <= 0).length
          ? `<span class="insignia">${porVencer.filter((s) => s.dias_faltantes <= 0).length}</span>`
          : ''}
      </div>
      ${porVencer.length
        ? porVencer.map(filaServicio).join('')
        : `<div class="fila-sub">Nada pendiente ${etiquetaMes()}</div>`}
    </div>

    ${aRegar.length ? `
      <div class="tarjeta">
        <div class="tarjeta-cab">
          <span class="chapa verde">${iconos.hoja}</span>
          <h2>Hoy toca regar</h2>
          <span class="insignia">${aRegar.length}</span>
        </div>
        ${aRegar.map((p) => `
          <div class="fila">
            <div class="fila-txt">
              <div class="fila-tit">${escapar(p.nombre)}</div>
              <div class="fila-sub" style="color:${p.dias_restantes < 0 ? 'var(--rojo)' : 'var(--ink-3)'}">
                ${escapar(textoAccion(p))} · ${cuandoPlanta(p).txt}</div>
            </div>
            <button class="casilla" data-accion="regar" data-id="${p.id}"
                    aria-label="${escapar(p.accion)} a ${escapar(p.nombre)}">${iconos.chulo}</button>
          </div>`).join('')}
      </div>` : ''}

    <div class="tarjeta">
      <div class="tarjeta-cab">
        <span class="chapa naranja">${iconos.carrito}</span>
        <h2>Lista de compras</h2>
        ${pendientes.length ? `<span class="insignia">${pendientes.length}</span>` : ''}
      </div>
      ${pendientes.length
        ? pendientes.slice(0, 4).map((i) => `
            <div class="fila">
              <div class="fila-txt"><div class="fila-tit">${escapar(i.nombre)}</div></div>
              <div class="fila-val" style="color:var(--ink-3);font-weight:600">
                ${i.cantidad > 1 ? escapar(i.cantidad + ' ' + i.unidad) : ''}
              </div>
            </div>`).join('')
        : '<div class="fila-sub">No falta nada por comprar</div>'}
      ${pendientes.length > 4
        ? `<div class="fila-sub" style="padding-top:10px">y ${pendientes.length - 4} más</div>` : ''}
    </div>

    <div class="tarjeta">
      <div class="tarjeta-cab">
        <span class="chapa">${iconos.escoba}</span>
        <h2>Tareas</h2>
        ${urgentes.length ? `<span class="insignia">${urgentes.length}</span>`
                          : '<span class="insignia calma">al día</span>'}
      </div>
      ${(mias.length ? mias : tareas.slice(0, 3)).map((t) => `
        <div class="fila">
          <span class="chapa" style="width:30px;height:30px;border-radius:9px">
            ${iconos[t.icono] || iconos.tarea}</span>
          <div class="fila-txt">
            <div class="fila-tit">${escapar(t.titulo)}</div>
            <div class="fila-sub" style="color:${t.dias_restantes <= 0 ? 'var(--rojo)' : 'var(--ink-3)'}">
              ${cuandoTarea(t.dias_restantes)}</div>
          </div>
          ${avatar(t)}
        </div>`).join('') || '<div class="fila-sub">Nada pendiente</div>'}
    </div>
  </div>`;
}

/** Una fila de servicio: lo primero que se lee es cuando vence y cuanto falta. */
function filaServicio(s) {
  const u = s.urgencia;
  const dias = Number(s.dias_faltantes);
  const numero = u === 'pagado' ? '✓'
    : dias === 0 ? 'hoy'
    : dias < 0 ? Math.abs(dias)
    : dias;
  const unidad = u === 'pagado' ? 'pagado'
    : dias === 0 ? ''
    : dias < 0 ? (dias === -1 ? 'día tarde' : 'días tarde')
    : (dias === 1 ? 'día' : 'días');

  return `
    <div class="fila" data-accion="abrir-servicio" data-id="${s.pago_id || ''}" role="button">
      <span class="chapa ${u === 'vencido' ? 'naranja' : u === 'pagado' ? 'verde' : ''}">
        ${iconos[iconoServicio(s.categoria)] || iconos.calendario}</span>
      <div class="fila-txt">
        <div class="fila-tit">${escapar(s.nombre)}</div>
        <div class="serv-fecha ${u}">
          ${escapar(fechaLarga(s.fecha_vencimiento))}
          ${s.monto != null ? ' · ' + solesTxt(s.monto) : u !== 'pagado' ? ' · monto variable' : ''}
        </div>
      </div>
      <div class="serv-dias ${u}">
        <span class="n">${numero}</span>
        <span class="u">${unidad}</span>
      </div>
    </div>`;
}

const ICONOS_SERVICIO = {
  Luz: 'destello', Gas: 'cocina', Internet: 'nube',
  Alquiler: 'casa', Mantenimiento: 'tarea',
};
const iconoServicio = (categoria) => ICONOS_SERVICIO[categoria] || 'calendario';

function fechaLarga(f) {
  if (!f) return '';
  const d = new Date(f + 'T12:00:00');
  return `${d.getDate()} ${MESES[d.getMonth()].slice(0, 3)}`;
}

function vServicios() {
  const s = estado.d.servicios || [];
  if (!s.length) return `
    <div class="vacio">${nutriaDormida(72)}
      <strong>No hay servicios cargados</strong>
      <p>Agrega el alquiler, la luz o el internet con el botón naranja.</p></div>`;

  const pendientes = s.filter((x) => x.estado !== 'pagado');
  const pagados    = s.filter((x) => x.estado === 'pagado');
  const porPagar   = pendientes.reduce((a, x) => a + Number(x.monto || 0), 0);
  const yaPagado   = pagados.reduce((a, x) => a + Number(x.monto || 0), 0);

  return `
  <div class="deslizar-entrada">
    <div class="tarjeta">
      <div class="saludo" style="letter-spacing:.08em">FALTA PAGAR EN ${mesLargo(estado.periodo).toUpperCase()}</div>
      <div class="monto-grande">${soles(porPagar)}</div>
      ${yaPagado ? `<div class="fila-sub" style="margin-top:4px">
        Ya pagaron ${solesTxt(yaPagado)} ${etiquetaMes()}</div>` : ''}
    </div>

    ${pendientes.length ? `
      <div class="tarjeta">
        <div class="tarjeta-cab"><h2 style="font-size:15px;color:var(--ink-3)">Pendientes</h2></div>
        ${pendientes.map(filaServicio).join('')}
      </div>` : ''}

    ${pagados.length ? `
      <div class="tarjeta">
        <div class="tarjeta-cab"><h2 style="font-size:15px;color:var(--ink-3)">Pagados</h2></div>
        ${pagados.map(filaServicio).join('')}
      </div>` : ''}
  </div>`;
}

function vGastos() {
  const { gastos, resumen, total } = estado.d;
  const gastado = Number(total?.[0]?.total_pen || 0);

  if (!gastos.length) return `
    <div class="tarjeta">${resumenCabecera(gastado)}</div>
    <div class="vacio">${nutriaDormida(72)}
      <strong>Todavía nada ${etiquetaMes()}</strong>
      <p>Toca el botón naranja para registrar el primer gasto.</p></div>`;

  const porDia = {};
  for (const g of gastos) (porDia[g.fecha_gasto] ||= []).push(g);

  return `
  <div class="deslizar-entrada">
    <div class="tarjeta">
      ${resumenCabecera(gastado)}
      ${resumen.slice(0, 5).map((c) => {
        const pct = gastado ? (c.total_pen / gastado) * 100 : 0;
        return `
        <div class="fila">
          <div class="fila-txt">
            <div class="fila-tit">${escapar(c.categoria || 'Sin categoría')}</div>
            <div style="height:5px;border-radius:99px;background:var(--bg-hueco);margin-top:6px">
              <div style="height:100%;width:${pct.toFixed(1)}%;border-radius:99px;background:var(--acento)"></div>
            </div>
          </div>
          <div class="fila-val">${soles(c.total_pen)}</div>
        </div>`; }).join('')}
    </div>

    ${Object.entries(porDia).map(([fecha, items]) => `
      <div class="tarjeta">
        <div class="tarjeta-cab"><h2 style="font-size:15px;color:var(--ink-3)">${fechaCorta(fecha)}</h2></div>
        ${items.map((g) => `
          <div class="fila" data-accion="abrir-gasto" data-id="${g.id}" role="button">
            <span class="chapa">${iconos.recibo}</span>
            <div class="fila-txt">
              <div class="fila-tit">${escapar(g.comercio || g.categoria || 'Gasto')}</div>
              <div class="fila-sub">
                ${escapar(g.categoria || '')} · pagó ${escapar(g.pagado_por_nombre)}
                ${g.drive_url ? ' · 📎' : ''}
              </div>
            </div>
            <div class="fila-val">${soles(g.monto_pen)}</div>
          </div>`).join('')}
      </div>`).join('')}
  </div>`;
}

const resumenCabecera = (gastado) => `
  <div class="saludo">TOTAL DEL MES</div>
  <div class="monto-grande">${soles(gastado)}</div>`;

function vLista() {
  const { lista } = estado.d;
  const pendientes = lista.filter((i) => !i.comprado);
  const comprados = lista.filter((i) => i.comprado);

  return `
  <div class="deslizar-entrada">
    <form class="tarjeta" data-form="item" style="display:flex;gap:9px;align-items:center;padding:12px">
      <input class="entrada" name="nombre" placeholder="Agregar producto…"
             autocomplete="off" required style="border:0;background:none;padding:8px 4px">
      <button class="btn-icono" style="background:var(--acento);color:#fff" aria-label="Agregar">
        ${iconos.mas}</button>
    </form>

    ${comprados.length ? `
      <button class="btn acento" data-accion="registrar-compra" style="margin-bottom:14px">
        ${iconos.recibo} Registrar gasto de ${comprados.length} producto${comprados.length > 1 ? 's' : ''}
      </button>` : ''}

    ${pendientes.length || comprados.length ? `
      <div class="tarjeta">
        ${pendientes.map(itemFila).join('')}
        ${comprados.length && pendientes.length ? '<div style="height:8px"></div>' : ''}
        ${comprados.map(itemFila).join('')}
      </div>` : `
      <div class="vacio">${nutriaDormida(72)}
        <strong>La lista está vacía</strong>
        <p>Escribe arriba lo que falte en casa. Los dos ven la misma lista.</p></div>`}
  </div>`;
}

const itemFila = (i) => `
  <div class="fila ${i.comprado ? 'hecho' : ''}">
    <button class="casilla" data-marcada="${i.comprado ? 1 : 0}"
            data-accion="marcar-item" data-id="${i.id}" aria-label="Marcar comprado">
      ${iconos.chulo}</button>
    <div class="fila-txt">
      <div class="fila-tit">${escapar(i.nombre)}</div>
      ${i.cantidad > 1 ? `<div class="fila-sub">${escapar(i.cantidad)} ${escapar(i.unidad)}</div>` : ''}
    </div>
    <button class="btn-icono" data-accion="borrar-item" data-id="${i.id}"
            aria-label="Quitar" style="background:none;color:var(--ink-3)">${iconos.cerrar}</button>
  </div>`;

// ---------------------------------------------------------------- casa

/** Cuanto falta para la proxima vez, dicho como se diria en voz alta. */
function cuandoPlanta(p) {
  if (p.ultimo_riego == null) return { txt: 'Sin fecha', clase: 'proximo' };
  const d = Number(p.dias_restantes);
  if (d < -1) return { txt: `Atrasada ${-d} días`, clase: 'vencido' };
  if (d === -1) return { txt: 'Atrasada 1 día', clase: 'vencido' };
  if (d === 0) return { txt: 'Hoy', clase: 'hoy' };
  if (d === 1) return { txt: 'Mañana', clase: 'proximo' };
  return { txt: `En ${d} días`, clase: 'proximo' };
}

const hace = (n) => (n === 0 ? 'hoy' : n === 1 ? 'ayer' : `hace ${n} días`);
const textoAccion = (p) => `${p.accion}${p.cantidad_actual ? ' ' + p.cantidad_actual : ''}`;
const formatoHora = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'am' : 'pm'}`;

function vTareas() {
  const seg = estado.casaSeg === 'plantas' ? 'plantas' : 'tareas';
  return `
    <div style="display:flex;gap:8px;align-items:flex-start">
      <div class="segmentos" role="tablist" style="flex:1">
        <button role="tab" data-accion="casa-seg" data-seg="tareas"
                aria-selected="${seg === 'tareas'}">Tareas</button>
        <button role="tab" data-accion="casa-seg" data-seg="plantas"
                aria-selected="${seg === 'plantas'}">Plantinutrias</button>
      </div>
      <button class="btn-icono" data-accion="ajustes-casa" aria-label="Ajustes de Casa"
              style="width:44px;height:44px;border-radius:13px">${iconos.ajustes}</button>
    </div>
    ${seg === 'plantas' ? vPlantas() : vListaTareas()}`;
}

function vPlantas() {
  const plantas = [...(estado.d.plantas || [])].sort((a, b) =>
    (a.dias_restantes == null ? -1e9 : a.dias_restantes) - (b.dias_restantes == null ? -1e9 : b.dias_restantes));
  if (!plantas.length) return `
    <div class="vacio">${nutriaDormida(72)}
      <strong>No hay plantas</strong>
      <p>Agrega la primera con el botón naranja.</p></div>`;

  const a = estado.ajustes;
  const inv = plantas[0].es_invierno;
  const sinFecha = plantas.filter((p) => p.ultimo_riego == null).length;

  return `<div class="deslizar-entrada">
    <div class="fila-sub wrap" style="margin:0 2px 12px">
      Temporada: <b style="color:var(--ink)">${inv ? 'invierno' : 'verano'}</b>${a
        ? ` · invierno de ${MESES[a.invierno_desde - 1]} a ${MESES[a.invierno_hasta - 1]}` : ''}
    </div>
    ${sinFecha ? `<div class="aviso info" style="margin-bottom:14px">${iconos.destello}
      <span>${sinFecha === 1 ? 'A una planta le falta' : `A ${sinFecha} plantas les falta`} la fecha del
      último riego. Ponla en Ajustes o tocando "Editar".</span></div>` : ''}
    ${plantas.map((p) => {
      const c = cuandoPlanta(p);
      const otraFrec = p.frecuencia_invierno && p.frecuencia_invierno !== p.frecuencia_dias
        ? ` <span style="color:var(--ink-3);font-weight:500">· en ${p.es_invierno ? 'verano' : 'invierno'} cada
             ${p.es_invierno ? p.frecuencia_dias : p.frecuencia_invierno}</span>` : '';
      return `
      <div class="tarjeta">
        <div class="tarjeta-cab">
          <span class="chapa verde">${iconos.hoja}</span>
          <div style="flex:1;min-width:0">
            <h2>${escapar(p.nombre)}</h2>
            ${p.especie ? `<div class="fila-sub">${escapar(p.especie)}</div>` : ''}
          </div>
          <span class="cinta ${c.clase}">${c.txt}</span>
        </div>
        <div class="planta-cuidado">${iconos.gota}
          <span>${p.cantidad_actual ? escapar(p.cantidad_actual) + ' · ' : ''}cada ${p.frecuencia_actual} días${otraFrec}</span>
        </div>
        ${p.instruccion ? `<div class="fila-sub wrap">${escapar(p.instruccion)}</div>` : ''}
        ${p.nota ? `<div class="fila-sub wrap">${escapar(p.nota)}</div>` : ''}
        <div class="fila-sub wrap" style="margin-top:6px">
          ${p.ultimo_riego == null ? 'Todavía sin fecha del último riego'
            : `Última vez ${hace(p.dias_desde)}${p.ultimo_por_nombre ? `, ${escapar(p.ultimo_por_nombre)}` : ''}
               · ${escapar(fechaCorta(p.ultimo_riego))}`}
        </div>
        <div class="dos" style="margin-top:12px">
          <button class="btn acento" data-accion="regar" data-id="${p.id}">${escapar(textoAccion(p))}</button>
          <button class="btn suave" data-accion="editar-planta" data-id="${p.id}">Editar</button>
        </div>
      </div>`;
    }).join('')}
  </div>`;
}

function vListaTareas() {
  const { tareas } = estado.d;
  if (!tareas.length) return `
    <div class="vacio">${nutriaDormida(72)}
      <strong>No hay tareas</strong>
      <p>Crea la primera con el botón naranja.</p></div>`;

  const grupos = {
    vencida: tareas.filter((t) => t.estado === 'vencida'),
    hoy:     tareas.filter((t) => t.estado === 'hoy'),
    proxima: tareas.filter((t) => t.estado === 'proxima'),
  };
  const rotulo = { vencida: 'Atrasadas', hoy: 'Para hoy', proxima: 'Más adelante' };

  return `<div class="deslizar-entrada">
    ${Object.entries(grupos).filter(([, v]) => v.length).map(([k, v]) => `
      <div class="tarjeta">
        <div class="tarjeta-cab">
          <h2 style="font-size:15px;color:${k === 'vencida' ? 'var(--rojo)' : 'var(--ink-3)'}">
            ${rotulo[k]}</h2>
        </div>
        ${v.map((t) => `
          <div class="fila">
            <span class="chapa ${k === 'vencida' ? 'naranja' : ''}">
              ${iconos[t.icono] || iconos.tarea}</span>
            <div class="fila-txt">
              <div class="fila-tit">${escapar(t.titulo)}</div>
              <div class="fila-sub">
                ${cuandoTarea(t.dias_restantes)}${t.frecuencia_dias ? ` · cada ${t.frecuencia_dias} días` : ''}
              </div>
            </div>
            ${avatar(t)}
            <button class="casilla" data-accion="completar-tarea" data-id="${t.id}"
                    aria-label="Completar">${iconos.chulo}</button>
          </div>`).join('')}
      </div>`).join('')}
  </div>`;
}

function vEntrar(error = '') {
  return `
  <div class="portada deslizar-entrada">
    <div class="marca-portada">${nutria(76, 'currentColor')}</div>
    <h1>La Nutria App</h1>
    <p>Los gastos, la lista de compras y las tareas de la casa, en un solo lugar.</p>
    <form data-form="entrar">
      <input class="entrada" name="email" type="email" inputmode="email"
             autocomplete="username" placeholder="Correo de la casa" required>
      <input class="entrada" name="password" type="password"
             autocomplete="current-password" placeholder="Contraseña" required>
      <button class="btn acento" type="submit">Entrar</button>
      ${error ? `<div class="aviso malo" style="margin:12px 0 0">${escapar(error)}</div>` : ''}
    </form>
    <small>Una sola cuenta para los dos. Se queda guardada en este teléfono.</small>
  </div>`;
}

function pintarEntrar(error = '') {
  $('#cabecera').innerHTML = '';
  $('#tabbar').innerHTML = '';
  $('#flotante').hidden = true;
  $('#vista').innerHTML = vEntrar(error);
}

// --------------------------------------------------------------------- hojas

function abrirHoja(html) {
  $('#hoja').innerHTML = `<div class="agarradera"></div>${html}`;
  $('#hoja').dataset.abierta = '1';
  $('#fondo-hoja').dataset.abierta = '1';
}
function cerrarHoja() {
  $('#hoja').dataset.abierta = '0';
  $('#fondo-hoja').dataset.abierta = '0';
  estado.fotoPendiente = null;
  estado.reciboPendiente = null;
  estado.lecturaIA = null;
}

function hojaUsuario() {
  abrirHoja(`
    <h2 id="hoja-titulo">¿Quién eres?</h2>
    <div style="display:grid;gap:10px">
      ${estado.usuarios.map((u) => `
        <button class="tarjeta plana" data-accion="elegir-usuario" data-id="${u.id}"
                style="display:flex;align-items:center;gap:13px;text-align:left;width:100%">
          ${avatar(u, true)}
          <div class="fila-txt">
            <div class="fila-tit">${escapar(u.nombre)}</div>
            <div class="fila-sub">Le toca el ${plata(u.porcentaje_default)}% de los gastos</div>
          </div>
        </button>`).join('')}
    </div>
    <div class="campo" style="margin-top:18px"><label>Apariencia en este teléfono</label>
      <div class="pastillas" data-grupo="tema">
        ${[['claro', 'Claro'], ['oscuro', 'Oscuro'], ['auto', 'Como el iPhone']].map(([v, t]) => `
          <button type="button" class="pastilla" data-valor="${v}"
                  aria-pressed="${temaElegido() === v}">${t}</button>`).join('')}
      </div>
    </div>
    <button class="btn fantasma" data-accion="salir" style="margin-top:6px">Cerrar sesión</button>`);
}

// ---------------------------------------------------------------- tema

const temaElegido = () => {
  try { return localStorage.getItem('nutria_tema') || 'claro'; } catch { return 'claro'; }
};

/** Claro por defecto; "auto" sigue al telefono. Lo mismo que hace index.html al abrir. */
function aplicarTema(t = temaElegido()) {
  const oscuro = t === 'oscuro' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.tema = oscuro ? 'oscuro' : 'claro';
  const barra = document.getElementById('color-barra');
  if (barra) barra.content = oscuro ? '#12160F' : '#E9EDE5';
}
// Si esta en "auto" y el telefono cambia de modo con la app abierta
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
  if (temaElegido() === 'auto') { aplicarTema(); pintar(); }
});

/** Las categorias del tipo elegido. Al cambiar de tipo se vuelven a pintar. */
function pastillasCategoria(tipoId, seleccionada) {
  let cats = estado.categorias.filter((c) => c.tipo_id === tipoId);
  // Nunca dejar el formulario sin categorias: un gasto sin categoria
  // desaparece del resumen y de la barra de distribucion.
  if (!cats.length) cats = estado.categorias;
  return cats.map((c, i) => `
    <button type="button" class="pastilla" data-valor="${c.id}"
      aria-pressed="${seleccionada ? seleccionada === c.id : i === 0}">
      ${escapar(c.nombre)}</button>`).join('');
}

function hojaGasto(prefill = {}) {
  // Si viene una categoria precargada, el tipo sale de ella
  const cat = estado.categorias.find((c) => c.id === prefill.categoria_id);
  const tipoInicial = cat?.tipo_id || estado.tipos[0]?.id;
  const repartoInicial = estado.tipos.find((t) => t.id === tipoInicial)?.reparto_default || 'default';
  abrirHoja(`
    <h2 id="hoja-titulo">Nuevo gasto</h2>
    <form data-form="gasto">
      <div class="campo">
        <label class="zona-foto" id="zona-foto">
          ${iconos.camara}
          <strong>Foto de la boleta</strong>
          <small>Gemini lee el monto y el comercio</small>
          <input type="file" accept="image/*" capture="environment" name="foto">
        </label>
        <div id="estado-foto"></div>
      </div>

      <div class="campo">
        <label>Monto</label>
        <input class="entrada" name="monto" type="number" step="0.01" inputmode="decimal"
               placeholder="0.00" required value="${prefill.monto ?? ''}"
               style="font-size:26px;font-weight:750">
      </div>

      <div class="dos">
        <div class="campo">
          <label>Comercio</label>
          <input class="entrada" name="comercio" placeholder="Wong, Metro…"
                 value="${escapar(prefill.comercio ?? '')}">
        </div>
        <div class="campo">
          <label>Fecha</label>
          <input class="entrada" name="fecha_gasto" type="date" value="${prefill.fecha || fechaPorDefecto()}">
        </div>
      </div>

      <div class="campo">
        <label>Tipo</label>
        <div class="pastillas" data-grupo="tipo">
          ${estado.tipos.map((t, i) => `
            <button type="button" class="pastilla" data-valor="${t.id}"
              data-reparto="${t.reparto_default}"
              aria-pressed="${tipoInicial === t.id}">${escapar(t.nombre)}</button>`).join('')}
        </div>
      </div>

      <div class="campo">
        <label>Categoría</label>
        <div class="pastillas" data-grupo="categoria" id="pastillas-categoria">
          ${pastillasCategoria(tipoInicial, prefill.categoria_id)}
        </div>
      </div>

      <div class="campo">
        <label>Pagó</label>
        <div class="pastillas" data-grupo="pagado_por">
          ${estado.usuarios.map((u) => `
            <button type="button" class="pastilla persona" data-valor="${u.id}"
              style="--tono:${u.color}" aria-pressed="${u.id === estado.usuario.id}">
              ${escapar(u.nombre)}</button>`).join('')}
        </div>
      </div>

      <div class="campo">
        <label>Reparto</label>
        <div class="pastillas" data-grupo="reparto_tipo">
          <button type="button" class="pastilla" data-valor="default"
            aria-pressed="${repartoInicial === 'default'}">60/40</button>
          <button type="button" class="pastilla" data-valor="igual"
            aria-pressed="${repartoInicial === 'igual'}">Mitad y mitad</button>
          <button type="button" class="pastilla" data-valor="personal"
            aria-pressed="${repartoInicial === 'personal'}">Solo mío</button>
        </div>
      </div>

      <div class="campo">
        <label>Nota</label>
        <textarea class="entrada" name="descripcion"
                  placeholder="Opcional">${escapar(prefill.descripcion ?? '')}</textarea>
      </div>

      <button class="btn acento" type="submit">Guardar gasto</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}

function hojaTarea() {
  abrirHoja(`
    <h2 id="hoja-titulo">Nueva tarea</h2>
    <form data-form="tarea">
      <div class="campo">
        <label>¿Qué hay que hacer?</label>
        <input class="entrada" name="titulo" placeholder="Regar las plantas" required>
      </div>
      <div class="dos">
        <div class="campo">
          <label>Cada cuántos días</label>
          <input class="entrada" name="frecuencia_dias" type="number" min="1" value="7" required>
        </div>
        <div class="campo">
          <label>Empieza</label>
          <input class="entrada" name="proxima_fecha" type="date" value="${hoy()}">
        </div>
      </div>
      <div class="campo">
        <label>Empieza por</label>
        <div class="pastillas" data-grupo="asignado_a">
          ${estado.usuarios.map((u) => `
            <button type="button" class="pastilla persona" data-valor="${u.id}"
              style="--tono:${u.color}" aria-pressed="${u.id === estado.usuario.id}">
              ${escapar(u.nombre)}</button>`).join('')}
        </div>
      </div>
      <div class="aviso info">${iconos.destello} Al completarla, se reprograma sola y le toca al otro.</div>
      <button class="btn acento" type="submit">Crear tarea</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}


function hojaPlanta(p = null) {
  const e = !!p;
  const v = (k) => escapar(p?.[k] ?? '');
  abrirHoja(`
    <h2 id="hoja-titulo">${e ? escapar(p.nombre) : 'Nueva planta'}</h2>
    <form data-form="planta" data-id="${p?.id || ''}" data-riego="${p?.ultimo_riego || ''}">
      <div class="dos">
        <div class="campo"><label>Nombre</label>
          <input class="entrada" name="nombre" required placeholder="Coco" value="${v('nombre')}"></div>
        <div class="campo"><label>Qué planta es</label>
          <input class="entrada" name="especie" placeholder="Orquídea" value="${v('especie')}"></div>
      </div>
      <div class="dos">
        <div class="campo"><label>Qué se hace</label>
          <input class="entrada" name="accion" list="acciones-planta" required value="${escapar(p?.accion ?? 'Regar')}">
          <datalist id="acciones-planta"><option value="Regar"><option value="Sumergir"><option value="Cambiar agua"></datalist></div>
        <div class="campo"><label>Cuánta agua</label>
          <input class="entrada" name="cantidad" placeholder="½ L" value="${v('cantidad')}"></div>
      </div>
      <div class="dos">
        <div class="campo"><label>Cada (días)</label>
          <input class="entrada" name="frecuencia_dias" type="number" min="1" required
                 value="${p?.frecuencia_dias ?? 7}"></div>
        <div class="campo"><label>En invierno</label>
          <input class="entrada" name="frecuencia_invierno" type="number" min="1"
                 placeholder="Igual" value="${p?.frecuencia_invierno ?? ''}"></div>
      </div>
      <div class="campo"><label>Agua en invierno</label>
        <input class="entrada" name="cantidad_invierno" placeholder="Igual que en verano" value="${v('cantidad_invierno')}"></div>
      <div class="campo"><label>Cómo se hace</label>
        <input class="entrada" name="instruccion" placeholder="Sumergir en un bowl con agua" value="${v('instruccion')}"></div>
      <div class="campo"><label>Nota</label>
        <input class="entrada" name="nota" placeholder="O antes, si las raíces se ven secas" value="${v('nota')}"></div>
      <div class="campo"><label>Último riego</label>
        <input class="entrada" name="ultimo_riego" type="date" max="${hoy()}" value="${p?.ultimo_riego ?? ''}"></div>
      <button class="btn acento" type="submit">${e ? 'Guardar' : 'Agregar planta'}</button>
      ${e ? `<button class="btn fantasma" type="button" data-accion="quitar-planta" data-id="${p.id}"
                     style="color:var(--rojo)">Quitar planta</button>` : ''}
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}

/** Configuracion de Casa: temporada, avisos y la fecha del ultimo riego de cada planta. */
function hojaAjustesCasa() {
  const a = estado.ajustes || {
    invierno_desde: 6, invierno_hasta: 9, avisos_activos: true, avisos_horas: [8],
    avisos_insistir: true, avisos_plantas: true, avisos_servicios: true, avisos_tareas: true,
  };
  const n = a.avisos_horas.length;
  const sugeridas = [8, 13, 19];
  const meses = (sel) => MESES.map((m, i) =>
    `<option value="${i + 1}" ${i + 1 === sel ? 'selected' : ''}>${m}</option>`).join('');
  const horas = (sel) => Array.from({ length: 24 }, (_, h) =>
    `<option value="${h}" ${h === sel ? 'selected' : ''}>${formatoHora(h)}</option>`).join('');
  const marca = (k) => (a[k] ? 'checked' : '');
  const plantas = estado.d.plantas || [];

  abrirHoja(`
    <h2 id="hoja-titulo">Ajustes de Casa</h2>
    <form data-form="ajustes">
      <h3 class="ajustes-titulo">Último riego</h3>
      ${plantas.map((p) => `
        <div class="fila" style="padding:7px 0">
          <div class="fila-txt"><div class="fila-tit">${escapar(p.nombre)}</div>
            <div class="fila-sub">${escapar(textoAccion(p))} · cada ${p.frecuencia_actual} días</div></div>
          <input class="entrada" type="date" name="riego" data-id="${p.id}"
                 data-original="${p.ultimo_riego || ''}" value="${p.ultimo_riego || ''}"
                 max="${hoy()}" style="width:auto;padding:9px 11px;font-size:16px">
        </div>`).join('')}

      <h3 class="ajustes-titulo">Temporada</h3>
      <div class="dos">
        <div class="campo"><label>Invierno desde</label>
          <select class="entrada" name="invierno_desde">${meses(a.invierno_desde)}</select></div>
        <div class="campo"><label>Hasta</label>
          <select class="entrada" name="invierno_hasta">${meses(a.invierno_hasta)}</select></div>
      </div>
      <div class="fila-sub wrap">El resto del año es verano. Las plantas que tienen frecuencia de
        invierno la usan solas en esos meses.</div>

      <h3 class="ajustes-titulo">Avisos</h3>
      <label class="interruptor"><input type="checkbox" name="avisos_activos" ${marca('avisos_activos')}>
        Enviar avisos</label>
      <div class="campo"><label>Cuántos al día</label>
        <div class="pastillas" data-grupo="avisos_n">
          ${[1, 2, 3].map((k) => `<button type="button" class="pastilla" data-valor="${k}"
             aria-pressed="${k === n}">${k}</button>`).join('')}
        </div></div>
      <div class="horas-avisos" data-n="${n}">
        ${[0, 1, 2].map((i) => `
          <div class="campo hora-aviso" data-i="${i}"><label>${['Primero', 'Segundo', 'Tercero'][i]}</label>
            <select class="entrada" name="hora_${i}">${horas(a.avisos_horas[i] ?? sugeridas[i])}</select></div>`).join('')}
      </div>
      <label class="interruptor"><input type="checkbox" name="avisos_insistir" ${marca('avisos_insistir')}>
        Insistir cada día mientras algo siga atrasado</label>
      <div class="campo" style="margin-top:6px"><label>Qué avisar</label>
        <label class="interruptor"><input type="checkbox" name="avisos_plantas" ${marca('avisos_plantas')}> Riego de plantas</label>
        <label class="interruptor"><input type="checkbox" name="avisos_servicios" ${marca('avisos_servicios')}> Servicios por vencer</label>
        <label class="interruptor"><input type="checkbox" name="avisos_tareas" ${marca('avisos_tareas')}> Tareas atrasadas</label>
      </div>
      <div id="avisos-telefono">${bloqueAvisosTelefono()}</div>

      <button class="btn acento" type="submit">Guardar ajustes</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}

// ------------------------------------------------------- avisos al telefono

const hayPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const esIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const instalada = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

function deB64u(s) {
  const r = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(r + '='.repeat((4 - (r.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function suscripcionActual() {
  if (!hayPush()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** El bloque se pinta primero vacio y se completa al saber el estado del telefono. */
function bloqueAvisosTelefono() {
  setTimeout(actualizarBloqueAvisos, 0);
  return '<div class="fila-sub">Revisando este teléfono…</div>';
}

async function actualizarBloqueAvisos() {
  const cont = $('#avisos-telefono');
  if (!cont) return;
  let html;
  if (!hayPush()) {
    html = esIOS() && !instalada()
      ? `<div class="aviso info">${iconos.destello}<span>Para recibir avisos, abre la app desde su ícono:
         en Safari toca Compartir → <b>Agregar a inicio</b>, y entra desde ahí.</span></div>`
      : `<div class="aviso info">${iconos.alerta}<span>Este navegador no permite avisos.
         En iPhone necesitas iOS 16.4 o más nuevo.</span></div>`;
  } else if (Notification.permission === 'denied') {
    html = `<div class="aviso malo">${iconos.alerta}<span>Los avisos están bloqueados en este teléfono.
      Actívalos en Ajustes del iPhone → Notificaciones → La Nutria App.</span></div>`;
  } else {
    const sub = await suscripcionActual().catch(() => null);
    html = sub
      ? `<div class="aviso bueno" style="margin-bottom:10px">${iconos.chulo}<span>Avisos activos en este teléfono.</span></div>
         <div class="dos">
           <button class="btn suave" type="button" data-accion="probar-aviso">Probar aviso</button>
           <button class="btn fantasma" type="button" data-accion="desactivar-avisos">Desactivar</button>
         </div>`
      : `<button class="btn suave" type="button" data-accion="activar-avisos">
           ${iconos.destello} Activar avisos en este teléfono</button>
         <div class="fila-sub wrap" style="margin-top:6px">Cada uno los activa en su propio teléfono.</div>`;
  }
  if ($('#avisos-telefono')) $('#avisos-telefono').innerHTML = html;
}

/**
 * Se llama directo desde el toque: iOS solo muestra el permiso si la peticion
 * nace de un gesto, asi que requestPermission va antes de cualquier otra espera.
 */
async function activarAvisos(b) {
  b.disabled = true;
  try {
    const permiso = await Notification.requestPermission();
    if (permiso !== 'granted') throw new Error('No diste permiso para los avisos');
    const reg = await navigator.serviceWorker.ready;
    const { clave } = await api.clavePush();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: deB64u(clave) });
    await guardarSub(sub);
    brindis('Avisos activados en este teléfono');
  } catch (e) {
    brindis(e.message || 'No se pudieron activar');
  }
  actualizarBloqueAvisos();
}

function guardarSub(sub) {
  const j = sub.toJSON();
  return api.guardarSuscripcion(estado.usuario.id, j.endpoint, j.keys.p256dh, j.keys.auth,
    navigator.userAgent.slice(0, 160));
}

/**
 * El telefono puede renovar su suscripcion por su cuenta; al abrir la app se
 * vuelve a guardar para que la base no se quede con una direccion vieja.
 */
async function sincronizarSuscripcion() {
  try {
    if (!hayPush() || Notification.permission !== 'granted' || !estado.usuario) return;
    const sub = await suscripcionActual();
    if (sub) await guardarSub(sub);
  } catch { /* sin red no pasa nada: se intenta en la proxima apertura */ }
}

/** Abre la seccion que pide la URL (?vista=tareas&seg=plantas), p. ej. desde un aviso. */
function irDesdeUrl(url) {
  const q = new URL(url, location.href).searchParams;
  const vista = q.get('vista');
  if (vista && SECCIONES.some((s) => s.id === vista)) estado.vista = vista;
  const seg = q.get('seg');
  if (seg === 'plantas' || seg === 'tareas') estado.casaSeg = seg;
  return !!vista;
}

async function hojaDetalleGasto(gastoId) {
  const g = (estado.d.gastos || []).find((x) => x.id === gastoId);
  if (!g) return;

  abrirHoja(`
    <h2 id="hoja-titulo">${escapar(g.comercio || g.categoria || 'Gasto')}</h2>
    <div class="monto-grande">${soles(g.monto_pen)}</div>
    <div class="fila-sub" style="margin-bottom:16px">
      ${escapar(fechaCorta(g.fecha_gasto))} · ${escapar(g.categoria || 'Sin categoría')}
      · pagó ${escapar(g.pagado_por_nombre)}
    </div>
    <div id="detalle-items"><div class="fila-sub">Cargando el detalle…</div></div>
    ${g.drive_url ? `<a class="btn suave" href="${g.drive_url}" target="_blank"
        rel="noopener" style="margin-top:14px">Ver la boleta en Drive</a>` : ''}
    <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cerrar</button>`);

  try {
    const items = await api.traerItems(gastoId);
    const cont = $('#detalle-items');
    if (!cont) return;
    if (!items.length) {
      cont.innerHTML = `<div class="aviso info">${iconos.destello}
        Este gasto no tiene desglose. Solo lo tienen las boletas que se leyeron con foto.</div>`;
      return;
    }
    const suma = items.reduce((a, i) => a + Number(i.precio || 0), 0);
    cont.innerHTML = `
      <div class="tarjeta plana" style="margin:0">
        <div class="tarjeta-cab"><h2 style="font-size:15px;color:var(--ink-3)">
          Qué se compró · ${items.length} producto${items.length > 1 ? 's' : ''}</h2></div>
        ${items.map((i) => `
          <div class="fila">
            <div class="fila-txt">
              <div class="fila-tit">${escapar(i.nombre)}</div>
              ${i.cantidad || Number(i.descuento) > 0 ? `<div class="fila-sub">${
                [i.cantidad ? `${Number(i.cantidad)}${i.unidad ? ' ' + escapar(i.unidad) : ''}` : '',
                 Number(i.descuento) > 0 ? `descuento ${solesTxt(i.descuento)}` : '']
                  .filter(Boolean).join(' · ')}</div>` : ''}
              ${i.detalle ? `<div class="fila-sub" style="white-space:normal;font-size:12px;margin-top:2px">${escapar(i.detalle)}</div>` : ''}
            </div>
            <div class="fila-val">${i.precio != null ? solesTxt(i.precio) : '—'}</div>
          </div>`).join('')}
      </div>
      ${Math.abs(suma - Number(g.monto_pen)) > 0.5
        ? `<div class="aviso info" style="margin-top:10px">${iconos.alerta}
             Los productos suman ${solesTxt(suma)} y el total es ${solesTxt(g.monto_pen)}.
             Puede haber descuentos o líneas que no se leyeron.</div>`
        : ''}`;
  } catch {
    const cont = $('#detalle-items');
    if (cont) cont.innerHTML = '<div class="fila-sub">No se pudo cargar el detalle.</div>';
  }
}

function hojaServicio(servicio = null) {
  const editar = !!servicio;
  const mensual = estado.tipos.find((t) => t.reparto_default === 'default');
  const cats = estado.categorias.filter((c) => c.tipo_id === mensual?.id);

  abrirHoja(`
    <h2 id="hoja-titulo">${editar ? 'Editar servicio' : 'Nuevo servicio'}</h2>
    <form data-form="servicio" data-id="${servicio?.servicio_id || ''}">
      <div class="campo">
        <label>Nombre</label>
        <input class="entrada" name="nombre" required placeholder="Luz, Internet, Alquiler…"
               value="${escapar(servicio?.nombre ?? '')}">
      </div>

      <div class="campo">
        <label>Categoría</label>
        <div class="pastillas" data-grupo="categoria">
          ${cats.map((c, i) => `
            <button type="button" class="pastilla" data-valor="${c.id}"
              aria-pressed="${servicio ? servicio.categoria_id === c.id : i === 0}">
              ${escapar(c.nombre)}</button>`).join('')}
        </div>
      </div>

      <div class="dos">
        <div class="campo">
          <label>Monto estimado</label>
          <input class="entrada" name="monto_estimado" type="number" step="0.01"
                 inputmode="decimal" value="${servicio?.monto_estimado ?? ''}">
        </div>
        <div class="campo">
          <label>Vence el día</label>
          <input class="entrada" name="dia_vencimiento" type="number" min="1" max="31"
                 required value="${servicio?.dia_vencimiento ?? 15}">
        </div>
      </div>

      <label class="interruptor"><input type="checkbox" name="monto_fijo"
        ${servicio?.monto_fijo ? 'checked' : ''}>
        Monto fijo cada mes: se marca pagado con un toque</label>

      <div class="campo">
        <label>Quién lo paga</label>
        <div class="pastillas" data-grupo="responsable_id">
          ${estado.usuarios.map((u) => `
            <button type="button" class="pastilla persona" data-valor="${u.id}"
              style="--tono:${u.color}"
              aria-pressed="${(servicio?.responsable_id ?? estado.usuario.id) === u.id}">
              ${escapar(u.nombre)}</button>`).join('')}
        </div>
      </div>

      <div class="dos">
        <div class="campo">
          <label>Proveedor</label>
          <input class="entrada" name="proveedor" placeholder="PLUZ, Movistar…"
                 value="${escapar(servicio?.proveedor ?? '')}">
        </div>
        <div class="campo">
          <label>N° de suministro</label>
          <input class="entrada" name="numero_suministro" inputmode="numeric"
                 value="${escapar(servicio?.numero_suministro ?? '')}">
        </div>
      </div>

      <div class="aviso info">${iconos.destello}
        Con el número de suministro, la app reconoce sola de qué servicio es cada recibo.</div>

      <button class="btn acento" type="submit">${editar ? 'Guardar cambios' : 'Crear servicio'}</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}

function hojaPagar(pagoId) {
  const s = (estado.d.servicios || []).find((x) => x.pago_id === pagoId);
  if (!s) return;
  // Monto fijo y aun pendiente: no hay nada que escribir, solo confirmar.
  const fijo = s.monto_fijo && s.estado !== 'pagado' && Number(s.monto) > 0;

  abrirHoja(`
    <h2 id="hoja-titulo">${escapar(s.nombre)}</h2>
    <div class="fila" style="border:0;padding-top:0">
      <div class="fila-txt">
        <div class="serv-fecha ${s.urgencia}">Vence el ${escapar(fechaLarga(s.fecha_vencimiento))}</div>
      </div>
      <span class="cinta ${s.urgencia}">${
        s.urgencia === 'pagado' ? 'Pagado'
        : s.urgencia === 'vencido' ? 'Vencido'
        : s.urgencia === 'hoy' ? 'Vence hoy' : 'Al día'}</span>
    </div>

    <form data-form="pagar" data-id="${pagoId}">
      ${fijo ? `
      <input type="hidden" name="monto" value="${s.monto}">
      <div class="campo">
        <label>Monto fijo</label>
        <div class="monto-grande">${soles(s.monto)}</div>
      </div>` : `
      <div class="campo">
        <label class="zona-foto" id="zona-recibo">
          ${iconos.subir}
          <strong>Subir el recibo</strong>
          <small>PDF o foto · Gemini lee el monto y el vencimiento</small>
          <input type="file" accept="image/*,application/pdf" name="recibo">
        </label>
        <div id="estado-recibo"></div>
      </div>

      <div class="campo">
        <label>Monto a pagar</label>
        <input class="entrada" name="monto" type="number" step="0.01" inputmode="decimal"
               min="0.01" required value="${s.monto ?? ''}" placeholder="Monto de este mes"
               style="font-size:26px;font-weight:750">
      </div>`}

      <div class="dos">
        <div class="campo">
          <label>Fecha de pago</label>
          <input class="entrada" name="fecha" type="date" value="${hoy()}">
        </div>
        <div class="campo">
          <label>Puso la plata</label>
          <div class="pastillas" data-grupo="pagado_por">
            ${estado.usuarios.map((u) => `
              <button type="button" class="pastilla persona" data-valor="${u.id}"
                style="--tono:${u.color}"
                aria-pressed="${(s.responsable_id ?? estado.usuario.id) === u.id}">
                ${escapar(u.nombre)}</button>`).join('')}
          </div>
        </div>
      </div>

      ${s.estado === 'pagado'
        ? `<div class="aviso bueno">${iconos.chulo} Ya está pagado${s.drive_url
            ? ` · <a href="${s.drive_url}" target="_blank" rel="noopener"
                 style="color:inherit;text-decoration:underline">ver recibo</a>` : ''}</div>`
        : `<button class="btn acento" type="submit">${fijo ? 'Ya pagué' : 'Marcar como pagado'}</button>`}

      <button class="btn suave" type="button" data-accion="editar-servicio"
              data-id="${s.pago_id}">Editar servicio</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cerrar</button>
    </form>`);
}

/**
 * Saldar la deuda del mes. El sentido lo da el signo del saldo: si debo, yo le
 * paso a la otra persona; si me deben, ella me pasa a mí. El monto se puede
 * bajar para un pago parcial.
 */
function hojaSaldar() {
  const yo   = (estado.d.balanceMes || []).find((b) => b.usuario_id === estado.usuario.id);
  const otro = estado.usuarios.find((u) => u.id !== estado.usuario.id);
  const saldo = Number(yo?.saldo || 0);
  if (!otro || Math.abs(saldo) < 0.01) return;

  const debo = saldo < 0;
  const monto = Math.abs(saldo).toFixed(2);
  const de = debo ? estado.usuario : otro;
  const a  = debo ? otro : estado.usuario;

  abrirHoja(`
    <h2 id="hoja-titulo">Saldar cuentas</h2>
    <p class="fila-sub" style="white-space:normal;margin:0 0 14px">
      ${escapar(de.nombre)} le pasó plata a ${escapar(a.nombre)}. No cuenta como gasto:
      solo pone el saldo de los dos en cero.
    </p>
    <form data-form="saldar" data-de="${de.id}" data-a="${a.id}" data-cliente="${uuid()}">
      <div class="campo">
        <label>Monto</label>
        <input class="entrada" name="monto" type="number" step="0.01" inputmode="decimal"
               required min="0.01" max="${monto}" value="${monto}"
               style="font-size:26px;font-weight:750">
      </div>
      <div class="campo">
        <label>Fecha</label>
        <input class="entrada" name="fecha" type="date" value="${fechaPorDefecto()}">
        ${estado.periodo < periodoDe(hoy())
          ? `<div class="fila-sub" style="white-space:normal;margin-top:6px">
               Un pago cuenta en el mes de su fecha: así salda ${escapar(MESES[+estado.periodo.slice(5) - 1])}
               y no deja un saldo a favor en el mes actual.</div>` : ''}
      </div>
      <button class="btn acento" type="submit">Registrar pago</button>
      <button class="btn fantasma" type="button" data-accion="cerrar-hoja">Cancelar</button>
    </form>`);
}

const grupoValor = (form, grupo) =>
  form.querySelector(`[data-grupo="${grupo}"] [aria-pressed="true"]`)?.dataset.valor || null;

// --------------------------------------------------------------------- datos

async function cargar() {
  const p = estado.periodo;
  const [gastos, balance, balanceMes, total, resumen, lista, tareas, servicios, plantas, ajustes] = await Promise.all([
    api.traerGastos(p), api.traerBalance(), api.traerBalanceMes(p), api.traerTotalMes(p),
    api.traerResumenMes(p), api.traerLista(), api.traerTareas(),
    api.traerServicios(p), api.traerPlantas(),
    api.traerAjustes().catch(() => estado.ajustes),
  ].map((x) => x.catch(() => [])));
  // Si se cambio de mes mientras esto cargaba, la respuesta es de otro mes: pisar
  // el estado con ella mostraria numeros de un mes bajo el titulo de otro.
  if (p !== estado.periodo) return false;
  estado.d = { gastos, balance, balanceMes, total, resumen, lista, tareas, servicios, plantas };
  if (ajustes && !Array.isArray(ajustes)) estado.ajustes = ajustes;
  return true;
}

function pintar() {
  $('#cabecera').innerHTML = cabecera();
  $('#vista').innerHTML = { inicio: vInicio, gastos: vGastos, servicios: vServicios,
                            lista: vLista, tareas: vTareas }[estado.vista]();
  $('#tabbar').innerHTML = SECCIONES.map((s) => `
    <button data-accion="ir" data-vista="${s.id}"
            ${estado.vista === s.id ? 'aria-current="page"' : ''}>
      ${iconos[s.ic]}<span>${s.txt}</span></button>`).join('');
  const fab = $('#flotante');
  fab.hidden = !['gastos', 'servicios', 'tareas'].includes(estado.vista);
  fab.innerHTML = iconos.mas;
}

async function refrescar() {
  if (await cargar()) pintar();
}

// ---------------------------------------------------------------------- cola

async function vaciarCola(avisar = false) {
  const items = await cola.pendientes();
  estado.enCola = items.length;
  if (!items.length) { $('#cabecera').innerHTML = cabecera(); return; }
  if (!navigator.onLine) return;

  let subidos = 0;
  for (const item of items) {
    try {
      const r = await api.guardarGasto(item.payload);
      await cola.sacar(item.client_uuid);
      subidos++;
      if (r.id && item.payload.foto) api.subirBoleta(r.id).catch(() => {});
    } catch (e) {
      await cola.anotarFallo(item, e.message);
    }
  }
  estado.enCola = await cola.contar();
  if (subidos) {
    if (avisar) brindis(`${subidos} gasto${subidos > 1 ? 's' : ''} sincronizado${subidos > 1 ? 's' : ''}`);
    await refrescar();
  } else {
    $('#cabecera').innerHTML = cabecera();
  }
}

// ------------------------------------------------------------------- eventos

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-accion]');
  if (!b) return;
  const { accion, id, vista } = b.dataset;

  if (accion === 'ir') { vibrar(); estado.vista = vista; pintar(); }

  if (accion === 'mes') {
    const actual = periodoDe(hoy());
    const min = estado.periodoInicio && estado.periodoInicio < actual ? estado.periodoInicio : actual;
    const pedido = b.dataset.delta === 'hoy' ? actual : sumarMes(estado.periodo, +b.dataset.delta);
    const nuevo = pedido > actual ? actual : pedido < min ? min : pedido;
    if (nuevo === estado.periodo) return;
    vibrar();
    estado.periodo = nuevo;
    // El titulo cambia al instante; los numeros, cuando llegan
    $('#cabecera').innerHTML = cabecera();
    await refrescar();
  }

  if (accion === 'cerrar-hoja') cerrarHoja();

  if (accion === 'salir') {
    api.salir();
    localStorage.removeItem('nutria_usuario');
    cerrarHoja();
    pintarEntrar();
  }
  if (accion === 'cambiar-usuario') hojaUsuario();

  if (accion === 'elegir-usuario') {
    estado.usuario = estado.usuarios.find((u) => u.id === id);
    localStorage.setItem('nutria_usuario', id);
    cerrarHoja(); pintar();
  }

  if (accion === 'marcar-item') {
    vibrar();
    const marcada = b.dataset.marcada === '1';
    b.dataset.marcada = marcada ? '0' : '1';
    b.closest('.fila').classList.toggle('hecho', !marcada);
    try {
      await api.cambiarItem(id, {
        comprado: !marcada,
        comprado_por: !marcada ? estado.usuario.id : null,
      });
      await refrescar();
    } catch { brindis('No se pudo guardar'); }
  }

  if (accion === 'borrar-item') {
    vibrar();
    b.closest('.fila').style.opacity = '.3';
    try { await api.borrarItem(id); await refrescar(); }
    catch { brindis('No se pudo quitar'); }
  }

  if (accion === 'completar-tarea') {
    vibrar(14);
    b.dataset.marcada = '1';
    try {
      await api.completarTarea(id, estado.usuario.id);
      brindis('Hecho, le toca al otro');
      await refrescar();
    } catch { brindis('No se pudo completar'); }
  }

  if (accion === 'abrir-servicio' && id) { vibrar(); hojaPagar(id); }

  if (accion === 'abrir-gasto' && id) { vibrar(); hojaDetalleGasto(id); }

  if (accion === 'editar-servicio') {
    const s = (estado.d.servicios || []).find((x) => x.pago_id === id);
    if (s) hojaServicio(s);
  }

  if (accion === 'saldar') hojaSaldar();

  if (accion === 'casa-seg') {
    vibrar();
    estado.casaSeg = b.dataset.seg;
    try { localStorage.setItem('nutria_casa_seg', estado.casaSeg); } catch { /* nada */ }
    pintar();
  }

  if (accion === 'ajustes-casa') hojaAjustesCasa();

  if (accion === 'activar-avisos') activarAvisos(b);

  if (accion === 'probar-aviso') {
    b.disabled = true;
    try {
      const sub = await suscripcionActual();
      if (!sub) throw new Error('Este teléfono no tiene los avisos activos');
      await api.probarAviso(sub.endpoint);
      brindis('Aviso enviado: debería llegarte en segundos');
    } catch (e) {
      // "Error 502" es que el servicio de push (Apple) rechazo el envio
      brindis(/^Error \d+$/.test(e.message) ? `El aviso no salió (${e.message.toLowerCase()})` : e.message);
    }
    b.disabled = false;
    actualizarBloqueAvisos();
  }

  if (accion === 'desactivar-avisos') {
    b.disabled = true;
    try {
      const sub = await suscripcionActual();
      if (sub) { await api.borrarSuscripcion(sub.endpoint).catch(() => {}); await sub.unsubscribe(); }
      brindis('Avisos desactivados en este teléfono');
    } catch { brindis('No se pudo desactivar'); }
    actualizarBloqueAvisos();
  }

  if (accion === 'editar-planta') {
    const pl = (estado.d.plantas || []).find((x) => x.id === id);
    if (pl) hojaPlanta(pl);
  }

  if (accion === 'regar') {
    const pl = (estado.d.plantas || []).find((x) => x.id === id);
    if (!pl || b.disabled) return;
    vibrar(14);
    b.disabled = true;
    b.dataset.marcada = '1';
    try {
      await api.regarPlanta(id, estado.usuario.id);
      await refrescar();
      const ya = (estado.d.plantas || []).find((x) => x.id === id);
      brindis(`${pl.nombre}: listo${ya?.proxima_fecha ? `. La próxima, ${fechaCorta(ya.proxima_fecha).toLowerCase()}` : ''}`);
    } catch {
      brindis('No se pudo guardar');
      b.disabled = false; b.dataset.marcada = '0';
    }
  }

  if (accion === 'quitar-planta') {
    const pl = (estado.d.plantas || []).find((x) => x.id === id);
    if (!pl || !confirm(`¿Quitar a ${pl.nombre}? Deja de aparecer y de avisar.`)) return;
    try {
      await api.actualizarPlanta(id, { activa: false });
      cerrarHoja(); brindis(`${pl.nombre} ya no está en la lista`); await refrescar();
    } catch { brindis('No se pudo quitar'); }
  }

  if (accion === 'registrar-compra') {
    const comprados = estado.d.lista.filter((i) => i.comprado);
    const cat = estado.categorias.find((c) => /supermercado/i.test(c.nombre));
    hojaGasto({
      categoria_id: cat?.id,
      descripcion: comprados.map((i) => i.nombre).join(', ').slice(0, 400),
    });
    $('#hoja').dataset.desdeLista = '1';
  }
});

$('#fondo-hoja').addEventListener('click', cerrarHoja);

$('#flotante').addEventListener('click', () => {
  vibrar();
  if (estado.vista === 'tareas') estado.casaSeg === 'plantas' ? hojaPlanta() : hojaTarea();
  else if (estado.vista === 'servicios') hojaServicio();
  else hojaGasto();
});

// Selección dentro de los grupos de pastillas
document.addEventListener('click', (ev) => {
  const p = ev.target.closest('.pastilla[data-valor]');
  if (!p) return;
  const grupo = p.closest('[data-grupo]');
  grupo.querySelectorAll('.pastilla')
    .forEach((o) => o.setAttribute('aria-pressed', String(o === p)));

  if (grupo.dataset.grupo === 'tema') {
    try { localStorage.setItem('nutria_tema', p.dataset.valor); } catch { /* nada */ }
    aplicarTema(p.dataset.valor);
    pintar();   // las barras de colores eligen paleta segun el tema
  }

  if (grupo.dataset.grupo === 'avisos_n') {
    const c = $('.horas-avisos');
    if (c) c.dataset.n = p.dataset.valor;
  }

  // El tipo manda: cambia las categorías disponibles y precarga el reparto.
  // Los botones de reparto siguen ahí para corregir un caso raro.
  if (grupo.dataset.grupo === 'tipo') {
    const cont = $('#pastillas-categoria');
    if (cont) cont.innerHTML = pastillasCategoria(p.dataset.valor);
    const reparto = p.dataset.reparto;
    document.querySelectorAll('[data-grupo="reparto_tipo"] .pastilla')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.valor === reparto)));
  }
});

// Foto: comprimir, mostrar y mandar a leer
document.addEventListener('change', async (ev) => {
  const inp = ev.target;
  if (inp.name !== 'foto' || !inp.files?.[0]) return;

  const zona = $('#zona-foto');
  const est = $('#estado-foto');
  try {
    const foto = await comprimir(inp.files[0]);
    estado.fotoPendiente = foto;
    zona.innerHTML = `<img src="data:image/jpeg;base64,${foto.base64}" alt="Boleta">`;

    est.innerHTML = `<div class="leyendo">
      <span class="girando">${iconos.destello}</span> Leyendo la boleta…</div>`;

    const r = await api.leerBoleta(foto);
    const d = r.datos || {};
    estado.lecturaIA = d;

    const form = document.querySelector('[data-form="gasto"]');
    if (d.monto_total) form.monto.value = Number(d.monto_total).toFixed(2);
    if (d.comercio) form.comercio.value = d.comercio;
    if (d.fecha && /^\d{4}-\d{2}-\d{2}$/.test(d.fecha)) form.fecha_gasto.value = d.fecha;
    if (r.categoria_id) {
      form.querySelectorAll('[data-grupo="categoria"] .pastilla').forEach((p) =>
        p.setAttribute('aria-pressed', String(p.dataset.valor === r.categoria_id)));
    }
    const conf = Math.round((d.confianza ?? 0) * 100);
    est.innerHTML = `<div class="aviso ${conf >= 70 ? 'bueno' : 'info'}" style="margin-top:9px">
      ${iconos.destello} Leído con ${conf}% de confianza. Revisa antes de guardar.</div>`;
  } catch (e) {
    est.innerHTML = `<div class="aviso malo" style="margin-top:9px">
      ${iconos.cerrar} No se pudo leer: ${escapar(e.message)}. Llena los campos a mano.</div>`;
  }
});

// Recibo de servicio: se lee con Gemini y se guarda para subirlo al confirmar
document.addEventListener('change', async (ev) => {
  const inp = ev.target;
  if (inp.name !== 'recibo' || !inp.files?.[0]) return;

  const archivo = inp.files[0];
  const zona = $('#zona-recibo');
  const est  = $('#estado-recibo');

  try {
    // Los PDF van tal cual; las fotos se comprimen antes de viajar
    const datos = archivo.type.includes('pdf')
      ? await leerComoBase64(archivo)
      : await comprimir(archivo);
    estado.reciboPendiente = datos;

    zona.innerHTML = archivo.type.includes('pdf')
      ? `${iconos.recibo}<strong>${escapar(archivo.name)}</strong><small>PDF listo para subir</small>`
      : `<img src="data:image/jpeg;base64,${datos.base64}" alt="Recibo">`;

    est.innerHTML = `<div class="leyendo">
      <span class="girando">${iconos.destello}</span> Leyendo el recibo…</div>`;

    const r = await api.leerRecibo(datos);
    const d = r.datos || {};
    estado.lecturaIA = d;

    const form = document.querySelector('[data-form="pagar"]');
    if (d.monto_total) form.monto.value = Number(d.monto_total).toFixed(2);

    const conf = Math.round((d.confianza ?? 0) * 100);
    const extra = [
      d.fecha_vencimiento ? `vence ${d.fecha_vencimiento}` : '',
      d.consumo != null ? `${d.consumo} ${d.unidad_consumo || ''}` : '',
    ].filter(Boolean).join(' · ');
    est.innerHTML = `<div class="aviso ${conf >= 70 ? 'bueno' : 'info'}" style="margin-top:9px">
      ${iconos.destello} Leído con ${conf}% de confianza${extra ? ' · ' + escapar(extra) : ''}.
      Revisa el monto antes de confirmar.</div>`;
  } catch (e) {
    est.innerHTML = `<div class="aviso malo" style="margin-top:9px">
      ${iconos.cerrar} No se pudo leer: ${escapar(e.message)}. Pon el monto a mano.</div>`;
  }
});

// Formularios
document.addEventListener('submit', async (ev) => {
  const form = ev.target;
  ev.preventDefault();

  if (form.dataset.form === 'entrar') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Entrando…';
    try {
      await api.entrar(form.email.value, form.password.value);
      await arrancar();
    } catch (e) {
      pintarEntrar(e.message);
    }
    return;
  }

  if (form.dataset.form === 'item') {
    const nombre = form.nombre.value.trim();
    if (!nombre) return;
    form.nombre.value = '';
    vibrar();
    try {
      await api.agregarItem({
        client_uuid: uuid(), nombre,
        agregado_por: estado.usuario.id,
        orden: estado.d.lista.length,
      });
      await refrescar();
    } catch { brindis('Sin conexión: no se agregó'); }
  }

  if (form.dataset.form === 'tarea') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await api.crearTarea({
        client_uuid: uuid(),
        titulo: form.titulo.value.trim(),
        frecuencia_dias: +form.frecuencia_dias.value,
        proxima_fecha: form.proxima_fecha.value,
        asignado_a: grupoValor(form, 'asignado_a'),
        icono: 'tarea',
        orden: estado.d.tareas.length + 10,
      });
      cerrarHoja(); brindis('Tarea creada'); await refrescar();
    } catch (e) { brindis('No se pudo crear'); btn.disabled = false; }
  }

  if (form.dataset.form === 'servicio') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    const datos = {
      nombre: form.nombre.value.trim(),
      categoria_id: grupoValor(form, 'categoria'),
      responsable_id: grupoValor(form, 'responsable_id'),
      dia_vencimiento: +form.dia_vencimiento.value,
      monto_estimado: form.monto_estimado.value ? +form.monto_estimado.value : null,
      monto_fijo: form.monto_fijo.checked && !!form.monto_estimado.value,
      proveedor: form.proveedor.value.trim() || null,
      numero_suministro: form.numero_suministro.value.replace(/\D/g, '') || null,
    };
    try {
      if (form.dataset.id) {
        await api.actualizarServicio(form.dataset.id, datos);
      } else {
        await api.crearServicio({ ...datos, orden: (estado.d.servicios || []).length + 1 });
        // Un servicio nuevo necesita su pago de este mes desde ya
        await api.generarPagos(estado.periodo).catch(() => {});
      }
      cerrarHoja(); brindis('Servicio guardado'); await refrescar();
    } catch (e) { brindis('No se pudo guardar'); btn.disabled = false; }
    return;
  }

  if (form.dataset.form === 'planta') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    const t = (k) => form[k].value.trim() || null;
    const datos = {
      nombre: form.nombre.value.trim(),
      especie: t('especie'), accion: form.accion.value.trim() || 'Regar',
      cantidad: t('cantidad'), cantidad_invierno: t('cantidad_invierno'),
      instruccion: t('instruccion'), nota: t('nota'),
      frecuencia_dias: +form.frecuencia_dias.value,
      frecuencia_invierno: form.frecuencia_invierno.value ? +form.frecuencia_invierno.value : null,
    };
    // La fecha puesta a mano no dice quien rego: se limpia quien
    if ((form.ultimo_riego.value || '') !== form.dataset.riego) {
      datos.ultimo_riego = form.ultimo_riego.value || null;
      datos.ultimo_por = null;
    }
    try {
      if (form.dataset.id) await api.actualizarPlanta(form.dataset.id, datos);
      else await api.crearPlanta({ ...datos, orden: (estado.d.plantas || []).length + 1 });
      cerrarHoja(); brindis(form.dataset.id ? 'Planta guardada' : 'Planta agregada'); await refrescar();
    } catch { brindis('No se pudo guardar'); btn.disabled = false; }
    return;
  }

  if (form.dataset.form === 'ajustes') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    const n = +(grupoValor(form, 'avisos_n') || 1);
    const horas = [...new Set([0, 1, 2].slice(0, n).map((i) => +form[`hora_${i}`].value))]
      .sort((x, y) => x - y);
    const ajustes = {
      invierno_desde: +form.invierno_desde.value,
      invierno_hasta: +form.invierno_hasta.value,
      avisos_activos: form.avisos_activos.checked,
      avisos_horas: horas,
      avisos_insistir: form.avisos_insistir.checked,
      avisos_plantas: form.avisos_plantas.checked,
      avisos_servicios: form.avisos_servicios.checked,
      avisos_tareas: form.avisos_tareas.checked,
    };
    // Solo se tocan las plantas cuya fecha cambio
    const riegos = [...form.querySelectorAll('input[name="riego"]')]
      .filter((i) => i.value !== i.dataset.original)
      .map((i) => api.actualizarPlanta(i.dataset.id, { ultimo_riego: i.value || null, ultimo_por: null }));
    try {
      await Promise.all([api.guardarAjustes(ajustes), ...riegos]);
      cerrarHoja(); brindis('Ajustes guardados'); await refrescar();
    } catch { brindis('No se pudo guardar'); btn.disabled = false; }
    return;
  }

  if (form.dataset.form === 'saldar') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true; btn.textContent = 'Guardando…';
    try {
      // El uuid nace al abrir la hoja, no al enviar: si el envio se repite por
      // mala señal, el servidor reconoce la misma liquidacion y no la duplica.
      await api.saldarDeuda(
        form.dataset.de, form.dataset.a, +form.monto.value,
        form.fecha.value || fechaPorDefecto(), form.dataset.cliente,
      );
      cerrarHoja(); brindis('Pago registrado'); await refrescar();
    } catch (e) {
      brindis('No se pudo registrar el pago');
      btn.disabled = false; btn.textContent = 'Registrar pago';
    }
    return;
  }

  if (form.dataset.form === 'pagar') {
    const btn = form.querySelector('[type="submit"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Guardando…'; }
    const pagoId = form.dataset.id;
    const monto = +form.monto.value;
    const recibo = estado.reciboPendiente;
    const ocr = estado.lecturaIA;

    try {
      // El monto se guarda ANTES de subir el archivo: el nombre del PDF en
      // Drive lo lleva dentro, y con el estimado saldria equivocado.
      await api.guardarComprobante(pagoId, { monto });
      if (recibo) await api.guardarRecibo(pagoId, recibo, ocr).catch(() => {});
      await api.pagarServicio(
        pagoId, estado.usuario.id, monto,
        form.fecha.value || hoy(), grupoValor(form, 'pagado_por'),
      );
      cerrarHoja(); brindis('Pagado y registrado'); await refrescar();
    } catch (e) {
      brindis('No se pudo registrar el pago');
      if (btn) { btn.disabled = false; btn.textContent = 'Marcar como pagado'; }
    }
    return;
  }

  if (form.dataset.form === 'gasto') {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;

    const payload = {
      client_uuid: uuid(),
      registrado_por: estado.usuario.id,
      pagado_por: grupoValor(form, 'pagado_por'),
      categoria_id: grupoValor(form, 'categoria'),
      monto: +form.monto.value,
      comercio: form.comercio.value.trim() || null,
      descripcion: form.descripcion.value.trim() || null,
      fecha_gasto: form.fecha_gasto.value || fechaPorDefecto(),
      reparto_tipo: grupoValor(form, 'reparto_tipo'),
      foto: estado.fotoPendiente || undefined,
      // La lectura de Gemini viaja entera: adentro van los productos con su
      // precio, que antes se leian y se tiraban.
      ocr: estado.lecturaIA || undefined,
    };
    const desdeLista = $('#hoja').dataset.desdeLista === '1';
    cerrarHoja();

    try {
      const r = await api.guardarGasto(payload);
      brindis('Gasto guardado');
      if (r.id && payload.foto) api.subirBoleta(r.id).catch(() => {});
      if (desdeLista) await api.borrarComprados().catch(() => {});
    } catch {
      // Sin señal: a la cola, y se sube solo cuando vuelva
      await cola.encolar({ client_uuid: payload.client_uuid, payload, intentos: 0 });
      estado.enCola = await cola.contar();
      brindis('Sin conexión: guardado en la cola');
    }
    $('#hoja').dataset.desdeLista = '0';
    await refrescar();
  }
});

window.addEventListener('online', () => vaciarCola(true));
setInterval(() => vaciarCola(false), REINTENTO_MS);

// --------------------------------------------------------------------- arranque

async function arrancar() {
  if (!api.haySesion()) { pintarEntrar(); return; }

  // Si se abrio desde un aviso, ir a esa seccion y limpiar la URL
  if (irDesdeUrl(location.href)) history.replaceState(null, '', location.pathname);

  try {
    [estado.usuarios, estado.categorias, estado.tipos] = await Promise.all([
      api.traerUsuarios(), api.traerCategorias(), api.traerTipos(),
    ]);
  } catch (e) {
    // Un 401 es sesión vencida; cualquier otra cosa, falta de red
    if (String(e.message).startsWith('401')) {
      api.salir();
      pintarEntrar('Tu sesión venció. Entra otra vez.');
      return;
    }
    $('#vista').innerHTML = `<div class="vacio">${nutriaDormida(72)}
      <strong>Sin conexión</strong>
      <p>Abre la app con señal la primera vez para descargar los datos.</p></div>`;
    return;
  }

  // Sin usuarios visibles la sesión no sirve de nada: las políticas la rechazan
  if (!estado.usuarios.length) {
    api.salir();
    pintarEntrar('Esa cuenta no tiene acceso. Revisa el correo y la contraseña.');
    return;
  }

  const guardado = localStorage.getItem('nutria_usuario');
  estado.usuario = estado.usuarios.find((u) => u.id === guardado) || null;

  estado.enCola = await cola.contar();
  api.periodoInicio().then((p) => { if (typeof p === 'string') { estado.periodoInicio = p; pintar(); } })
    .catch(() => {});
  await refrescar();
  if (!estado.usuario) hojaUsuario();
  vaciarCola(false);

  // Rescatar lo que no llego a Drive en intentos anteriores. Sin esto una
  // boleta que fallo se quedaba en Storage para siempre, porque el barrido
  // solo corria si alguien lo disparaba a mano.
  const colgados = (estado.d.gastos || [])
    .some((g) => g.drive_estado === 'pendiente' || g.drive_estado === 'error');
  if (colgados) api.reintentarDrive().catch(() => {});

  sincronizarSuscripcion();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      // updateViaCache none: el navegador no debe servir el sw.js viejo desde
      // su propio cache, o las actualizaciones nunca llegarian.
      const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      reg.update();
      // Si entra una version nueva mientras la app esta abierta, se recarga
      // sola en cuanto toma el control.
      navigator.serviceWorker.addEventListener('message', (ev) => {
        if (ev.data?.tipo === 'ir' && irDesdeUrl(ev.data.url)) { cerrarHoja(); pintar(); }
      });
      let recargando = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (recargando) return;
        recargando = true;
        // Se recarga en la misma seccion: con un reload pelado se volvia a
        // Inicio, y quien abria un aviso justo tras una actualizacion perdia
        // el destino (las plantas, los servicios).
        const q = new URLSearchParams({ vista: estado.vista });
        if (estado.vista === 'tareas') q.set('seg', estado.casaSeg);
        location.replace(`${location.pathname}?${q}`);
      });
    } catch { /* sin service worker se sigue funcionando, solo que sin offline */ }
  });
}

arrancar();
