// Persistencia local (favoritos, recientes, ajustes, caché de listas).
// localStorage puede fallar (cuota llena, modo privado): todo va en try/catch y la app sigue sin él.
import { snapshot } from './catalog.js';

const PREFIX = 'telelibre:';
const MAX_RECENTS = 20;

export function load(name, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + name);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

// Cachés que se pueden volver a descargar. Los datos del usuario (Mi lista, progreso, ajustes, gustos) no.
const CACHE_RE = /^telelibre:(cache:|vod:|pluto:series|epg:|verified|diag|trace|net)/;

function cacheKeysBySize() {
  const keys = [];
  if (typeof localStorage === 'undefined') return keys;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (CACHE_RE.test(k)) keys.push([k, (localStorage.getItem(k) || '').length]);
    }
  } catch (e) { /* almacenamiento no accesible */ }
  return keys.sort((a, b) => b[1] - a[1]).map(x => x[0]);
}

// Avisa cada vez que se guarda algo del usuario (perfiles, Mi lista, progreso…): así se sabe cuándo sincronizar.
const USER_RE = /^(u:|profiles$)/;
let watcher = null;
export function watchUserData(fn) {
  watcher = fn;
}

// Si no cabe (cuota de ~5 MB en las TVs): una caché solo falla; un dato del usuario libera cachés
// (de la más grande a la más chica) y reintenta, para que Mi lista o el progreso nunca se pierdan.
export function save(name, value) {
  const key = PREFIX + name;
  let text;
  try { text = JSON.stringify(value); } catch (e) { return false; }
  const isCache = CACHE_RE.test(key);
  for (let attempt = 0; attempt < 64; attempt++) {
    try {
      localStorage.setItem(key, text);
      if (watcher && USER_RE.test(name)) watcher(name);
      return true;
    } catch (e) {
      if (isCache) return false;
      const victims = cacheKeysBySize();
      if (!victims.length) return false;
      try { localStorage.removeItem(victims[0]); } catch (err) { return false; }
    }
  }
  return false;
}

// Uso aproximado de localStorage en bytes (para la pantalla de diagnóstico).
export function storageUsage() {
  let total = 0;
  let caches = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const n = (k.length + (localStorage.getItem(k) || '').length) * 2;
      total += n;
      if (CACHE_RE.test(k)) caches += n;
    }
  } catch (e) { /* sin almacenamiento */ }
  return { total, caches };
}

export function remove(name) {
  try { localStorage.removeItem(PREFIX + name); } catch (e) { /* sin almacenamiento */ }
}

// ---------- Perfiles ----------
// Cada perfil guarda lo suyo (Mi lista, progreso, vistos, recientes, gustos) bajo "u:<id>:".
// Los ajustes, la salud de los canales y las cachés son de la TV y se comparten.
const USER_DATA = ['favorites', 'recents', 'progress', 'watched', 'taste'];
export const COLORS = ['#ff3b5c', '#7b2ff7', '#1aa3ff', '#18b87a', '#ff9f1a', '#e83e8c'];
export const PROFILES_FROZEN = true;
export const DEFAULT_PROFILES = [
  { id: 'p1', name: 'Edwin', color: 0, kids: false },
  { id: 'p2', name: 'Lumi', color: 1, kids: false }
];

function initialProfiles() {
  const saved = load('profiles', null);
  if (!Array.isArray(saved) || !saved.length) {
    return DEFAULT_PROFILES.map(p => Object.assign({}, p));
  }
  if (saved.length === 1 && saved[0] && saved[0].id === 'p1' && saved[0].name === 'Principal') {
    const migrated = [
      { id: 'p1', name: 'Edwin', color: saved[0].color || 0, kids: !!saved[0].kids },
      { id: 'p2', name: 'Lumi', color: 1, kids: false }
    ];
    save('profiles', migrated);
    return migrated;
  }
  const hasCloudSession = !!load('sync', null);
  const list = saved.map(p => Object.assign({}, p));
  if (PROFILES_FROZEN) {
    let changed = false;
    const hasEdwin = list.some(p => String(p.name || '').trim().toLowerCase() === 'edwin');
    if (!hasEdwin) {
      list.forEach(p => {
        if (p.id === 'p1' && p.name === 'Principal') {
          p.name = 'Edwin';
          changed = true;
        }
      });
    }
    const hasLumi = list.some(p => String(p.name || '').trim().toLowerCase() === 'lumi');
    if (!hasLumi && !hasCloudSession && list.length < 6) {
      let id = 'p2';
      let n = 2;
      while (list.some(p => p.id === id)) { n++; id = 'p' + n; }
      list.push({ id, name: 'Lumi', color: 1, kids: false });
      changed = true;
    }
    if (changed) save('profiles', list);
  }
  return list;
}

