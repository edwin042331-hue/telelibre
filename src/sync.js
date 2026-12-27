// Usuario en la nube: los mismos perfiles, Mi lista y "por dónde iba" en todas las TVs.
// Sin internet la TV sigue igual que siempre: todo se guarda primero aquí y se sube cuando se puede.
import { load, save, remove, state, saveSettings, profiles, readUser, writeUser, setProfile, removeProfile, moveProfile, watchUserData } from './store.js';
import { postJson } from './net.js';
import { reloadTaste } from './smart.js';
import { pack, hashes, diff, merge, changes, patchUser, twinProfiles } from './sync-data.js';
import { recordTrace, deviceId, buildDiagSnapshot } from './diag.js';
import { platform } from './platform.js';

// Dirección del servidor (carpeta cuentas/, publicado en Netlify). Vacía: la app no muestra nada de usuarios.
export const SYNC_URL = 'https://telelibre-cuentas.netlify.app/api';

const AFTER_CHANGE = 4000;
const WHILE_PLAYING = 60 * 1000;
const POLL = 10 * 60 * 1000;

const ERRORS = {
  login: 'El usuario o la clave no son correctos',
  invite: 'Ese código de invitación no es correcto',
  tries: 'Muchos códigos equivocados: prueba mañana',
  taken: 'Ese usuario ya existe: prueba con otro',
  easy: 'Esa clave es muy fácil de adivinar: prueba con otra',
  locked: 'Muchos intentos seguidos: espera 15 minutos',
  slow: 'Hoy se crearon muchos usuarios desde esta casa: prueba mañana',
  full: 'Por ahora no se aceptan usuarios nuevos',
  off: 'La sesión se cerró: entra otra vez con tu usuario'
};

// { user, token, rev, at }: la sesión de esta TV · base: huella de lo último sincronizado.
let link = load('sync', null);
let base = load('syncbase', null) || {};
let post = body => postJson(SYNC_URL, body);
let hooks = { playing: () => false, changed() {}, closed() {} };
let running = null;
let timer = null;
let timerAt = 0;
let poll = null;
let failures = 0;
let lastTry = 0;
let applying = false;
let lastBeaconAt = 0;
let lastBeaconPayload = '';
let pendingBeacon = null;
let diagPayload = null;
let lastAutoDiagAt = 0;

export function ackBeacon(newRev) {
  if (!pendingBeacon || !link || link !== pendingBeacon.me) return false;
  if (typeof newRev !== 'number' || !isFinite(newRev) || newRev < 0) return false;
  Object.assign(base, pendingBeacon.setHashes);
  pendingBeacon.del.forEach(k => { delete base[k]; });
  link.rev = newRev;
  link.at = Date.now();
  pendingBeacon = null;
  remember(link);
  return true;
}
if (typeof window !== 'undefined') window.__telelibreBeaconAck = ackBeacon;

export function available() {
  return !!SYNC_URL;
}

export function username() {
  return link ? link.user : '';
}

export function statusText() {
  if (!link) return '';
  if (failures) return 'Sin conexión: lo nuevo se subirá cuando vuelva el internet';
  const min = link.at ? Math.floor((Date.now() - link.at) / 60000) : -1;
  return min < 0 ? 'Conectando…' : min < 1 ? 'Al día hace un momento' : min < 60 ? 'Al día hace ' + min + ' min' : 'Al día hace ' + Math.floor(min / 60) + ' h';
}

// h: playing() (se está viendo algo) · changed({ switched }) (llegaron novedades de otra TV; switched: quitaron el perfil
// que estaba en uso) · closed() (cerraron la sesión desde otra TV).
export function init(h) {
  hooks = Object.assign(hooks, h);
  if (h.post) post = h.post;
  watchUserData(() => { if (!applying) soon(hooks.playing() ? WHILE_PLAYING : AFTER_CHANGE); });
  poll = setInterval(() => { if (!hooks.playing()) wake(POLL); }, POLL);
  return syncNow();
}

export function stop() {
  clearInterval(poll);
  clearTimeout(timer);
}

// Sincroniza dentro de ms (si ya hay una cita antes, se queda esa).
export function soon(ms, urgent) {
  if (!link) return;
  if (failures && !urgent) ms = Math.max(ms, 20000);
  const at = Date.now() + ms;
  if (timer && timerAt <= at) return;
  clearTimeout(timer);
  timerAt = at;
  timer = setTimeout(syncNow, ms);
}

