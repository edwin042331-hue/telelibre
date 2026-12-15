// Diagnóstico: guarda los últimos errores de la app (también los de promesas) para verlos en
// Ajustes → Diagnóstico. En Android TV además salen en `adb logcat` (etiqueta "chromium").
import { load, save } from './store.js';

const MAX = 15;
const MAX_TRACE = 40;
let errors = load('diag', []);
let traces = load('trace', []);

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
  try { save('trace', traces); } catch (e) { /* almacenamiento no disponible */ }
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
  try { save('trace', traces); } catch (e) { /* almacenamiento no disponible */ }
}