export const profiles = {
  list: initialProfiles(),
  active: load('profile', 'p1')
};
if (!profiles.list.some(p => p.id === profiles.active)) profiles.active = profiles.list[0].id;

// Lo guardado antes de que existieran los perfiles pasa al perfil principal (una sola vez).
USER_DATA.forEach(name => {
  const old = load(name, null);
  if (old != null && load('u:p1:' + name, null) == null) save('u:p1:' + name, old);
  if (old != null) remove(name);
});

export function userKey(name) {
  return 'u:' + profiles.active + ':' + name;
}

export function activeProfile() {
  return profiles.list.filter(p => p.id === profiles.active)[0] || profiles.list[0];
}

function saveProfiles() {
  save('profiles', profiles.list);
}

export function addProfile(name, kids) {
  const p = { id: 'p' + Date.now().toString(36), name: name.slice(0, 20), color: profiles.list.length % COLORS.length, kids: !!kids };
  profiles.list.push(p);
  saveProfiles();
  return p;
}

// Borra el perfil y todo lo suyo. El último perfil no se puede borrar.
export function removeProfile(id) {
  if (profiles.list.length < 2) return false;
  profiles.list = profiles.list.filter(p => p.id !== id);
  saveProfiles();
  USER_DATA.concat('beat').forEach(name => remove('u:' + id + ':' + name));
  if (profiles.active === id) useProfile(profiles.list[0].id);
  return true;
}

export function renameProfile(id, name) {
  profiles.list.forEach(p => { if (p.id === id) p.name = name.slice(0, 20); });
  saveProfiles();
}

// Perfil que llega del usuario en la nube: se agrega o se actualiza.
export function setProfile(id, data) {
  let p = profiles.list.filter(x => x.id === id)[0];
  if (!p) { p = { id }; profiles.list.push(p); }
  p.name = String(data.name || 'Perfil').slice(0, 20);
  p.color = Number(data.color) || 0;
  p.kids = !!data.kids;
  saveProfiles();
}

// El perfil pasa a llamarse por dentro como su gemelo de la nube, con todo lo suyo.
export function moveProfile(id, newId) {
  USER_DATA.concat('beat').forEach(name => {
    const v = load('u:' + id + ':' + name, null);
    if (v != null) save('u:' + newId + ':' + name, v);
    remove('u:' + id + ':' + name);
  });
  profiles.list.forEach(p => { if (p.id === id) p.id = newId; });
  saveProfiles();
  if (profiles.active === id) useProfile(newId);
}

const DEFAULT_SETTINGS = { sources: {}, custom: [], customVod: [], hideGeo: true, hideNot247: false, english: true, qualityMode: 'auto' };

export const state = {
  settings: Object.assign({}, DEFAULT_SETTINGS, load('settings', {})),
  favorites: [],
  recents: [],
  // key -> { item, t (segundos vistos), d (duración), at (fecha) }
  progress: {},
  // Episodios terminados (para la marca ✓ y para saber cuál sigue).
  watched: {}
};
if (!Array.isArray(state.settings.custom)) state.settings.custom = [];
if (!Array.isArray(state.settings.customVod)) state.settings.customVod = [];

let lastAt = 0;

function bumpClock(progress) {
  if (!progress || typeof progress !== 'object') return;
  Object.keys(progress).forEach(k => {
    const p = progress[k];
    if (p && typeof p.at === 'number' && isFinite(p.at) && p.at > lastAt) lastAt = p.at;
  });
}

// El último segundo anotado mientras se veía (ver saveHeartbeat): vale si la TV se apagó antes del guardado completo.
function withBeat(id, progress) {
  const beat = load('u:' + id + ':beat', null);
  const p = beat && progress && progress[beat.k];
  if (p && beat.at > p.at) { p.t = beat.t; p.d = beat.d; p.at = beat.at; p.readyNext = false; }
  return progress;
}

