// Lo que guarda la TV ⇄ lo que viaja al usuario en la nube: un mapa plano con una ficha por clave.
//   P|<perfil>            perfil              { name, color, kids }
//   <perfil>|f|<título>   Mi lista            { i: ficha, n: orden }
//   <perfil>|p|<título>   por dónde va        { i: ficha, t, d, lang, next, at }
//   <perfil>|r            canales recientes   [fichas]
//   <perfil>|w            episodios vistos    { clave: fecha }
//   <perfil>|t            gustos              { cats, genres, t }
//   K|pin                 PIN del modo infantil (para que un perfil de niños también pida PIN en la TV nueva)
// Cada cosa viaja sola: dos TVs que cambian cosas distintas nunca se pisan. De lo último sincronizado la TV solo
// recuerda la huella de cada ficha ("base"); comparando se sabe qué cambió aquí, qué cambió en otra TV y qué se quitó.
import { shortKey } from './catalog.js';

const MAX_PROGRESS = 50;
const MAX_RECENTS = 20;

// Lo justo para pintar la tarjeta y volver a abrirla. Los enlaces de video no viajan: vencen, pesan, y los de una
// lista propia suelen llevar usuario y contraseña. Cada TV los saca de su catálogo.
const FIELDS = ['type', 'key', 'src', 'name', 'title', 'year', 'rating', 'quality', 'runtime', 'lang', 'subs', 'kids', 'genre',
  'poster', 'art', 'logo', 'country', 'geo', 'not247', 'slug', 'path', 'direct', 'iaId', 'plutoId',
  'seriesKey', 'seriesId', 'seriesName', 'seriesSlug', 'season', 'number', 'genres', 'cats', 'languages',
  'repelisOnly', 'repelisSlug'];

// Lo de una lista propia (M3U) se queda en su TV.
function isPrivate(item) {
  return !item || !item.key || !!item.customVod || /^custom/.test(item.src || '') || /^customvod:/.test(item.key);
}

export function slim(item) {
  const out = {};
  FIELDS.forEach(f => {
    const v = item[f];
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length) || (typeof v === 'string' && v.length > 600)) return;
    out[f] = v;
  });
  const seasons = Array.isArray(item.seasons) ? item.seasons.length : item.seasons;
  if (seasons) out.seasons = seasons;
  const text = item.overview || item.summary;
  if (text && (item.type === 'movie' || item.type === 'series')) out.overview = String(text).slice(0, 200);
  return out;
}

// Ficha que llegó de otra TV, con lo que el resto de la app da por hecho. Un canal llega sin urls: vale el de su catálogo.
function expand(i) {
  const item = Object.assign({}, i);
  if (item.type) item.genres = item.genres || [];
  else { item.cats = item.cats || ['other']; item.urls = []; }
  return item;
}

function hash(v) {
  return v === undefined ? '' : shortKey(JSON.stringify(v));
}

export function hashes(map) {
  const out = {};
  Object.keys(map).forEach(k => { out[k] = hash(map[k]); });
  return out;
}

// 'p1|f|pluto:1' -> { id: 'p1', kind: 'f', key: 'pluto:1' } · 'P|p1' -> { profile: 'p1' }
function splitKey(k) {
  const a = k.indexOf('|');
  if (k.slice(0, a) === 'P') return { profile: k.slice(a + 1) };
  const b = k.indexOf('|', a + 1);
  return b < 0 ? { id: k.slice(0, a), kind: k.slice(a + 1), key: '' } : { id: k.slice(0, a), kind: k.slice(a + 1, b), key: k.slice(b + 1) };
}

function group(k) {
  const s = splitKey(k);
  return s.profile ? '' : s.id + '|' + s.kind;
}

function isDiagKey(k) {
  return typeof k === 'string' && k.indexOf('D|') === 0;
}

