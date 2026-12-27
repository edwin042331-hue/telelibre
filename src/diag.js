// Diagnóstico: guarda los últimos errores de la app (también los de promesas) para verlos en
// Ajustes → Diagnóstico. En Android TV además salen en `adb logcat` (etiqueta "chromium").
import { load, save } from './store.js';

const MAX = 15;
const MAX_TRACE = 40;
const rawErrors = load('diag', []);
const rawTraces = load('trace', []);
let errors = Array.isArray(rawErrors) ? rawErrors : [];
let traces = Array.isArray(rawTraces) ? rawTraces : [];
let traceFlushTimer = null;

function flushTrace() {
  if (traceFlushTimer) {
    clearTimeout(traceFlushTimer);
    traceFlushTimer = null;
  }
  try { save('trace', traces); } catch (e) { /* almacenamiento no disponible */ }
}

function scheduleTraceFlush() {
  if (traceFlushTimer || typeof localStorage === 'undefined') return;
  traceFlushTimer = setTimeout(() => {
    traceFlushTimer = null;
    try { save('trace', traces); } catch (e) { /* almacenamiento no disponible */ }
  }, 300);
}

function push(message, where) {
  const text = String(message || 'error desconocido').slice(0, 200);
  // El mismo error repetido (por ejemplo, en cada tecla) cuenta una vez.
  if (errors[0] && errors[0].m === text) { errors[0].n = (errors[0].n || 1) + 1; errors[0].at = Date.now(); }
  else errors.unshift({ m: text, w: where || '', at: Date.now(), n: 1 });
  errors = errors.slice(0, MAX);
  save('diag', errors);
}

export function installErrorCapture() {
  window.addEventListener('error', e => {
    // Imágenes o streams que no cargan no son errores de la app.
    if (e.target && e.target !== window) return;
    push(e.message, (e.filename || '').split('/').pop() + ':' + (e.lineno || 0));
  }, true);
  window.addEventListener('unhandledrejection', e => {
    const r = e.reason;
    push(r && r.message ? r.message : String(r), 'promesa');
  });
  window.addEventListener('pagehide', flushTrace);
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushTrace();
    });
  }
}

export function recordError(message, where) {
  push(message, where);
}

export function recentErrors() {
  return errors.slice();
}

export function clearErrors() {
  errors = [];
  save('diag', errors);
}

// Registro en vivo de alternancia y caídas de servidores (PoseidonHD / RepelisPlus / CDN).
export function recordTrace(message, where) {
  const text = String(message || '').trim().slice(0, 180);
  if (!text) return;
  traces.unshift({ m: text, w: where ? String(where).slice(0, 40) : '', at: Date.now() });
  if (traces.length > MAX_TRACE) traces.length = MAX_TRACE;
  scheduleTraceFlush();
  try {
    if (typeof console !== 'undefined' && typeof console.info === 'function') {
      console.info('[TeleLibre]', where ? where + ': ' : '', text);
    }
  } catch (e) { /* sin consola */ }
}

export function recentTrace() {
  return traces.slice();
}

export function clearTrace() {
  traces = [];
  flushTrace();
}

export function deviceId(plat) {
  const saved = load('devid', '');
  if (typeof saved === 'string' && /^[a-z0-9_]{3,20}$/i.test(saved)) return saved;
  const prefix = String(plat || 'tv').replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'tv';
  const suffix = Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, '') || '0001';
  const id = prefix + '_' + suffix;
  save('devid', id);
  return id;
}

export function buildDiagSnapshot(meta) {
  const m = meta || {};
  const net = load('net', null);
  return {
    v: String(m.version || '').slice(0, 20),
    p: String(m.platform || '').slice(0, 20),
    at: Date.now(),
    bw: net && net.bw > 0 ? Math.round(net.bw / 100000) / 10 : 0,
    t: traces.slice(0, 30).map(x => ({ at: x.at, w: x.w || '', m: String(x.m || '').slice(0, 120) })),
    e: errors.slice(0, 10).map(x => ({ at: x.at, w: x.w || '', n: x.n || 1, m: String(x.m || '').slice(0, 140) }))
  };
}