// Mi lista va de lo último agregado a lo primero. Lo guardado antes de anotar cuándo se agregó conserva su puesto, al final.
function withOrder(list) {
  for (let i = list.length - 1, n = 0; i >= 0; i--) n = list[i].favAt = list[i].favAt || n + 1;
  return list;
}

function loadUserState() {
  state.favorites = withOrder(load(userKey('favorites'), []));
  state.recents = load(userKey('recents'), []);
  state.progress = withBeat(profiles.active, load(userKey('progress'), {}));
  bumpClock(state.progress);
  state.watched = load(userKey('watched'), {});
}
loadUserState();

// Todo lo de un perfil, para el usuario en la nube. null = no está guardado (o no se pudo leer).
export function readUser(id) {
  const u = {};
  USER_DATA.forEach(name => {
    u[name] = load('u:' + id + ':' + name, null);
    // Lo del perfil en uso está más al día en memoria (los gustos viven en smart.js y se guardan al momento).
    if (u[name] && id === profiles.active && name !== 'taste') u[name] = state[name];
  });
  if (u.favorites) withOrder(u.favorites);
  withBeat(id, u.progress);
  return u;
}

// names: cuáles cambiaron.
export function writeUser(id, u, names) {
  names.forEach(name => save('u:' + id + ':' + name, u[name]));
  if (names.indexOf('progress') >= 0) {
    remove('u:' + id + ':beat');
    bumpClock(u.progress);
  }
  if (id === profiles.active) loadUserState();
}

// Cambia de perfil (los gustos se recargan aparte: viven en smart.js).
export function useProfile(id) {
  profiles.active = id;
  save('profile', id);
  loadUserState();
}

export function saveSettings(syncChanged) {
  save('settings', state.settings);
  if (syncChanged && watcher) watcher('settings');
}

export function isFavorite(key) {
  return state.favorites.some(f => f.key === key);
}

// Devuelve true si quedó como favorito.
export function toggleFavorite(ch) {
  const was = isFavorite(ch.key);
  state.favorites = was ? state.favorites.filter(f => f.key !== ch.key) : [Object.assign(snapshot(ch), { favAt: Date.now() })].concat(state.favorites);
  save(userKey('favorites'), state.favorites);
  return !was;
}

export function pushRecent(ch) {
  state.recents = [snapshot(ch)].concat(state.recents.filter(r => r.key !== ch.key)).slice(0, MAX_RECENTS);
  save(userKey('recents'), state.recents);
}

export function clearRecents() {
  state.recents = [];
  save(userKey('recents'), state.recents);
}

const MAX_PROGRESS = 50;

export function isWatched(key) {
  return !!state.watched[key];
}

function markWatched(key) {
  state.watched[key] = Date.now();
  const keys = Object.keys(state.watched);
  if (keys.length > 3000) keys.sort((a, b) => state.watched[a] - state.watched[b]).slice(0, keys.length - 3000).forEach(k => { delete state.watched[k]; });
  save(userKey('watched'), state.watched);
}

// Hora de un guardado, siempre creciente: dos en el mismo milisegundo no deben empatar al ordenar, y lo que se ve aquí
// tiene que quedar por delante de lo que trajo otra TV aunque aquella tenga el reloj adelantado.
function stamp(prev) {
  lastAt = Math.max(Date.now(), lastAt + 1);
  return prev && prev.at >= lastAt ? prev.at + 1 : lastAt;
}

function isEarlierOrSameEpisode(a, b) {
  if (!a || !b) return false;
  const sa = Number(a.season) || 0;
  const na = Number(a.number) || 0;
  const sb = Number(b.season) || 0;
  const nb = Number(b.number) || 0;
  if (!sa || !na || !sb || !nb) return false;
  return sa < sb || (sa === sb && na <= nb);
}