// El usuario volvió a la TV: ver si hay novedades, si hace rato que no se pregunta.
export function wake(quietMs) {
  if (link && Date.now() - lastTry > quietMs) soon(0, true);
}

// Envía al instante los cambios pendientes al apagar o pasar la app a segundo plano, sin esperar al timer ni perder la petición.
export function flushOnHide() {
  const hasNativeBeacon = typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.syncBeacon === 'function';
  if (!link || !SYNC_URL || (running && !hasNativeBeacon)) return false;
  if (typeof window !== 'undefined' && !window.__telelibreBeaconAck) window.__telelibreBeaconAck = ackBeacon;
  const now = Date.now();
  const before = here();
  const d = diff(base, before.map, before.lost);
  if (d.empty || d.recover) return false;
  const payload = JSON.stringify({ op: 'sync', user: link.user, token: link.token, rev: link.rev, set: d.set, del: d.del });
  if (now - lastBeaconAt < 3000 && payload === lastBeaconPayload) return true;
  lastBeaconAt = now;
  lastBeaconPayload = payload;
  pendingBeacon = running ? null : { me: link, setHashes: hashes(d.set), del: d.del.slice() };
  try {
    if (hasNativeBeacon) {
      const sent = window.TeleLibreNative.syncBeacon(SYNC_URL, payload);
      if (sent !== false) {
        recordTrace('↑ Progreso enviado al salir (beacon)', 'sync');
        return true;
      }
    }
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      if (navigator.sendBeacon(SYNC_URL, payload)) return true;
    }
  } catch (e) { /* respaldo por fetch/xhr abajo */ }
  pendingBeacon = null;
  lastBeaconPayload = '';
  if (!running) syncNow();
  return true;
}

export function syncNow() {
  clearTimeout(timer);
  timer = null;
  if (!link) return Promise.resolve();
  if (running) { soon(1500); return running; }
  lastTry = Date.now();
  const me = link;
  running = round(me, 0).then(() => {
    running = null;
    if (link !== me) return;
    failures = 0;
    me.at = Date.now();
    save('sync', me);
  }, err => {
    running = null;
    if (link !== me) return;
    if (err.code === 'off') { forget(); hooks.closed(); return; }
    failures++;
    if (failures <= 2) recordTrace('✗ Sync sin conexión: ' + ((err && err.message) || 'error'), 'sync');
    soon(Math.min(30000 * Math.pow(2, failures - 1), 15 * 60 * 1000));
  });
  return running;
}

function send(body) {
  return post(body).then(r => {
    if (!r || !r.error) return r;
    const err = new Error(ERRORS[r.error] || 'El servidor no respondió: prueba de nuevo');
    err.code = r.error;
    throw err;
  }, () => { throw new Error('Sin conexión: revisa el internet de la TV'); });
}

function ask(op, extra) {
  return send(Object.assign({ op, user: link.user, token: link.token }, extra));
}

function here() {
  const diagEntry = diagPayload ? { key: 'D|' + deviceId(platform), val: diagPayload } : null;
  return pack(profiles.list, readUser, state.settings.kids && state.settings.kids.pin, diagEntry);
}

export function diagDeviceId() {
  return deviceId(platform);
}

export function pushDiagNow(reason) {
  if (!link) return Promise.resolve(false);
  if (reason === 'auto' && Date.now() - lastAutoDiagAt < 3 * 60 * 1000) return Promise.resolve(false);
  if (reason === 'auto') lastAutoDiagAt = Date.now();
  const ver = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
  diagPayload = buildDiagSnapshot({ version: ver, platform });
  return syncNow().then(() => true, () => false);
}

function remember(me) {
  save('sync', me);
  save('syncbase', base);
}

function round(me, n) {
  const before = here();
  const d = diff(base, before.map, before.lost);
  return ask('sync', { rev: d.recover ? -1 : me.rev, set: d.set, del: d.del }).then(r => {
    if (link !== me) return null;
    if (!r || typeof r.rev !== 'number') throw new Error('Respuesta inválida');
    pendingBeacon = null;
    if (!r.stale) {
      Object.assign(base, hashes(d.set));
      d.del.forEach(k => { delete base[k]; });
      me.rev = r.rev;
      if (!d.empty) remember(me);
      return null;
    }
    // Otra TV subió algo: se junta con lo de aquí (tal como está ahora, no como estaba al preguntar).
    const now = here();
    const done = apply(changes(now.map, merge(base, now.map, r.doc, now.lost)));
    if (!done) return null;
    base = hashes(r.doc);
    me.rev = r.rev;
    remember(me);
    if (done.changed) {
      recordTrace('↓ Novedades sincronizadas (rev ' + r.rev + ')', 'sync');
      hooks.changed(done);
    }
    const left = here();
    return n < 3 && !diff(base, left.map, left.lost).empty ? round(me, n + 1) : null;
  });
}

