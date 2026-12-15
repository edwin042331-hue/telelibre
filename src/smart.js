// "Inteligencia" local de la app: todo se calcula en la TV con lo que ve el usuario, sin servidores ni cuentas.
// - Inicio se reordena según el momento del día y el fin de semana.
// - Cada canal acumula éxitos/fallos al reproducirse: los que funcionan suben, los que nunca funcionan se esconden.
// - Recomendaciones "porque viste…" a partir de recientes, Mi lista y películas en progreso.
// - Tema claro/oscuro automático según la hora.
import { load, save, userKey } from './store.js';
import { categoryLabel, sortChannels, shortKey } from './catalog.js';
import { genreLabel } from './vod.js';
import { isResolvableServer } from './resolvers.js';

// ---------- Momento del día ----------
export function daypart(d) {
  const h = d.getHours();
  if (h < 5) return 'madrugada';
  if (h < 12) return 'manana';
  if (h < 19) return 'tarde';
  return 'noche';
}

export function greeting(d) {
  const p = daypart(d);
  return p === 'manana' ? 'Buenos días' : p === 'tarde' ? 'Buenas tardes' : 'Buenas noches';
}

const PRIORITY = {
  manana: ['country:do', 'cat:news', 'cat:kids', 'cat:sports', 'mv:pluto', 'cat:music'],
  tarde: ['country:do', 'cat:novelas', 'cat:entertainment', 'mv:pluto', 'cat:kids', 'cat:anime', 'cat:series'],
  noche: ['mv:pluto', 'cat:movies', 'country:do', 'cat:series', 'mv:subs', 'cat:crime', 'mv:g:terror'],
  madrugada: ['mv:pluto', 'cat:movies', 'mv:subs', 'cat:music', 'cat:series', 'cat:anime']
};

// Reordena filas: primero las prioritarias del momento (en su orden), luego el resto como venían.
export function orderForTime(rows, d) {
  const prio = PRIORITY[daypart(d)].slice();
  const day = d.getDay();
  if (day === 0 || day === 6) prio.splice(1, 0, 'cat:sports');
  const rank = id => { const i = prio.indexOf(id); return i < 0 ? 999 : i; };
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.id) - rank(b.r.id) || a.i - b.i).map(x => x.r);
}

// ---------- Salud de los canales ----------
// key -> [éxitos, fallos, últimaVez]
let health = load('health', {});
let healthTimer = null;

function persistHealth() {
  clearTimeout(healthTimer);
  healthTimer = setTimeout(() => {
    const keys = Object.keys(health);
    // Tope para no llenar localStorage: se quedan los 1500 más recientes.
    if (keys.length > 1500) {
      keys.sort((a, b) => health[b][2] - health[a][2]).slice(1500).forEach(k => { delete health[k]; });
    }
    save('health', health);
  }, 1000);
}

export function recordPlayback(key, ok) {
  const h = health[key] || [0, 0, 0];
  if (ok) { h[0]++; h[1] = 0; } else h[1]++;
  h[2] = Date.now();
  health[key] = h;
  persistHealth();
}

// Falló 3 veces seguidas y nunca funcionó en esta TV.
export function isDead(key) {
  const h = health[key];
  return !!h && h[0] === 0 && h[1] >= 3;
}

export function withoutDead(channels) {
  // Casi siempre no hay ninguno: no vale la pena preguntar canal por canal.
  if (!Object.keys(health).some(isDead)) return channels;
  return channels.filter(c => !isDead(c.key));
}

// ---------- Verificados por la revisión nocturna (GitHub Actions) ----------
let verified = {};
// Lo ya averiguado: sacar el identificador corto de 13,000 canales en cada repaso costaba más que ordenarlos.
let known = {};

export function setVerified(shortKeys) {
  verified = {};
  known = {};
  shortKeys.forEach(k => { verified[k] = true; });
}

export function isVerified(key) {
  if (known[key] === undefined) known[key] = !!verified[shortKey(key)];
  return known[key];
}