// list: perfiles · read(id): { favorites, recents, progress, watched, taste }, con null en lo que no está guardado.
// lost: lo que no está. Si la TV perdió sus datos (memoria llena o dañada) eso no es "el usuario lo borró".
export function pack(list, read, kidsPin, diagEntry) {
  const map = {};
  const lost = {};
  if (kidsPin) map['K|pin'] = kidsPin; else lost['K|pin'] = true;
  if (diagEntry && isDiagKey(diagEntry.key) && diagEntry.val) map[diagEntry.key] = diagEntry.val;
  list.forEach(p => {
    map['P|' + p.id] = { name: p.name, color: p.color, kids: !!p.kids };
    const u = read(p.id);
    const id = p.id + '|';
    if (!u.favorites) lost[id + 'f'] = true;
    else u.favorites.forEach(f => { if (!isPrivate(f)) map[id + 'f|' + f.key] = { i: slim(f), n: f.favAt || 0 }; });
    if (!u.progress) lost[id + 'p'] = true;
    else {
      Object.keys(u.progress).forEach(k => {
        const e = u.progress[k];
        if (e && !isPrivate(e.item)) {
          map[id + 'p|' + k] = { i: slim(e.item), t: e.t, d: e.d, lang: e.lang || '', el: e.explicitLang ? 1 : 0, next: e.readyNext ? 1 : 0, at: e.at };
        }
      });
    }
    if (!u.recents) lost[id + 'r'] = true;
    else {
      const recents = u.recents.filter(r => !isPrivate(r)).map(slim);
      if (recents.length) map[id + 'r'] = recents;
    }
    if (!u.watched) lost[id + 'w'] = true;
    else if (Object.keys(u.watched).length) map[id + 'w'] = u.watched;
    if (!u.taste) lost[id + 't'] = true;
    else map[id + 't'] = { cats: u.taste.cats, genres: u.taste.genres, t: u.taste.t };
  });
  return { map, lost };
}

// Qué cambió en esta TV desde la última vez.
export function diff(base, map, lost) {
  const set = {};
  const del = [];
  let recover = false;
  Object.keys(map).forEach(k => { if (base[k] !== hash(map[k])) set[k] = map[k]; });
  Object.keys(base).forEach(k => {
    if (isDiagKey(k) || map[k] !== undefined) return;
    if (lost[group(k)]) recover = true; else del.push(k);
  });
  return { set, del, recover, empty: !del.length && !Object.keys(set).length };
}

// La misma ficha cambió en dos TVs a la vez.
function settle(k, mine, theirs) {
  if (isDiagKey(k)) return ((mine && mine.at) || 0) >= ((theirs && theirs.at) || 0) ? mine : theirs;
  const s = splitKey(k);
  if (s.kind === 'p') return mine.at > theirs.at ? mine : theirs;
  if (s.kind === 'r') {
    return mine.concat(theirs.filter(r => !mine.some(m => m.key === r.key))).slice(0, MAX_RECENTS);
  }
  if (s.kind === 'w') return Object.assign({}, theirs, mine);
  if (s.kind === 't') {
    const top = kind => {
      const out = Object.assign({}, theirs[kind]);
      Object.keys(mine[kind] || {}).forEach(x => { out[x] = Math.max(out[x] || 0, mine[kind][x]); });
      return out;
    };
    return { cats: top('cats'), genres: top('genres'), t: Math.max(mine.t || 0, theirs.t || 0) };
  }
  return theirs;
}

function cleanMergedProgress(out) {
  const keys = Object.keys(out);
  keys.forEach(k => {
    const s = splitKey(k);
    if (s.profile || s.kind !== 'p') return;
    const entry = out[k];
    const w = out[s.id + '|w'];
    const watchedAt = w && w[s.key];
    if (typeof watchedAt === 'number' && (entry ? (entry.at || 0) : 0) <= watchedAt) {
      delete out[k];
    }
  });
  const bestBySeries = {};
  Object.keys(out).forEach(k => {
    const s = splitKey(k);
    if (s.profile || s.kind !== 'p') return;
    const entry = out[k];
    const item = entry && entry.i;
    if (!item || item.type !== 'episode' || !item.seriesKey) return;
    const gk = s.id + '|' + item.seriesKey;
    const prev = bestBySeries[gk];
    if (!prev) {
      bestBySeries[gk] = { k, entry };
      return;
    }
    const a = entry;
    const b = prev.entry;
    const aAt = a.at || 0;
    const bAt = b.at || 0;
    const aSea = Number(item.season) || 0;
    const bSea = Number(b.i.season) || 0;
    const aNum = Number(item.number) || 0;
    const bNum = Number(b.i.number) || 0;
    const aT = a.t || 0;
    const bT = b.t || 0;
    const aWins = aAt !== bAt ? aAt > bAt
      : aSea !== bSea ? aSea > bSea
      : aNum !== bNum ? aNum > bNum
      : aT > bT;
    if (aWins) {
      delete out[prev.k];
      bestBySeries[gk] = { k, entry };
    } else {
      delete out[k];
    }
  });
}