// Devuelve null si no se puede ahora mismo: quitaron en otra TV el perfil de quien está viendo algo en esta.
function apply(list) {
  const active = profiles.active;
  const gone = list.filter(c => c.profile && !c.v).map(c => c.profile);
  if (gone.indexOf(active) >= 0 && hooks.playing()) return null;
  const users = {};
  applying = true;
  try {
    list.forEach(c => {
      if (c.profile) { if (c.v) setProfile(c.profile, c.v); }
      else if (c.id === 'K') { if (c.v) setKidsPin(c.v); else clearKidsPin(); }
      else (users[c.id] = users[c.id] || []).push(c);
    });
    gone.forEach(removeProfile);
    Object.keys(users).forEach(id => {
      if (!profiles.list.some(p => p.id === id)) return;
      const u = readUser(id);
      const names = patchUser(u, users[id]);
      writeUser(id, u, names);
    });
  } finally {
    applying = false;
  }
  if (list.length) reloadTaste();
  return { changed: list.length > 0, switched: profiles.active !== active };
}

function setKidsPin(pin) {
  state.settings.kids = { on: !!(state.settings.kids && state.settings.kids.on), pin: String(pin) };
  saveSettings();
}

function clearKidsPin() {
  if (state.settings.kids && (state.settings.kids.pin || state.settings.kids.on)) {
    state.settings.kids.pin = '';
    state.settings.kids.on = false;
    saveSettings();
  }
}

// ---------- Crear, entrar y salir ----------
// Entrar es en dos pasos para poder preguntar qué hacer con lo que ya hay en esta TV: open() y después start().
// invite: el código de invitación de la casa (solo al crear el usuario).
export function open(op, user, pin, invite) {
  return send({ op, user, pin, invite }).then(r => ({ user, token: r.token, rev: r.rev, doc: r.doc || {} }));
}

// ¿Sirve este código de invitación? Se pregunta antes de pedir el usuario y la clave.
export function checkInvite(code) {
  return send({ op: 'invite', invite: code });
}

// ¿Hay algo en esta TV que se perdería al dejar solo lo del usuario?
export function hasLocalData() {
  return profiles.list.some(p => p.id !== 'p1' && p.id !== 'p2') || profiles.list.some(p => {
    const u = readUser(p.id);
    return (u.favorites && u.favorites.length) || (u.progress && Object.keys(u.progress).length);
  });
}

// keepLocal: juntar lo de esta TV con lo del usuario; si no, queda solo lo del usuario.
export function start(session, keepLocal) {
  const doc = session.doc;
  // Un usuario recién creado todavía no tiene nada que poner en esta TV.
  if (!Object.keys(doc).some(k => k.indexOf('P|') === 0)) keepLocal = true;
  if (keepLocal) {
    applying = true;
    twinProfiles(profiles.list, doc).forEach(t => moveProfile(t[0], t[1]));
    applying = false;
  }
  const now = here();
  apply(changes(now.map, keepLocal ? merge({}, now.map, doc, now.lost) : doc));
  base = hashes(doc);
  failures = 0;
  pendingBeacon = null;
  lastBeaconAt = 0;
  lastBeaconPayload = '';
  link = { user: session.user, token: session.token, rev: session.rev };
  remember(link);
  return syncNow();
}

function forget() {
  link = null;
  base = {};
  failures = 0;
  pendingBeacon = null;
  lastBeaconAt = 0;
  lastBeaconPayload = '';
  clearTimeout(timer);
  timer = null;
  remove('sync');
  remove('syncbase');
}

// Lo guardado en esta TV se queda en ella.
export function signOut() {
  const bye = ask('logout').catch(() => {});
  forget();
  return bye;
}

export function changePin(pin) {
  return ask('pin', { pin });
}

export function erase() {
  return ask('erase').then(forget);
}