// Lo aprendido en esta TV manda; la revisión nocturna desempata entre los que nunca se han probado aquí.
function score(key) {
  const h = health[key];
  if (h && h[0] > 0) return 3;
  if (h && h[1] > 0) return -1;
  return isVerified(key) ? 1 : 0;
}

// Los que ya funcionaron primero, los que fallaron al final; entre iguales, como venían.
export function rankByHealth(items) {
  const groups = { '3': [], '1': [], '0': [], '-1': [] };
  items.forEach(it => { groups[score(it.key)].push(it); });
  return groups[3].concat(groups[1], groups[0], groups[-1]);
}

export function resetHealth() {
  health = {};
  save('health', health);
}

// ---------- Gustos ----------
// Minutos vistos por categoría (en vivo) y por género (películas), con olvido gradual:
// lo que viste hace meses pesa menos que lo de esta semana.
let taste = load(userKey('taste'), { cats: {}, genres: {}, t: Date.now() });

// Al cambiar de perfil, cada uno tiene sus propios gustos.
export function reloadTaste() {
  taste = load(userKey('taste'), { cats: {}, genres: {}, t: Date.now() });
}

function decay() {
  const weeks = (Date.now() - taste.t) / (7 * 864e5);
  if (weeks < 1) return;
  const f = Math.pow(0.85, weeks);
  ['cats', 'genres'].forEach(kind => Object.keys(taste[kind]).forEach(k => {
    taste[kind][k] *= f;
    if (taste[kind][k] < 0.5) delete taste[kind][k];
  }));
  taste.t = Date.now();
}

// seconds: tiempo real que se vio. Menos de 1 minuto no cuenta (fue zapping).
export function learnFrom(item, seconds) {
  if (!item || seconds < 60) return;
  decay();
  const minutes = Math.min(seconds, 3 * 3600) / 60;
  const kind = item.type === 'movie' ? 'genres' : 'cats';
  const keys = item.type === 'movie' ? item.genres || [] : (item.cats || []).filter(c => c !== 'general' && c !== 'other');
  keys.forEach(k => { taste[kind][k] = (taste[kind][k] || 0) + minutes / keys.length; });
  save(userKey('taste'), taste);
}

function topOf(map, n) {
  return Object.keys(map).sort((a, b) => map[b] - map[a]).slice(0, n);
}

// Para mostrar en Ajustes: "Te gusta: Comedia, Noticias, Anime".
export function tasteSummary() {
  const cats = topOf(taste.cats, 3).map(categoryLabel);
  const genres = topOf(taste.genres, 3).map(genreLabel);
  const all = [];
  for (let i = 0; i < 3; i++) { if (genres[i]) all.push(genres[i]); if (cats[i]) all.push(cats[i]); }
  return all.slice(0, 4);
}

export function resetTaste() {
  taste = { cats: {}, genres: {}, t: Date.now() };
  save(userKey('taste'), taste);
}

// ---------- Recomendaciones ----------
function hasGenre(movie, genre) {
  return (movie.genres || []).indexOf(genre) >= 0;
}

function topKey(counts, skip) {
  let best = null;
  Object.keys(counts).forEach(k => { if (skip.indexOf(k) < 0 && (!best || counts[k] > counts[best])) best = k; });
  return best;
}

// Filas "Para ti" según el tiempo visto: las 2 categorías y los 2 géneros favoritos.
export function tasteRows(channels, movies, seen) {
  const rows = [];
  topOf(taste.genres, 2).forEach(g => {
    const items = movies.filter(m => hasGenre(m, g) && !seen[m.key] && m.lang === 'es' && isPlayableShowcase(m)).slice(0, 30);
    if (items.length >= 4) rows.push({ id: 'taste:g:' + g, title: 'Para ti · ' + genreLabel(g), items });
  });
  topOf(taste.cats, 2).forEach(c => {
    const items = rankByHealth(sortChannels(channels.filter(ch => ch.cats.indexOf(c) >= 0 && !seen[ch.key] && ch.lang === 'es'))).slice(0, 30);
    if (items.length >= 4) rows.push({ id: 'taste:c:' + c, title: 'Para ti · ' + categoryLabel(c) + ' en vivo', items });
  });
  return rows;
}