// Junta lo de esta TV con lo de la nube. Entre "lo cambiaron aquí" y "lo quitaron allá" gana el cambio: nada se pierde.
export function merge(base, mine, theirs, lost) {
  const out = {};
  Object.keys(Object.assign({}, theirs, mine)).forEach(k => {
    const l = mine[k];
    const r = theirs[k];
    if (isDiagKey(k)) {
      const dv = (l !== undefined && r !== undefined) ? settle(k, l, r) : (l !== undefined ? l : r);
      if (dv !== undefined) out[k] = dv;
      return;
    }
    const lh = hash(l);
    const rh = hash(r);
    const b = base[k] || '';
    let v;
    if (lh === rh) v = l;
    else if (lh === b || (l === undefined && lost[group(k)])) v = r;
    else if (rh === b) v = l;
    else v = l === undefined ? r : r === undefined ? l : settle(k, l, r);
    if (v !== undefined) out[k] = v;
  });
  cleanMergedProgress(out);
  return out;
}

// De cómo está la TV a cómo debe quedar: [{ k, v }] (v sin valor = quitarlo).
export function changes(from, to) {
  const out = [];
  Object.keys(to).forEach(k => { if (!isDiagKey(k) && hash(from[k]) !== hash(to[k])) out.push({ k, v: to[k] }); });
  Object.keys(from).forEach(k => { if (!isDiagKey(k) && to[k] === undefined) out.push({ k }); });
  return out.map(c => Object.assign(splitKey(c.k), { v: c.v }));
}

// Si la ficha es la misma, la que ya estaba en la TV trae más datos.
function keep(old, i) {
  return old && hash(slim(old)) === hash(i) ? old : expand(i);
}

// Aplica los cambios a lo guardado de un perfil. Devuelve los nombres de lo que cambió.
export function patchUser(u, list) {
  const touched = {};
  list.forEach(c => {
    if (c.kind === 'f') {
      const favs = u.favorites || [];
      const old = favs.filter(f => f.key === c.key)[0];
      u.favorites = favs.filter(f => f.key !== c.key);
      if (c.v) u.favorites.push(Object.assign({}, keep(old, c.v.i), { favAt: c.v.n }));
      touched.favorites = true;
    } else if (c.kind === 'p') {
      const old = u.progress && u.progress[c.key];
      u.progress = Object.assign({}, u.progress);
      if (c.v) u.progress[c.key] = { item: keep(old && old.item, c.v.i), t: c.v.t, d: c.v.d, lang: c.v.lang || '', explicitLang: !!c.v.el, readyNext: !!c.v.next, at: c.v.at };
      else delete u.progress[c.key];
      touched.progress = true;
    } else if (c.kind === 'r') {
      const own = u.recents || [];
      u.recents = (c.v || []).map(i => keep(own.filter(r => r.key === i.key)[0], i)).concat(own.filter(isPrivate)).slice(0, MAX_RECENTS);
      touched.recents = true;
    } else if (c.kind === 'w') {
      u.watched = c.v || {};
      touched.watched = true;
    } else if (c.kind === 't') {
      u.taste = c.v || { cats: {}, genres: {}, t: Date.now() };
      touched.taste = true;
    }
  });
  if (touched.favorites) u.favorites.sort((a, b) => (b.favAt || 0) - (a.favAt || 0) || (a.key < b.key ? -1 : 1));
  if (touched.progress) {
    Object.keys(u.progress).sort((a, b) => u.progress[b].at - u.progress[a].at).slice(MAX_PROGRESS).forEach(k => { delete u.progress[k]; });
  }
  return Object.keys(touched);
}

// Perfiles con el mismo nombre creados por separado en dos TVs son la misma persona: [[idDeAquí, idDeLaNube]].
export function twinProfiles(list, doc) {
  const name = p => String(p.name || '').trim().toLowerCase() + (p.kids ? '|k' : '');
  const taken = {};
  list.forEach(p => { taken[p.id] = true; });
  const out = [];
  list.forEach(p => {
    if (doc['P|' + p.id]) return;
    const k = Object.keys(doc).filter(x => x.indexOf('P|') === 0 && !taken[x.slice(2)] && name(doc[x]) === name(p))[0];
    if (!k) return;
    taken[k.slice(2)] = true;
    out.push([p.id, k.slice(2)]);
  });
  return out;
}