export function saveProgress(item, t, d) {
  if (!d || t < 10) return;
  // Vista casi completa: sale de "Continuar viendo" (y un episodio queda marcado como visto, limpiando episodios viejos de la serie).
  if (t > d * 0.95) {
    delete state.progress[item.key];
    remove(userKey('beat'));
    if (item.type === 'episode') {
      markWatched(item.key);
      if (item.seriesKey) {
        Object.keys(state.progress).forEach(k => {
          const p = state.progress[k];
          if (p && p.item && p.item.seriesKey === item.seriesKey &&
            (k === item.key || isEarlierOrSameEpisode(p.item, item) || isWatched(k))) {
            delete state.progress[k];
          }
        });
      }
    }
  } else {
    if (item.type === 'episode' && item.seriesKey) {
      Object.keys(state.progress).forEach(k => {
        const p = state.progress[k];
        if (k !== item.key && p && p.item && p.item.seriesKey === item.seriesKey) {
          delete state.progress[k];
        }
      });
    }
    const lang = (item && (item._preferredLang || item._actualLang)) || '';
    state.progress[item.key] = { item: snapshot(item), t: Math.floor(t), d: Math.floor(d), lang: lang, explicitLang: !!(item && item._explicitLang), readyNext: false, at: stamp(state.progress[item.key]) };
  }
  const keys = Object.keys(state.progress).sort((a, b) => state.progress[b].at - state.progress[a].at);
  keys.slice(MAX_PROGRESS).forEach(k => { delete state.progress[k]; });
  save(userKey('progress'), state.progress);
}

// Mientras se ve algo solo se anota el segundo, en una llave chiquita. Escribir las 50 fichas completas (cientos de KB)
// cada cinco segundos le quitaba tiempo a las TVs lentas justo cuando están decodificando video.
export function saveHeartbeat(item, t, d) {
  if (!d || t < 10) return;
  const p = state.progress[item.key];
  if (t > d * 0.95) {
    // Ya se marcó como vista: no hay nada nuevo que anotar hasta que termine.
    if (p || (item.type === 'episode' && !isWatched(item.key))) saveProgress(item, t, d);
    return;
  }
  if (!p) { saveProgress(item, t, d); return; }
  p.t = Math.floor(t);
  p.d = Math.floor(d);
  p.at = stamp(p);
  p.readyNext = false;
  save(userKey('beat'), { k: item.key, t: p.t, d: p.d, at: p.at });
}

export function advanceSeriesProgress(watchedEp, nextEp) {
  if (watchedEp && watchedEp.type === 'episode') {
    markWatched(watchedEp.key);
    if (watchedEp.seriesKey) {
      Object.keys(state.progress).forEach(k => {
        const p = state.progress[k];
        if (p && p.item && p.item.seriesKey === watchedEp.seriesKey) {
          delete state.progress[k];
        }
      });
    }
  }
  if (nextEp && nextEp.type === 'episode' && !isWatched(nextEp.key)) {
    const lang = (watchedEp && (watchedEp._preferredLang || watchedEp._actualLang)) || '';
    state.progress[nextEp.key] = {
      item: snapshot(nextEp),
      t: 0,
      d: nextEp.runtime || 2700,
      lang: lang,
      explicitLang: !!(watchedEp && watchedEp._explicitLang),
      readyNext: true,
      at: stamp(state.progress[nextEp.key])
    };
  }
  remove(userKey('beat'));
  const keys = Object.keys(state.progress).sort((a, b) => state.progress[b].at - state.progress[a].at);
  keys.slice(MAX_PROGRESS).forEach(k => { delete state.progress[k]; });
  save(userKey('progress'), state.progress);
}

export function getProgress(key) {
  return state.progress[key] || null;
}

export function clearProgress(key) {
  delete state.progress[key];
  remove(userKey('beat'));
  save(userKey('progress'), state.progress);
}

// Una entrada por serie (su episodio más reciente no terminado), nunca episodios ya vistos.
export function continueWatching() {
  const seenSeries = {};
  return Object.keys(state.progress)
    .map(k => state.progress[k])
    .filter(p => p && p.item && !(p.item.type === 'episode' && isWatched(p.item.key)))
    .sort((a, b) => b.at - a.at)
    .map(p => p.item)
    .filter(item => {
      if (item.type !== 'episode') return true;
      if (seenSeries[item.seriesKey]) return false;
      seenSeries[item.seriesKey] = true;
      return true;
    });
}

// Último episodio con progreso no visto de una serie (para el botón "Continuar T1:E5").
export function lastEpisodeOf(seriesKey) {
  const list = Object.keys(state.progress).map(k => state.progress[k])
    .filter(p => p && p.item && p.item.type === 'episode' && p.item.seriesKey === seriesKey && !isWatched(p.item.key))
    .sort((a, b) => b.at - a.at);
  return list[0] || null;
}