// recents/favorites: canales y películas ya resueltos; progress: películas empezadas.
export function recommendations(channels, movies, recents, favorites, progress) {
  const seen = {};
  recents.concat(favorites, progress).forEach(i => { seen[i.key] = true; });
  // Con suficiente historial manda el perfil de gustos; si no, se deduce de recientes y Mi lista.
  const rows = tasteRows(channels, movies, seen);
  if (rows.length >= 2) return rows;

  const liveTaste = recents.concat(favorites).filter(i => i.type !== 'movie');
  if (liveTaste.length) {
    const counts = {};
    liveTaste.forEach(c => (c.cats || []).forEach(k => { counts[k] = (counts[k] || 0) + 1; }));
    const cat = topKey(counts, ['general', 'other']);
    if (cat) {
      const base = liveTaste.filter(c => (c.cats || []).indexOf(cat) >= 0)[0];
      const items = sortChannels(channels.filter(c => c.cats.indexOf(cat) >= 0 && !seen[c.key] && c.lang === (base.lang || 'es'))).slice(0, 30);
      if (items.length >= 3) rows.push({ id: 'smart:live', title: 'Porque viste ' + base.name + ': más ' + categoryLabel(cat).toLowerCase(), items: rankByHealth(items) });
    }
  }

  const movieTaste = progress.concat(favorites.filter(i => i.type === 'movie'));
  if (movieTaste.length) {
    const counts = {};
    movieTaste.forEach(m => (m.genres || []).forEach(g => { counts[g] = (counts[g] || 0) + 1; }));
    const genre = topKey(counts, []);
    if (genre) {
      const items = movies.filter(m => hasGenre(m, genre) && !seen[m.key] && isPlayableShowcase(m)).slice(0, 30);
      const base = movieTaste.filter(m => (m.genres || []).indexOf(genre) >= 0)[0];
      if (items.length >= 3) rows.push({ id: 'smart:movies', title: 'Porque te gustó ' + base.name + ': más ' + genreLabel(genre).toLowerCase(), items });
    }
  }
  return rows.slice(0, 3);
}

// ---------- Sorpréndeme ----------
const DAYPART_CATS = {
  manana: ['news', 'kids', 'music'],
  tarde: ['novelas', 'entertainment', 'kids', 'series'],
  noche: ['movies', 'series', 'crime'],
  madrugada: ['movies', 'music', 'series']
};

function pick(list) {
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}

// Devuelve un canal o una película. De noche tira más a películas; de día, a canales.
// Solo propone canales que funcionaron en esta TV o pasaron la revisión nocturna.
export function surprise(channels, movies, d) {
  const part = daypart(d);
  const movieOdds = part === 'noche' || part === 'madrugada' ? 0.6 : 0.3;
  const esMovies = movies.filter(m => m.lang === 'es' && isPlayableShowcase(m));
  if (esMovies.length && Math.random() < movieOdds) {
    const genres = topOf(taste.genres, 3);
    const pool = genres.length ? esMovies.filter(m => genres.some(g => hasGenre(m, g))) : esMovies;
    return pick(pool.length ? pool : esMovies);
  }
  const cats = topOf(taste.cats, 3).concat(DAYPART_CATS[part]);
  const es = channels.filter(c => c.lang === 'es' && !isDead(c.key));
  const good = es.filter(c => score(c.key) > 0);
  const themed = good.filter(c => c.cats.some(k => cats.indexOf(k) >= 0));
  return pick(themed.length ? themed : good.length ? good : es);
}

// ---------- Vitrina estilo Prime Video (Top 10 · Estrenos · Series) ----------
function isPlayableShowcase(item) {
  if (!item || !item.key || !item.name || !(item.poster || item.art)) return false;
  if (item.src === 'poseidon' && item.type !== 'series') {
    const map = item.servers && typeof item.servers === 'object' ? item.servers : {};
    const entries = Object.keys(map).reduce((acc, k) => acc.concat(Array.isArray(map[k]) ? map[k] : []), []);
    if (entries.length > 0) return entries.some(isResolvableServer);
    return !!item.slug;
  }
  return true;
}

function preferShowcaseScore(item) {
  let sc = 0;
  const q = String(item && item.quality || '').toUpperCase();
  if (q === 'HD') sc += 40;
  else if (q === 'CAM') sc -= 15;
  const langs = Array.isArray(item && item.languages) ? item.languages : [];
  if (langs.indexOf('latino') >= 0) sc += 30;
  else if (langs.indexOf('castellano') >= 0 || langs.indexOf('spanish') >= 0) sc += 20;
  else if (langs.indexOf('english') >= 0 || langs.indexOf('subtitulado') >= 0) sc += 10;
  sc += Number(item && item.rating) || 0;
  return sc;
}

// La vitrina lleva 10: con 10 distintas por grupo siempre queda una sin usar (aunque los otros grupos repitan).
function dedupeShowcasePool(list) {
  const seen = {};
  const out = [];
  for (let i = 0; i < list.length && out.length < 10; i++) {
    const it = list[i];
    if (!isPlayableShowcase(it) || seen[it.key]) continue;
    seen[it.key] = true;
    out.push(it);
  }
  return out;
}

// De mejor a peor. El puntaje se calcula una vez por película.
function byShowcaseScore(list) {
  return list.map((m, i) => ({ m, i, s: preferShowcaseScore(m) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.m);
}

export function buildShowcaseItems(movies, liveFeed, seriesAll) {
  const list = Array.isArray(movies) ? movies : [];
  const feed = liveFeed || {};
  const seriesPoolAll = Array.isArray(seriesAll) ? seriesAll : [];

  const featured = list
    .filter(m => m && m.type === 'movie' && typeof m.featuredRank === 'number' && m.featuredRank > 0)
    .sort((a, b) => a.featuredRank - b.featuredRank);
  const hdRanked = byShowcaseScore(list.filter(m => m && m.type === 'movie' && String(m.quality || '').toUpperCase() === 'HD'));
  const recentMovies = byShowcaseScore(list.filter(m => m && m.type === 'movie' && (m.year || 0) >= 2026));
  const poseidonSeries = list.filter(m => m && m.type === 'series');

  const topPool = dedupeShowcasePool(featured.concat(feed.trendingMovies || [], hdRanked, list.filter(m => m && m.type === 'movie')));
  const newMoviePool = dedupeShowcasePool((feed.premierMovies || []).concat(feed.latestMovies || [], recentMovies, list.filter(m => m && m.type === 'movie')));
  const newSeriesPool = dedupeShowcasePool((feed.trendingSeries || []).concat(feed.latestSeries || [], poseidonSeries, seriesPoolAll));

  const slots = [
    { pool: topPool, badge: 'TOP 10' },
    { pool: newMoviePool, badge: 'PELÍCULA NUEVA' },
    { pool: newSeriesPool, badge: 'SERIE NUEVA' },
    { pool: topPool, badge: 'TOP 10' },
    { pool: newMoviePool, badge: 'PELÍCULA NUEVA' },
    { pool: newSeriesPool, badge: 'SERIE NUEVA' },
    { pool: topPool, badge: 'TOP 10' },
    { pool: newMoviePool, badge: 'PELÍCULA NUEVA' },
    { pool: newSeriesPool, badge: 'SERIE NUEVA' },
    { pool: topPool, badge: 'TOP 10' }
  ];
  const fallbackOrder = [
    { pool: topPool, badge: 'TOP 10' },
    { pool: newMoviePool, badge: 'PELÍCULA NUEVA' },
    { pool: newSeriesPool, badge: 'SERIE NUEVA' }
  ];

  const items = [];
  const badges = {};
  const used = {};

  function takeNext(pool) {
    for (let i = 0; i < pool.length; i++) {
      if (!used[pool[i].key]) return pool[i];
    }
    return null;
  }

  for (let s = 0; s < slots.length && items.length < 10; s++) {
    let pick = takeNext(slots[s].pool);
    let badge = slots[s].badge;
    if (!pick) {
      for (let f = 0; f < fallbackOrder.length; f++) {
        pick = takeNext(fallbackOrder[f].pool);
        if (pick) { badge = fallbackOrder[f].badge; break; }
      }
    }
    if (!pick) break;
    used[pick.key] = true;
    items.push(pick);
    badges[pick.key] = badge;
  }

  return { items, badges };
}

// ---------- Tema ----------
// 'auto' usa el tema claro de 7:00 a 18:59 y el oscuro de noche.
export function resolveTheme(setting, d) {
  if (setting === 'light' || setting === 'dark') return setting;
  const h = d.getHours();
  return h >= 7 && h < 19 ? 'light' : 'dark';
}

// ---------- Comandos de voz naturales en español ----------
const VOICE_PLAY_RE = /^(?:dale\s+play|quiero\s+ver|vamos\s+a\s+ver|ponme|poner|pon|reproduce|reproducir|abre|abrir|ver|play)\b\s*/i;
const VOICE_SEARCH_RE = /^(?:b[uú]scame|buscar|busca|encu[eé]ntrame|encuentra|mu[eé]strame|muestra)\b\s*/i;
const VOICE_SUFFIX_RE = /\s+(?:en\s+(?:la\s+)?cartelera|en\s+telelibre|en\s+la\s+app|en\s+repelis(?:plus)?|en\s+poseidon(?:hd)?|por\s+favor)$/i;

export function parseVoiceCommand(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return { raw: '', query: '', autoplay: false, preferType: '' };
  let text = raw.replace(/[?!.,;:¡¿]+$/g, '').replace(/\s+/g, ' ').trim();
  while (VOICE_SUFFIX_RE.test(text)) {
    text = text.replace(VOICE_SUFFIX_RE, '').trim();
  }
  let autoplay = false;
  let hadVerb = false;
  if (VOICE_PLAY_RE.test(text)) {
    autoplay = true;
    hadVerb = true;
    text = text.replace(VOICE_PLAY_RE, '').trim();
  } else if (VOICE_SEARCH_RE.test(text)) {
    hadVerb = true;
    text = text.replace(VOICE_SEARCH_RE, '').trim();
  }
  if (hadVerb) {
    text = text.replace(/^a\s+/i, '').trim();
  }
  let preferType = '';
  if (/^(?:la\s+|una\s+|las\s+)?(?:serie|miniserie)\s+(?:de\s+)?/i.test(text)) {
    preferType = 'series';
    text = text.replace(/^(?:la\s+|una\s+|las\s+)?(?:serie|miniserie)\s+(?:de\s+)?/i, '').trim();
  } else if (/^(?:la\s+|una\s+)?(?:pel[ií]cula|peli)\s+(?:de\s+)?/i.test(text)) {
    preferType = 'movie';
    text = text.replace(/^(?:la\s+|una\s+)?(?:pel[ií]cula|peli)\s+(?:de\s+)?/i, '').trim();
  } else if (/^(?:el\s+|un\s+)?(?:canal|emisora)\s+(?:de\s+)?/i.test(text)) {
    preferType = 'live';
    text = text.replace(/^(?:el\s+|un\s+)?(?:canal|emisora)\s+(?:de\s+)?/i, '').trim();
  }
  while (VOICE_SUFFIX_RE.test(text)) {
    text = text.replace(VOICE_SUFFIX_RE, '').trim();
  }
  text = text.replace(/[?!.,;:¡¿]+$/g, '').trim();
  if (/^(?:nueve\s+once|nueve\s+uno\s+uno|nine\s+one\s+one)$/i.test(text)) text = '911';
  return { raw, query: text || raw, autoplay, preferType };
}
