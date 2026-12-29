// Resolutores de streams de video (Vidara, StreamWish, Doodstream, etc.).
// Diseñado con XHR para máxima compatibilidad con webOS 3 / Tizen 3 (Chromium 38-47).
import { recordTrace } from './diag.js';

const cache = {};
const HOST_COOLDOWN_MS = 3 * 60 * 1000;
const REPELIS_CACHE_TTL = 30 * 60 * 1000;
const CUEVANA_API = 'https://cuevanas3.pro/wp-api/v1';
const CUEVANA_CACHE_TTL = 2 * 60 * 60 * 1000;
const CUEVANA_META_TTL = 30 * 60 * 1000;
const REPELIS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const DEFAULT_REPELIS_GATEWAY = 'https://watchhh.top/bu/?key=';
const hostFailUntil = {};
const providerFailUntil = {};
const providerLatencyMs = {};
const repelisPageCache = {};
const repelisStreamCache = {};
const repelisSlugCache = {};
const cuevanaSearchCache = {};
const cuevanaEpisodesCache = {};
const cuevanaStreamCache = {};
const vimeosPostCallbacks = {};
let vimeosPostSeq = 0;
let activeRepelisGateway = DEFAULT_REPELIS_GATEWAY;

export function resetResolverHealth() {
  Object.keys(hostFailUntil).forEach(k => { delete hostFailUntil[k]; });
  Object.keys(providerFailUntil).forEach(k => { delete providerFailUntil[k]; });
  Object.keys(providerLatencyMs).forEach(k => { delete providerLatencyMs[k]; });
  Object.keys(repelisPageCache).forEach(k => { delete repelisPageCache[k]; });
  Object.keys(repelisStreamCache).forEach(k => { delete repelisStreamCache[k]; });
  Object.keys(repelisSlugCache).forEach(k => { delete repelisSlugCache[k]; });
  Object.keys(cuevanaSearchCache).forEach(k => { delete cuevanaSearchCache[k]; });
  Object.keys(cuevanaEpisodesCache).forEach(k => { delete cuevanaEpisodesCache[k]; });
  Object.keys(cuevanaStreamCache).forEach(k => { delete cuevanaStreamCache[k]; });
  activeRepelisGateway = DEFAULT_REPELIS_GATEWAY;
}

function recordProviderLatency(name, ms) {
  if (!name || !(ms >= 0) || !isFinite(ms)) return;
  const rounded = Math.round(ms);
  providerLatencyMs[name] = providerLatencyMs[name] > 0
    ? Math.round(providerLatencyMs[name] * 0.6 + rounded * 0.4)
    : rounded;
}

function hostOf(url) {
  if (!url || typeof url !== 'string') return '';
  const m = url.match(/^https?:\/\/([^/:?#]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function isNetworkTimeoutError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || err || '');
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  return /tiempo de espera|timeout|aborted|sin conexi[oó]n|fetch failed|network/i.test(msg);
}

export function isHostCooled(url) {
  const h = hostOf(url);
  if (!h) return false;
  const until = hostFailUntil[h] || 0;
  if (until && until <= Date.now()) {
    delete hostFailUntil[h];
    return false;
  }
  return until > Date.now();
}

function markHostFailed(url) {
  const h = hostOf(url);
  if (h) hostFailUntil[h] = Date.now() + HOST_COOLDOWN_MS;
}

function markHostOk(url) {
  const h = hostOf(url);
  if (h) delete hostFailUntil[h];
}

function providerOf(c) {
  if (!c) return '';
  const t = typeof c === 'object'
    ? ((c.type || '') + ' ' + (c.cyberlocker || '') + ' ' + (c.url || '')).toLowerCase()
    : (typeof c === 'string' ? c.toLowerCase() : '');
  if (isVidHideHost(t) || t.indexOf('vidhide:') === 0) return 'vidhide';
  if (t.indexOf('vidara') >= 0) return 'vidara';
  if (t.indexOf('streamwish') >= 0 || t.indexOf('cdnwish') >= 0 || t.indexOf('embedwish') >= 0 || t.indexOf('asnwish') >= 0 || t.indexOf('earnsharing') >= 0 || t.indexOf('hlswish') >= 0) return 'streamwish';
  if (t.indexOf('cuevanas3') >= 0 || t.indexOf('cuevana') >= 0 || t.indexOf('vimeos') >= 0) return 'cuevanas3';
  if (t.indexOf('repelisplus') >= 0 || t.indexOf('ibra.lat') >= 0 || t.indexOf('nupload') >= 0) return 'repelisplus';
  return '';
}

function isProviderCooled(c) {
  const p = (c === 'vidhide' || c === 'vidara' || c === 'streamwish' || c === 'cuevanas3' || c === 'repelisplus') ? c : providerOf(c);
  if (!p) return false;
  const until = providerFailUntil[p] || 0;
  if (until && until <= Date.now()) {
    delete providerFailUntil[p];
    return false;
  }
  return until > Date.now();
}

function markProviderFailed(name) {
  if (name) providerFailUntil[name] = Date.now() + HOST_COOLDOWN_MS;
}

function markProviderOk(name) {
  if (name) delete providerFailUntil[name];
}

function orderMirrorsByHealth(mirrors) {
  const healthy = [];
  const cooled = [];
  for (let i = 0; i < mirrors.length; i++) {
    if (isHostCooled(mirrors[i])) cooled.push(mirrors[i]);
    else healthy.push(mirrors[i]);
  }
  return healthy.concat(cooled);
}

/** Registra un corte severo en reproducción para que el siguiente failover evite ese host/proveedor. */
export function reportStreamStall(url) {
  if (!url || typeof url !== 'string') return;
  markHostFailed(url);
  const p = providerOf(url);
  if (p) markProviderFailed(p);
  else if (url.indexOf('vidhide') >= 0) markProviderFailed('vidhide');
}

export const VIDHIDE_HOSTS = [
  'vidhide', 'callistanise', 'filelions', 'dhtpre', 'peytonepre',
  'mivalyo', 'smoothpre', 'dingtezuni', 'niikaplayerr', 'movearnpre'
];

export function isVidHideHost(value) {
  if (!value || typeof value !== 'string') return false;
  const lower = value.toLowerCase();
  for (let i = 0; i < VIDHIDE_HOSTS.length; i++) {
    if (lower.indexOf(VIDHIDE_HOSTS[i]) >= 0) return true;
  }
  return false;
}

export function extractVidHideCode(input) {
  if (!input) return '';
  let raw = typeof input === 'object' ? (input.code || input.url || '') : String(input);
  raw = raw.trim();
  if (!raw) return '';
  if (raw.indexOf('vidhide:') === 0) raw = raw.slice(8).trim();
  if (raw.indexOf('http') === 0) {
    const m = raw.match(/\/(?:v|e|f|d|embed)\/([a-zA-Z0-9_-]+)/i);
    if (m) return m[1];
    return '';
  }
  const clean = raw.match(/^([a-zA-Z0-9_-]{4,32})$/);
  return clean ? clean[1] : raw;
}

function traceItemLabel(item) {
  if (!item || typeof item !== 'object') return '';
  const base = item.seriesName || item.name || item.repelisSlug || item.slug || '';
  if (item.season != null && (item.number != null || item.episode != null)) {
    return String(base || 'Serie').slice(0, 26) + ' T' + item.season + ':E' + (item.number || item.episode);
  }
  return String(base).slice(0, 36);
}

function normTitle(s) {
  return String(s || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n').replace(/[^a-z0-9]+/g, ' ').trim();
}

function requestPostJson(url, data, headers, timeoutMs) {
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutMs || 8000)
    }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  return new Promise((resolve, reject) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.timeout = timeoutMs || 8000;
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (headers) {
        for (const k in headers) {
          // Filtrar cabeceras prohibidas por la especificación W3C de XMLHttpRequest
          const lk = k.toLowerCase();
          if (lk !== 'referer' && lk !== 'user-agent' && lk !== 'host' && lk !== 'origin') {
            xhr.setRequestHeader(k, headers[k]);
          }
        }
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch (e) {
            reject(new Error('Respuesta no válida del servidor'));
          }
        } else {
          reject(new Error('HTTP ' + xhr.status));
        }
      };
      xhr.onerror = () => reject(new Error('Sin conexión con el servidor'));
      xhr.ontimeout = () => reject(new Error('Tiempo de espera agotado'));
      xhr.send(JSON.stringify(data));
    } catch (e) {
      reject(e);
    }
  });
}

function requestGetRedirect(url, headers, timeoutMs) {
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    return fetch(url, {
      method: 'GET',
      headers: headers || {},
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs || 8000)
    }).then(r => {
      if (r.url && r.url !== url) return r.url;
      if (r.ok) return r.url || url;
      throw new Error('HTTP ' + r.status);
    });
  }
  return new Promise((resolve, reject) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = timeoutMs || 8000;
      if (headers) {
        for (const k in headers) {
          const lk = k.toLowerCase();
          if (lk !== 'referer' && lk !== 'user-agent' && lk !== 'host' && lk !== 'origin') {
            xhr.setRequestHeader(k, headers[k]);
          }
        }
      }
      xhr.onload = () => {
        if (xhr.responseURL && xhr.responseURL !== url) {
          resolve(xhr.responseURL);
        } else if (xhr.status >= 200 && xhr.status < 400) {
          resolve(xhr.responseURL || url);
        } else {
          reject(new Error('HTTP ' + xhr.status));
        }
      };
      xhr.onerror = () => reject(new Error('Sin conexión con el servidor'));
      xhr.ontimeout = () => reject(new Error('Tiempo de espera agotado'));
      xhr.send();
    } catch (e) {
      reject(e);
    }
  });
}

function requestGetWithMeta(url, timeoutMs, headers) {
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    const reqOpts = { signal: AbortSignal.timeout(timeoutMs || 8000) };
    if (headers) reqOpts.headers = headers;
    return fetch(url, reqOpts).then(r => {
      const status = (r && typeof r.status === 'number') ? r.status : (r && r.ok ? 200 : 500);
      if ((!r || !r.ok) && !(status >= 200 && status < 400)) {
        throw new Error('HTTP ' + status);
      }
      const textP = (status === 204 || typeof r.text !== 'function') ? Promise.resolve('') : r.text();
      return textP.then(txt => ({
        text: txt || '',
        finalUrl: (r && r.url) || url,
        status: status,
        getHeader: function (name) {
          return (r && r.headers && typeof r.headers.get === 'function') ? r.headers.get(name) : null;
        }
      }));
    });
  }
  return new Promise((resolve, reject) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = timeoutMs || 8000;
      if (headers) {
        for (const k in headers) {
          const lk = k.toLowerCase();
          if (lk !== 'referer' && lk !== 'user-agent' && lk !== 'host' && lk !== 'origin') {
            xhr.setRequestHeader(k, headers[k]);
          }
        }
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 400) {
          resolve({
            text: xhr.responseText || '',
            finalUrl: xhr.responseURL || url,
            status: xhr.status,
            getHeader: function (name) {
              try { return xhr.getResponseHeader(name); } catch (e) { return null; }
            }
          });
        } else {
          reject(new Error('HTTP ' + xhr.status));
        }
      };
      xhr.onerror = () => reject(new Error('Sin conexión con el servidor'));
      xhr.ontimeout = () => reject(new Error('Tiempo de espera agotado'));
      xhr.send();
    } catch (e) {
      reject(e);
    }
  });
}

function requestGetText(url, timeoutMs, headers) {
  return requestGetWithMeta(url, timeoutMs, headers).then(res => res.text);
}

/** Desempaquetador Dean Edwards p,a,c,k,e,d */
export function unpackDeanEdwards(packed) {
  if (!packed || typeof packed !== 'string' || packed.length > 1024 * 1024) return null;
  const match = packed.match(/}\s*\(\s*['"]([\s\S]+?)['"]\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*['"]([\s\S]+?)['"]\.split\('\|'\)/);
  if (!match) return null;
  let p = match[1];
  const a = parseInt(match[2], 10);
  let c = parseInt(match[3], 10);
  const k = match[4].split('|');
  if (a < 2 || a > 62 || c < 0 || c > 4096 || c > k.length) return null;
  function e(val) {
    return (val < a ? '' : e(Math.floor(val / a))) + ((val = val % a) > 35 ? String.fromCharCode(val + 29) : val.toString(36));
  }
  while (c--) {
    if (k[c]) {
      p = p.replace(new RegExp('\\b' + e(c) + '\\b', 'g'), k[c]);
    }
  }
  return p;
}

/** Comprueba si el stream HLS y sus segmentos están disponibles y no truncados */
export function checkStreamHealth(url, timeoutMs) {
  if (!url || typeof url !== 'string') return Promise.resolve(false);
  if (url.indexOf('97bf1') < 0 && url.indexOf('vidara') < 0) return Promise.resolve(true);
  if (typeof fetch === 'undefined') return Promise.resolve(true);

  const mkFetchOpts = () => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
    ? { signal: AbortSignal.timeout(timeoutMs || 2500) }
    : undefined;
  const base = url.substring(0, url.lastIndexOf('/') + 1);
  return fetch(url, mkFetchOpts())
    .then(r => r.ok ? r.text() : '')
    .then(txt => {
      if (!txt || typeof txt !== 'string') return false;
      const subline = txt.split('\n').find(l => l.indexOf('.m3u8') >= 0);
      if (!subline) return true;
      return fetch(base + subline.trim(), mkFetchOpts())
        .then(sr => sr.ok ? sr.text() : '')
        .then(subtxt => {
          if (!subtxt) return false;
          const segline = subtxt.split('\n').find(l => l && l.charAt(0) !== '#');
          if (!segline) return true;
          return fetch(base + segline.trim(), mkFetchOpts())
            .then(segr => {
              const cr = segr.headers.get('content-range');
              const cl = parseInt(segr.headers.get('content-length') || '0', 10);
              if (cr && cl === 1024 && cr.indexOf('/') >= 0 && cr.indexOf('/1024') < 0) {
                return false;
              }
              return segr.status >= 200 && segr.status < 400;
            }).catch(() => false);
        }).catch(() => false);
    })
    .catch(() => false);
}

export function canUseRepelisPlus(opts) {
  if (opts && opts.forceRepelis === false) return false;
  if (opts && opts.forceRepelis) return true;
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') return true;
  try {
    return typeof window !== 'undefined' &&
      !!window.TeleLibreNative &&
      typeof window.TeleLibreNative.hasHeaderProxy === 'function' &&
      !!window.TeleLibreNative.hasHeaderProxy();
  } catch (e) {
    return false;
  }
}

export function canUseCuevanaS3(opts) {
  if (opts && opts.forceCuevana === false) return false;
  if (opts && opts.forceCuevana === true) return true;
  try {
    return typeof window !== 'undefined' &&
      !!window.TeleLibreNative &&
      typeof window.TeleLibreNative.hasCuevanaProxy === 'function' &&
      !!window.TeleLibreNative.hasCuevanaProxy();
  } catch (e) {
    return false;
  }
}

function registerVimeosStream(fileCode, host, credential) {
  if (!credential) return;
  try {
    if (typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.registerVimeosStream === 'function') {
      window.TeleLibreNative.registerVimeosStream(String(fileCode || ''), String(host || ''), String(credential));
    }
  } catch (e) {}
}

function parseInputAttr(tag, name) {
  const re = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>`]+))', 'i');
  const m = tag.match(re);
  if (!m) return '';
  const raw = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] || ''));
  return decodeHtmlEntities(raw);
}

/** Extrae y codifica los campos ocultos del formulario `#playback` de vimeos.net. */
export function extractVimeosForm(html) {
  if (!html || typeof html !== 'string') return null;
  const fm = html.match(/<form[^>]*id=["']playback["'][^>]*>([\s\S]*?)<\/form>/i) ||
    html.match(/<form[^>]*>([\s\S]*?pg_challenge[\s\S]*?)<\/form>/i);
  if (!fm) return null;
  const body = fm[1];
  const fields = {};
  const inputRe = /<input\b([^>]*?)>/gi;
  let m;
  while ((m = inputRe.exec(body)) !== null) {
    const attrs = m[1] || '';
    const name = parseInputAttr(attrs, 'name').trim();
    if (!name) continue;
    fields[name] = parseInputAttr(attrs, 'value');
  }
  if (!fields.file_code || !fields.pg_challenge) return null;
  const pairs = [];
  Object.keys(fields).forEach(k => {
    pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]));
  });
  return { fields, formBody: pairs.join('&') };
}

/** Extrae credencial X-XVS-Playback (64 hex) y URL master.m3u8 de la respuesta POST de vimeos.net. */
export function parseVimeosPlaybackResponse(html, fallbackCode) {
  if (!html || typeof html !== 'string') return null;
  const clean = html.replace(/\\\//g, '/');
  const credMatch = clean.match(/["']?credential["']?\s*[:=]\s*["']([0-9a-fA-F]{64})["']/i);
  const arrMatch = clean.match(/stream_urls["']?\s*[:=]\s*\[\s*["'](https?:\/\/[^"'\s]+\.m3u8[^"'\s]*)["']/i);
  const anyMatch = clean.match(/(https?:\/\/[a-z0-9.-]+\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i);
  const streamUrl = (arrMatch && arrMatch[1]) || (anyMatch && anyMatch[1]) || '';
  if (!streamUrl || streamUrl.indexOf('https://') !== 0) return null;
  const host = hostOf(streamUrl);
  if (!host || isPrivateOrBadHost(host)) return null;
  const frMatch = streamUrl.match(/[?&]fr=([A-Za-z0-9_-]{4,64})(?:&|$)/i);
  const pathPart = streamUrl.split('?')[0];
  const pathCodeMatch = pathPart.match(/\/([A-Za-z0-9_-]{6,64})(?:_[lnhxo,]|,\.urlset)/i);
  const fileCode = (frMatch && frMatch[1]) || (pathCodeMatch && pathCodeMatch[1]) || String(fallbackCode || '');
  return {
    credential: credMatch ? credMatch[1] : '',
    streamUrl,
    fileCode,
    host
  };
}

/** Normaliza etiquetas de idioma de CuevanaS3 ("Latino - Inglés", "Castellano", "Subtitulado", etc.). */
export function parseCuevanaEmbedLangs(rawLang) {
  const clean = String(rawLang || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n').trim();
  if (!clean) return [];
  const out = [];
  const add = l => { if (out.indexOf(l) < 0) out.push(l); };
  const hasLatino = clean.indexOf('latino') >= 0;
  if (hasLatino) add('latino');
  if (clean.indexOf('castellano') >= 0 || (clean.indexOf('espanol') >= 0 && !hasLatino)) add('castellano');
  if (clean.indexOf('ingles') >= 0 || clean.indexOf('english') >= 0 || clean.indexOf('sub') >= 0) add('english');
  return ['latino', 'castellano', 'english'].filter(l => out.indexOf(l) >= 0);
}

function stripYearSuffix(title) {
  return String(title || '').replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, '').trim();
}

function extractYearFromPost(post) {
  if (!post || typeof post !== 'object') return 0;
  const rd = String(post.release_date || '');
  const rm = rd.match(/^((?:19|20)\d{2})/);
  if (rm) return parseInt(rm[1], 10);
  const tm = String(post.title || '').match(/\(\s*((?:19|20)\d{2})\s*\)\s*$/);
  return tm ? parseInt(tm[1], 10) : 0;
}

function tmdbPosterBase(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const clean = raw.trim().split('?')[0].split('#')[0];
  const m = clean.match(/\/([A-Za-z0-9]{16,48}\.(?:jpg|jpeg|png|webp))$/i);
  return m ? m[1].toLowerCase() : '';
}

/** Selecciona el post de CuevanaS3 que mejor coincide con la ficha de TeleLibre (0 falsos positivos). */
export function pickBestCuevanaPost(posts, targetItem) {
  if (!Array.isArray(posts) || !posts.length || !targetItem) return null;
  const isEp = targetItem.type === 'episode' || targetItem.season != null;
  const wantType = isEp ? 'tvshows' : 'movies';
  const rawName = String(isEp ? (targetItem.seriesName || targetItem.name || '') : (targetItem.name || '')).split('·')[0].trim();
  const targetNorm = normTitle(stripYearSuffix(rawName));
  const origNorm = normTitle(stripYearSuffix(targetItem.originalName || targetItem.original_title || ''));
  const targetYear = Number(targetItem.year) || 0;
  const targetPosters = [];
  [targetItem.poster, targetItem.art].forEach(p => {
    const b = tmdbPosterBase(p);
    if (b && targetPosters.indexOf(b) < 0) targetPosters.push(b);
  });

  let best = null;
  let bestScore = 999;
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    if (!p || !p._id) continue;
    if (p.type && String(p.type).toLowerCase() !== wantType) continue;
    const pYear = extractYearFromPost(p);
    if (targetYear > 1900 && pYear > 1900 && Math.abs(targetYear - pYear) > 2) continue;

    const pPoster = tmdbPosterBase(p.poster);
    const pTitleNorm = normTitle(stripYearSuffix(p.title || ''));
    const pOrigNorm = normTitle(stripYearSuffix(p.original_title || ''));
    let score = 999;

    if (pPoster && targetPosters.indexOf(pPoster) >= 0) {
      score = 0;
    } else if ((targetNorm && (pTitleNorm === targetNorm || pOrigNorm === targetNorm)) ||
      (origNorm && (pTitleNorm === origNorm || pOrigNorm === origNorm))) {
      score = (targetYear > 1900 && pYear > 1900 && Math.abs(targetYear - pYear) <= 1) ? 1 : 3;
    } else if (targetNorm && pTitleNorm && pTitleNorm.indexOf(targetNorm) === 0 && Math.abs(pTitleNorm.length - targetNorm.length) <= 10) {
      score = 15 + Math.abs(pTitleNorm.length - targetNorm.length);
    } else if (targetNorm && pTitleNorm && targetNorm.indexOf(pTitleNorm) === 0 && Math.abs(targetNorm.length - pTitleNorm.length) <= 10) {
      score = 18 + Math.abs(targetNorm.length - pTitleNorm.length);
    }

    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore < 50 ? best : null;
}

function normalizeCuevanaQuality(rawQ) {
  const q = String(rawQ || '').trim();
  if (!q) return '';
  if (/\bcam\b|hdcam|\bts\b|telesync/i.test(q)) return 'CAM';
  if (/2160|4k/i.test(q)) return '4K';
  if (/1080/i.test(q)) return '1080p';
  if (/720/i.test(q)) return '720p';
  if (/\bhd\b/i.test(q)) return 'HD';
  return '';
}

function cuevanaQualityRank(rawQ) {
  const n = normalizeCuevanaQuality(rawQ);
  if (n === '4K') return 4;
  if (n === '1080p') return 3;
  if (n === '720p') return 2;
  if (n === 'HD') return 1;
  if (n === 'CAM') return -10;
  return 0;
}

function postVimeosEmbedForm(embedUrl, formBody, timeoutMs) {
  const effTimeout = timeoutMs || 10000;
  if (typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.postVimeosForm === 'function') {
    return new Promise((resolve, reject) => {
      if (typeof window.__telelibreVimeosPost !== 'function') {
        window.__telelibreVimeosPost = function (id, status, body) {
          const cb = vimeosPostCallbacks[id];
          if (!cb) return;
          delete vimeosPostCallbacks[id];
          cb(status, body);
        };
      }
      const reqId = 'vp_' + (++vimeosPostSeq) + '_' + Date.now();
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        delete vimeosPostCallbacks[reqId];
        reject(new Error('CuevanaS3: tiempo de espera agotado en vimeos'));
      }, effTimeout + 2000);
      vimeosPostCallbacks[reqId] = (status, body) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (status >= 200 && status < 300 && body) resolve(String(body));
        else reject(new Error('CuevanaS3: HTTP ' + status + ' en vimeos'));
      };
      let started = false;
      try {
        started = !!window.TeleLibreNative.postVimeosForm(reqId, embedUrl, formBody);
      } catch (e) {
        started = false;
      }
      if (!started && !done) {
        done = true;
        clearTimeout(timer);
        delete vimeosPostCallbacks[reqId];
        reject(new Error('CuevanaS3: no se pudo iniciar POST nativo'));
      }
    });
  }
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    const h = hostOf(embedUrl) || 'vimeos.net';
    const reqOpts = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': 'https://' + h,
        'Referer': embedUrl,
        'User-Agent': REPELIS_UA,
        'Accept': 'text/html,*/*'
      },
      body: formBody
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      reqOpts.signal = AbortSignal.timeout(effTimeout);
    }
    return fetch(embedUrl, reqOpts).then(r => {
      if (!r || !r.ok) throw new Error('CuevanaS3: HTTP ' + (r ? r.status : 0) + ' en vimeos');
      return r.text();
    });
  }
  return Promise.reject(new Error('CuevanaS3: requiere APK v1.19+ para resolver vimeos'));
}

function requestCuevanaJson(url, timeoutMs) {
  return requestGetText(url, timeoutMs || 7000, { 'User-Agent': REPELIS_UA, 'Accept': 'application/json' }).then(txt => {
    try {
      return JSON.parse(txt);
    } catch (e) {
      throw new Error('CuevanaS3: JSON inválido');
    }
  });
}

function clearCuevanaCacheFor(item) {
  if (!item || typeof item !== 'object') return;
  const postId = item._cuevanaPostId ? String(item._cuevanaPostId) : '';
  Object.keys(cuevanaStreamCache).forEach(k => {
    if (!postId || k.indexOf(postId + '|') === 0) delete cuevanaStreamCache[k];
  });
}

function findCuevanaPost(targetItem, isEp, timeoutMs) {
  const rawName = String(isEp ? (targetItem.seriesName || targetItem.name || '') : (targetItem.name || '')).split('·')[0].trim();
  const cleanTitle = stripYearSuffix(rawName);
  const year = Number(targetItem.year) || 0;
  const postType = isEp ? 'tvshows' : 'movies';
  const cacheKey = postType + '|' + normTitle(cleanTitle) + '|' + year;
  const now = Date.now();
  if (cuevanaSearchCache[cacheKey] && cuevanaSearchCache[cacheKey].expiresAt > now) {
    return Promise.resolve(cuevanaSearchCache[cacheKey].post);
  }

  const trySlugFallback = () => {
    const slugBase = normalizeRepelisSlug(targetItem);
    if (!slugBase) return Promise.resolve(null);
    const singleType = isEp ? 'tvshow' : 'movies';
    const candidates = [slugBase];
    if (year > 1900 && slugBase.indexOf(String(year)) < 0) candidates.unshift(slugBase + '-' + year);
    let chain = Promise.resolve(null);
    candidates.forEach(s => {
      chain = chain.then(found => {
        if (found) return found;
        const u = CUEVANA_API + '/single/' + singleType + '?slug=' + encodeURIComponent(s) + '&postType=' + singleType;
        return requestCuevanaJson(u, timeoutMs).then(j => {
          if (j && !j.error && j.data && j.data._id) {
            const matched = pickBestCuevanaPost([j.data], targetItem) || j.data;
            const pYear = extractYearFromPost(matched);
            if (year > 1900 && pYear > 1900 && Math.abs(year - pYear) > 2) return null;
            return matched;
          }
          return null;
        }).catch(() => null);
      });
    });
    return chain;
  };

  const searchP = cleanTitle.length >= 2
    ? requestCuevanaJson(CUEVANA_API + '/search?q=' + encodeURIComponent(cleanTitle) + '&postType=' + postType, timeoutMs)
        .then(j => {
          const posts = (j && j.data && Array.isArray(j.data.posts)) ? j.data.posts : [];
          return pickBestCuevanaPost(posts, targetItem);
        })
        .catch(() => null)
    : Promise.resolve(null);

  return searchP.then(found => found || trySlugFallback()).then(post => {
    if (post && post._id) {
      cuevanaSearchCache[cacheKey] = { post, expiresAt: Date.now() + CUEVANA_META_TTL };
    }
    return post;
  });
}

function fetchCuevanaEpisodeId(showId, season, epNum, timeoutMs) {
  const s = Number(season) || 1;
  const e = Number(epNum) || 1;
  const cacheKey = showId + '|S' + s;
  const now = Date.now();
  const findInList = list => {
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p || !p._id) continue;
      if (Number(p.episode_number || p.number || p.episode) === e) return p._id;
    }
    return null;
  };
  if (cuevanaEpisodesCache[cacheKey] && cuevanaEpisodesCache[cacheKey].expiresAt > now) {
    return Promise.resolve(findInList(cuevanaEpisodesCache[cacheKey].posts));
  }

  const collected = [];
  function loadPage(page) {
    const u = CUEVANA_API + '/single/episodes/list?_id=' + encodeURIComponent(showId) + '&season=' + s + '&page=' + page + '&postsPerPage=50';
    return requestCuevanaJson(u, timeoutMs).then(j => {
      const posts = (j && j.data && Array.isArray(j.data.posts)) ? j.data.posts : [];
      for (let i = 0; i < posts.length; i++) collected.push(posts[i]);
      const lastPage = Number((j && j.data && j.data.pagination && j.data.pagination.last_page) || 1);
      if (page < lastPage && page < 5 && !findInList(collected)) {
        return loadPage(page + 1);
      }
      if (collected.length) {
        cuevanaEpisodesCache[cacheKey] = { posts: collected, expiresAt: Date.now() + CUEVANA_META_TTL };
      }
      return findInList(collected);
    });
  }
  return loadPage(1);
}

/** Resuelve un stream HLS limpio (.m3u8) desde CuevanaS3 (player.php -> vimeos.net -> *.vimeos.zip). */
export function resolveCuevanaS3(targetItem, opts) {
  const o = opts || {};
  const isNodeEnv = typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined';
  const allowed = o.skipCuevana ? false : (o.forceCuevana !== undefined ? !!o.forceCuevana : (isNodeEnv || canUseCuevanaS3(o)));
  if (!allowed) {
    return Promise.reject(new Error('CuevanaS3: requiere APK v1.19+ con soporte nativo'));
  }
  const obj = typeof targetItem === 'object' && targetItem ? targetItem : { name: String(targetItem || '') };
  const traceLabel = traceItemLabel(obj);
  const started = Date.now();
  const isEp = !!(o.season != null || o.episode != null || o.number != null || obj.type === 'episode' || obj.season != null);
  const season = isEp ? (o.season != null ? Number(o.season) : (obj.season != null ? Number(obj.season) : 1)) : null;
  const episode = isEp ? (o.episode != null ? Number(o.episode) : (o.number != null ? Number(o.number) : Number(obj.number || obj.episode || 1))) : null;
  const prefLang = normalizePoseidonLang(o.lang || o.preferredLang || obj._preferredLang || 'latino') || 'latino';
  const exclLang = o.excludeLang ? normalizePoseidonLang(o.excludeLang) : '';
  const order = o.strictLangOnly ? [prefLang] : strictLangOrder(prefLang);
  const timeoutMs = o.timeoutMs || 8000;

  return findCuevanaPost(obj, isEp, timeoutMs).then(post => {
    if (!post || !post._id) throw new Error('CuevanaS3: título no encontrado');
    if (isEp) return fetchCuevanaEpisodeId(post._id, season, episode, timeoutMs);
    return post._id;
  }).then(postId => {
    if (!postId) throw new Error('CuevanaS3: episodio no encontrado');
    return requestCuevanaJson(CUEVANA_API + '/player?postId=' + encodeURIComponent(postId) + '&demo=0', timeoutMs).then(j => {
      const embeds = (j && j.data && Array.isArray(j.data.embeds)) ? j.data.embeds : [];
      const vimeosEmbeds = [];
      const allLangs = [];
      embeds.forEach(emb => {
        if (!emb || !emb.url || !/[?&]server=vimeos(?:&|$)/i.test(emb.url)) return;
        const langs = parseCuevanaEmbedLangs(emb.language || emb.lang || emb.legacyLanguageLabel || '');
        langs.forEach(l => { if (allLangs.indexOf(l) < 0) allLangs.push(l); });
        vimeosEmbeds.push({
          url: emb.url,
          langs,
          quality: normalizeCuevanaQuality(emb.quality || emb.qualityLabel || ''),
          qRank: cuevanaQualityRank(emb.quality || emb.qualityLabel || '')
        });
      });
      if (!vimeosEmbeds.length) throw new Error('CuevanaS3: sin enlaces vimeos');

      const candidates = [];
      order.forEach(lang => {
        if (exclLang && lang === exclLang) return;
        const matched = vimeosEmbeds.filter(e => e.langs.indexOf(lang) >= 0);
        matched.sort((a, b) => b.qRank - a.qRank);
        matched.forEach(e => candidates.push({ emb: e, lang }));
      });
      if (!o.strictLangOnly && !candidates.length) {
        const rest = vimeosEmbeds.slice().sort((a, b) => b.qRank - a.qRank);
        rest.forEach(e => {
          const picked = e.langs.filter(l => !exclLang || l !== exclLang)[0];
          if (picked) candidates.push({ emb: e, lang: picked });
        });
      }
      if (!candidates.length) throw new Error('CuevanaS3: idioma ' + prefLang + ' no disponible');

      const orderedLangs = ['latino', 'castellano', 'english'].filter(l => allLangs.indexOf(l) >= 0);
      const now = Date.now();
      let chain = Promise.reject(new Error('CuevanaS3: sin candidatos'));

      candidates.forEach(cand => {
        const cacheKey = postId + '|' + cand.lang;
        if (!o.bypassCache && cuevanaStreamCache[cacheKey] && cuevanaStreamCache[cacheKey].expiresAt > now) {
          const cached = cuevanaStreamCache[cacheKey];
          chain = chain.catch(() => {
            registerVimeosStream(cached.fileCode, cached.host, cached.credential);
            return { url: cached.url, lang: cached.lang, quality: cached.quality, fileCode: cached.fileCode, host: cached.host, credential: cached.credential, cached: true };
          });
          return;
        }
        chain = chain.catch(() =>
          requestGetText(cand.emb.url, timeoutMs, { 'User-Agent': REPELIS_UA, 'Referer': 'https://cuevanas3.pro/' })
            .then(playerHtml => {
              const ifr = playerHtml.match(/<iframe[^>]+src=["'](https?:\/\/[^"']*vimeos\.net\/embed-[^"']+)["']/i);
              if (!ifr || !ifr[1]) throw new Error('CuevanaS3: iframe vimeos ausente');
              const embedUrl = decodeHtmlEntities(ifr[1]);
              const fcMatch = embedUrl.match(/embed-([A-Za-z0-9_-]+)/i);
              const fallbackCode = fcMatch ? fcMatch[1] : '';
              return requestGetText(embedUrl, timeoutMs, { 'User-Agent': REPELIS_UA, 'Referer': 'https://cuevanas3.pro/' })
                .then(embedHtml => {
                  const form = extractVimeosForm(embedHtml);
                  if (!form) throw new Error('CuevanaS3: formulario playback ausente');
                  return postVimeosEmbedForm(embedUrl, form.formBody, timeoutMs);
                })
                .then(postHtml => {
                  const parsed = parseVimeosPlaybackResponse(postHtml, fallbackCode);
                  if (!parsed || !parsed.streamUrl) throw new Error('CuevanaS3: stream_url ausente');
                  registerVimeosStream(parsed.fileCode, parsed.host, parsed.credential);
                  cuevanaStreamCache[cacheKey] = {
                    url: parsed.streamUrl,
                    lang: cand.lang,
                    quality: cand.emb.quality,
                    fileCode: parsed.fileCode,
                    host: parsed.host,
                    credential: parsed.credential,
                    expiresAt: Date.now() + CUEVANA_CACHE_TTL
                  };
                  return {
                    url: parsed.streamUrl,
                    lang: cand.lang,
                    quality: cand.emb.quality,
                    fileCode: parsed.fileCode,
                    host: parsed.host,
                    credential: parsed.credential,
                    cached: false
                  };
                });
            })
        );
      });

      return chain.then(res => {
        markProviderOk('cuevanas3');
        obj._lastError = '';
        obj._actualLang = res.lang;
        obj._actualQuality = res.quality || '';
        obj._sourceProvider = 'cuevanas3';
        obj._winnerProvider = 'cuevanas3';
        obj._cuevanaPostId = postId;
        obj._cuevanaLanguages = orderedLangs;
        const sec = ((Date.now() - started) / 1000).toFixed(1) + 's';
        recordTrace((res.cached ? '✓ CuevanaS3 caché ' : '✓ CuevanaS3 OK ') + res.lang + (res.quality ? ' ' + res.quality : '') + ' (' + res.host + ', ' + sec + ')', traceLabel);
        return res.url;
      });
    });
  }).catch(err => {
    if (isNetworkTimeoutError(err)) markProviderFailed('cuevanas3');
    recordTrace('✗ CuevanaS3 falló: ' + (err && err.message ? err.message : 'sin enlace'), traceLabel);
    throw err;
  });
}

function registerRepelisCdnHost(url) {
  const h = hostOf(url);
  if (!h) return;
  try {
    if (typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.registerRepelisHost === 'function') {
      window.TeleLibreNative.registerRepelisHost(h);
    }
  } catch (e) {}
}

function registerRepelisGatewayHost(url) {
  const h = hostOf(url);
  if (!h) return;
  try {
    if (typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.registerRepelisGateway === 'function') {
      window.TeleLibreNative.registerRepelisGateway(h);
    }
  } catch (e) {}
}

function registerEarnSharingHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h) return;
  try {
    if (typeof window !== 'undefined' && window.TeleLibreNative && typeof window.TeleLibreNative.registerEarnSharingHost === 'function') {
      window.TeleLibreNative.registerEarnSharingHost(h);
    }
  } catch (e) {}
}

function isPrivateOrBadHost(host) {
  const clean = String(host || '').trim().toLowerCase();
  if (!clean || clean === 'localhost' || clean === '::1' || clean === '[::1]' || clean === '0.0.0.0') return true;
  if (clean.indexOf('127.') === 0 || clean.indexOf('10.') === 0 || clean.indexOf('192.168.') === 0 || clean.indexOf('169.254.') === 0) return true;
  if (/\.local$|\.internal$/.test(clean)) return true;
  return /^172\.(1[6-9]|2\d|3[0-1])\./.test(clean);
}

/** Extrae dinámicamente la URL puente de RepelisPlus (`var ahtyg = { urg: '...' }`) sin usar JSON.parse. */
export function extractRepelisGatewayUrl(html) {
  if (!html || typeof html !== 'string') return '';
  const blockMatch = html.match(/var\s+ahtyg\s*=\s*\{([\s\S]{0,800}?)\}/i);
  if (!blockMatch) return '';
  const urlMatch = blockMatch[1].match(/\b(?:urg|urp)\s*:\s*['"](https?:\/\/[a-z0-9.-]+\/[^'"]+)['"]/i);
  if (!urlMatch || !urlMatch[1]) return '';
  const candidate = urlMatch[1].trim();
  if (!/(?:key=|\/bu\/|\/go\/)/i.test(candidate)) return '';
  const h = hostOf(candidate);
  if (!h || isPrivateOrBadHost(h)) return '';
  return candidate;
}

function decodeBase64Text(b64) {
  if (!b64) return '';
  if (typeof atob === 'function') return atob(b64);
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf8');
  return '';
}

/** Extrae un objeto JSON balanceado `{...}` posterior a `marker` en HTML (ej. `var jaljz`). */
export function extractBalancedJsonObject(html, marker) {
  if (!html || typeof html !== 'string' || !marker) return null;
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf('{', idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let quote = '';
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html.charAt(i);
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

function decodeNuploadBaseArray(arrBody, offset) {
  if (!arrBody || !(offset > 0)) return '';
  const itemRe = /["']([A-Za-z0-9+/=]{6,})["']/g;
  let out = '';
  let m;
  let count = 0;
  while ((m = itemRe.exec(arrBody)) !== null) {
    count++;
    const raw = decodeBase64Text(m[1]);
    const digits = raw.replace(/\D/g, '');
    if (!digits) return '';
    const code = parseInt(digits, 10) - offset;
    if (code < 32 || code > 126) return '';
    out += String.fromCharCode(code);
  }
  if (!count || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(out)) return '';
  return out.charAt(out.length - 1) === '/' ? out : (out + '/');
}

/** Decodifica la página nupload.my/watch/<token> (tolerante a alias de variables y offset dinámico). */
export function decodeNuploadPage(html) {
  if (!html || typeof html !== 'string') return null;
  const loopMatch = html.match(/([A-Za-z_$][\w$]*)\.forEach\s*\(\s*function[\s\S]{0,300}?fromCharCode\s*\(\s*parseInt\s*\(\s*atob\s*\([^)]+\)\.replace\([^)]+\)\s*\)\s*-\s*(\d+)\s*\)/);
  if (!loopMatch) return null;
  const loopVar = loopMatch[1];
  const offset = parseInt(loopMatch[2], 10);
  const seszMatch = html.match(/(?:var|let|const)?\s*sesz\s*=\s*["']([^"']+)["']/);
  const sesz = seszMatch ? seszMatch[1] : '';
  if (!sesz || !(offset > 0)) return null;

  let base = '';
  const varRe = new RegExp('(?:var|let|const)?\\s*' + loopVar.replace(/\$/g, '\\$') + '\\s*=\\s*(\\[[\\s\\S]{10,4000}?\\])');
  const varMatch = html.match(varRe);
  if (varMatch) {
    base = decodeNuploadBaseArray(varMatch[1], offset);
  }
  if (!base) {
    const scope = html.slice(0, loopMatch.index + 50);
    const anyArrRe = /\[[\s\S]{10,4000}?\]/g;
    let am;
    while ((am = anyArrRe.exec(scope)) !== null) {
      const candidate = decodeNuploadBaseArray(am[0], offset);
      if (candidate) {
        base = candidate;
        break;
      }
    }
  }
  if (!base) return null;
  return { base, sesz, masterUrl: base + '?s=' + sesz };
}

function slugifyTitleForRepelis(title) {
  return String(title || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Normaliza un slug o ficha de Poseidon/TeleLibre al slug base de RepelisPlus. */
export function normalizeRepelisSlug(input) {
  if (!input) return '';
  if (typeof input === 'object') {
    if (input.repelisSlug) return normalizeRepelisSlug(input.repelisSlug);
    if (input._repelisSlug) return normalizeRepelisSlug(input._repelisSlug);
    if (input.slug) {
      const fromSlug = normalizeRepelisSlug(input.slug);
      if (fromSlug) return fromSlug;
    }
    return slugifyTitleForRepelis(input.seriesName || input.name || '');
  }
  let raw = String(input).trim();
  if (!raw) return '';
  if (raw.indexOf('repelisplus:') === 0) raw = raw.slice(12).trim();
  raw = raw.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+|\/+$/g, '');
  const verMatch = raw.match(/^ver\/([^/]+)/i);
  if (verMatch) return verMatch[1].toLowerCase();
  const posMatch = raw.match(/^(?:movies|pelicula|series?)\/\d+\/([^/]+)/i);
  if (posMatch) return posMatch[1].toLowerCase();
  return slugifyTitleForRepelis(raw);
}

function normalizeRepelisLang(raw) {
  const clean = String(raw || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n').trim();
  if (!clean) return '';
  if (clean.indexOf('latino') >= 0) return 'latino';
  if (clean.indexOf('espanol') >= 0 || clean.indexOf('castellano') >= 0 || clean === 'spanish') return 'castellano';
  if (clean.indexOf('sub') >= 0 || clean.indexOf('english') >= 0 || clean.indexOf('ingles') >= 0) return 'english';
  return normalizePoseidonLang(clean);
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;|&#0*38;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#8211;|&ndash;/gi, '-')
    .replace(/&#8217;|&#8216;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"');
}

function normalizeRepelisImgUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let u = raw.trim();
  if (u.indexOf('//') === 0) u = 'https:' + u;
  return /^https?:\/\/[^"'\s]+$/i.test(u) ? u : '';
}

function parseRepelisSearchCards(html) {
  const out = [];
  const seen = {};
  const re = /<a[^>]+href=["']https?:\/\/repelisplus\.my\/ver\/([^/"'?#]+)\/?["'][^>]*>([\s\S]{0,900}?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    let rawSlug = m[1];
    try { rawSlug = decodeURIComponent(rawSlug); } catch (e) {}
    const slug = String(rawSlug || '').trim();
    if (!slug || seen[slug]) continue;
    seen[slug] = true;
    const body = m[2] || '';
    const h4Match = body.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i);
    const titleRaw = h4Match ? h4Match[1] : body;
    const title = decodeHtmlEntities(titleRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const imgMatch = body.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
    const poster = normalizeRepelisImgUrl(imgMatch ? imgMatch[1] : '');
    out.push({ slug, text: title, title, poster });
  }
  return out;
}

function rankRepelisSearchCandidates(links, queryTitle) {
  if (!links.length) return [];
  const wantNorm = normTitle(queryTitle);
  const wantSlug = slugifyTitleForRepelis(queryTitle);
  const scored = [];
  for (let i = 0; i < links.length; i++) {
    const item = links[i];
    const tNorm = normTitle(item.text || item.title);
    const sClean = slugifyTitleForRepelis(item.slug);
    let score = 999;
    if (wantNorm && tNorm === wantNorm) {
      score = 0;
    } else if (wantSlug && (sClean === wantSlug || sClean.indexOf(wantSlug + '-c-') === 0)) {
      score = 1;
    } else if (wantNorm && tNorm && tNorm.indexOf(wantNorm) === 0 && Math.abs(tNorm.length - wantNorm.length) <= 12) {
      score = 10 + Math.abs(tNorm.length - wantNorm.length);
    } else if (wantSlug && sClean.indexOf(wantSlug + '-') === 0 && Math.abs(sClean.length - wantSlug.length) <= 14) {
      score = 20 + Math.abs(sClean.length - wantSlug.length);
    }
    if (score < 50) {
      scored.push({ slug: item.slug, score, idx: i });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
  return scored.slice(0, 3).map(x => x.slug);
}

function extractRepelisPageMeta(html, jaljz) {
  const ogImgMatch = html.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i);
  const ogImg = normalizeRepelisImgUrl(ogImgMatch ? ogImgMatch[1] : '');
  const descMatch = html.match(/<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property=["']og:description["']|name=["']description["'])/i);
  let overview = decodeHtmlEntities(descMatch ? descMatch[1] : '').trim();
  overview = overview
    .replace(/^RepelisPlus,\s*Ver\s+[\s\S]*?(?:Audio\s+Latino,\s*Castella[ñn]o\s+y\s+Subtitulado|Castella[ñn]o\s+y\s+Subtitulado|Online\s+Gratis)\s*/i, '')
    .trim();
  const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = (jaljz && jaljz.title) || decodeHtmlEntities((titleMatch ? titleMatch[1] : '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  return { ogImg, overview, title };
}

function getTextRetryOnTimeout(url, timeoutMs, headers, delayMs) {
  return requestGetText(url, timeoutMs, headers).catch(err => {
    if (!isNetworkTimeoutError(err)) throw err;
    return new Promise(resolve => setTimeout(resolve, delayMs || 400))
      .then(() => requestGetText(url, timeoutMs, headers));
  });
}

function fetchRepelisPage(slugOrItem, timeoutMs, wantType) {
  const now = Date.now();
  const effTimeout = timeoutMs || 7500;
  const expectedType = wantType ? Number(wantType) : 0;
  const baseSlug = normalizeRepelisSlug(slugOrItem);
  const rawTitle = typeof slugOrItem === 'object'
    ? (slugOrItem.seriesName || String(slugOrItem.name || '').split('·')[0].trim())
    : '';
  const titleKey = rawTitle ? (normTitle(rawTitle) + (expectedType ? ('#t' + expectedType) : '')) : '';
  const mappedSlug = (titleKey && repelisSlugCache[titleKey] && repelisSlugCache[titleKey].expiresAt > now)
    ? repelisSlugCache[titleKey].slug
    : '';
  const primarySlug = mappedSlug || baseSlug;

  const cacheLookupKey = primarySlug ? (expectedType ? (primarySlug + '#t' + expectedType) : primarySlug) : '';
  if (cacheLookupKey && repelisPageCache[cacheLookupKey] && repelisPageCache[cacheLookupKey].expiresAt > now) {
    return Promise.resolve(repelisPageCache[cacheLookupKey]);
  }

  const hdrs = { 'User-Agent': REPELIS_UA };
  const trySlug = slug => {
    if (!slug) return Promise.resolve(null);
    const exactKey = expectedType ? (slug + '#t' + expectedType) : slug;
    if (repelisPageCache[exactKey] && repelisPageCache[exactKey].expiresAt > Date.now()) {
      return Promise.resolve(repelisPageCache[exactKey]);
    }
    return getTextRetryOnTimeout('https://repelisplus.my/ver/' + encodeURIComponent(slug) + '/', effTimeout, hdrs, 400)
      .then(html => {
        const jaljz = extractBalancedJsonObject(html, 'var jaljz');
        if (!jaljz || typeof jaljz !== 'object' || (!jaljz.pos && !jaljz['0'] && !jaljz['1'])) return null;
        const detectedGateway = extractRepelisGatewayUrl(html);
        if (detectedGateway) {
          activeRepelisGateway = detectedGateway;
          registerRepelisGatewayHost(detectedGateway);
        }
        const gatewayUrl = detectedGateway || activeRepelisGateway || DEFAULT_REPELIS_GATEWAY;
        const pageType = Number(jaljz.type) || 0;
        const meta = extractRepelisPageMeta(html, jaljz);
        const entry = {
          slug,
          type: pageType,
          title: meta.title,
          ogImg: meta.ogImg,
          overview: meta.overview,
          gatewayUrl,
          jaljz,
          expiresAt: Date.now() + REPELIS_CACHE_TTL
        };
        if (pageType) repelisPageCache[slug + '#t' + pageType] = entry;
        if (!expectedType || pageType === expectedType) {
          repelisPageCache[slug] = entry;
        }
        if (expectedType && pageType !== expectedType) return null;
        if (baseSlug) {
          if (pageType) repelisPageCache[baseSlug + '#t' + pageType] = entry;
          if (!expectedType || pageType === expectedType) repelisPageCache[baseSlug] = entry;
        }
        if (titleKey) repelisSlugCache[titleKey] = { slug, expiresAt: entry.expiresAt };
        return entry;
      })
      .catch(() => null);
  };

  return trySlug(primarySlug).then(page => {
    if (page) return page;
    const query = rawTitle || baseSlug.replace(/-/g, ' ');
    if (!query) return null;
    return getTextRetryOnTimeout('https://repelisplus.my/?s=' + encodeURIComponent(query), effTimeout, hdrs, 400)
      .then(searchHtml => {
        const links = parseRepelisSearchCards(searchHtml);
        const candidates = rankRepelisSearchCandidates(links, query).filter(s => s !== primarySlug).slice(0, 2);
        if (!candidates.length) return null;
        let chain = Promise.resolve(null);
        candidates.forEach(cand => {
          chain = chain.then(found => found || trySlug(cand));
        });
        return chain;
      })
      .catch(() => null);
  });
}

function extractRepelisBuckets(jaljz, season, episode) {
  if (!jaljz || typeof jaljz !== 'object') return {};
  const pageType = Number(jaljz.type) || 0;
  const rootPos = (jaljz.pos && typeof jaljz.pos === 'object') ? jaljz.pos : jaljz;
  let rawMap = null;
  if (season != null) {
    if (pageType && pageType !== 2) return {};
    const sKey = String(season || 1);
    const eKey = String(episode || 1);
    rawMap = rootPos[sKey] && rootPos[sKey][eKey];
  } else {
    if (pageType && pageType !== 1) return {};
    rawMap = rootPos;
  }
  if (!rawMap || typeof rawMap !== 'object') return {};

  const buckets = {};
  Object.keys(rawMap).forEach(k => {
    const bucket = rawMap[k];
    if (!bucket || typeof bucket !== 'object' || !bucket.pos || typeof bucket.pos !== 'object') return;
    const lang = normalizeRepelisLang(bucket.id || k);
    if (!lang) return;
    const keys = [];
    Object.keys(bucket.pos).forEach(sk => {
      const srv = bucket.pos[sk];
      if (srv && (srv.name === 'nuuuppp' || srv.name === 'nupload') && srv.key) {
        keys.push(String(srv.key));
      }
    });
    if (keys.length) {
      if (!Array.isArray(buckets[lang])) buckets[lang] = [];
      buckets[lang] = buckets[lang].concat(keys);
    }
  });
  return buckets;
}

function resolveRepelisKeyOnce(key, timeoutMs, gatewayUrl) {
  const gwBase = gatewayUrl || activeRepelisGateway || DEFAULT_REPELIS_GATEWAY;
  registerRepelisGatewayHost(gwBase);
  const gwOriginMatch = gwBase.match(/^(https?:\/\/[^/]+)/i);
  const gwReferer = (gwOriginMatch ? gwOriginMatch[1] : 'https://watchhh.top') + '/';
  const wfUrl = gwBase + encodeURIComponent(key);
  return requestGetText(wfUrl, timeoutMs || 5500, {
    'User-Agent': REPELIS_UA,
    'Referer': 'https://repelisplus.my/'
  }).then(wfHtml => {
    if (wfHtml && (/router\.parklogic\.com/i.test(wfHtml) || /namesilo-expired/i.test(wfHtml))) {
      const deadGw = new Error('RepelisPlus: dominio puente expirado o aparcado');
      deadGw._repelisGatewayDead = true;
      throw deadGw;
    }
    const m = wfHtml && wfHtml.match(/src=["']([^"']*nupload\.my\/watch\/[^"']+)["']/i);
    if (!m) {
      if (wfHtml && /voe\.sx/i.test(wfHtml)) {
        const err = new Error('RepelisPlus: límite temporal de nupload (cayó a voe.sx)');
        err._repelisRateLimited = true;
        throw err;
      }
      throw new Error('RepelisPlus: iframe nupload no encontrado');
    }
    const iframeUrl = m[1];
    return requestGetText(iframeUrl, timeoutMs || 5500, {
      'User-Agent': REPELIS_UA,
      'Referer': gwReferer
    });
  }).then(nuHtml => {
    const dec = decodeNuploadPage(nuHtml);
    if (!dec || !dec.masterUrl) {
      if (nuHtml && /<iframe[^>]+src=["'][^"']*voe\.sx/i.test(nuHtml)) {
        const err = new Error('RepelisPlus: nupload sin enlace directo (redirige a voe.sx)');
        err._nuploadVoeFallback = true;
        throw err;
      }
      throw new Error('RepelisPlus: fallo al decodificar nupload');
    }
    registerRepelisCdnHost(dec.masterUrl);
    return requestGetText(dec.masterUrl, Math.min(timeoutMs || 4500, 4500), {
      'User-Agent': REPELIS_UA,
      'Referer': 'https://nupload.my/',
      'Origin': 'https://nupload.my'
    }).then(m3u8 => {
      if (!m3u8 || m3u8.indexOf('#EXTM3U') < 0) {
        throw new Error('RepelisPlus: master HLS inválido o bloqueado');
      }
      return dec.masterUrl;
    });
  });
}

function resolveRepelisKeyWithRetry(key, timeoutMs, gatewayUrl) {
  return resolveRepelisKeyOnce(key, timeoutMs, gatewayUrl).catch(err => {
    if (err && err._repelisGatewayDead) throw err;
    const isBlip = !!(err && (err._nuploadVoeFallback || err._repelisRateLimited));
    const delayMs = isBlip ? 1200 : 700;
    const retryTimeout = Math.max(timeoutMs || 6000, 7000);
    return new Promise(resolve => setTimeout(resolve, delayMs)).then(() => resolveRepelisKeyOnce(key, retryTimeout, gatewayUrl));
  });
}

function clearRepelisCacheFor(item) {
  const slug = normalizeRepelisSlug(item);
  const mappedSlugs = {};
  if (slug) mappedSlugs[slug] = true;
  if (item && typeof item === 'object') {
    if (item.repelisSlug) mappedSlugs[normalizeRepelisSlug(item.repelisSlug)] = true;
    if (item._repelisSlug) mappedSlugs[normalizeRepelisSlug(item._repelisSlug)] = true;
    const rawTitle = item.seriesName || String(item.name || '').split('·')[0].trim();
    if (rawTitle) {
      const tNorm = normTitle(rawTitle);
      [tNorm, tNorm + '#t1', tNorm + '#t2'].forEach(tk => {
        if (repelisSlugCache[tk] && repelisSlugCache[tk].slug) {
          mappedSlugs[repelisSlugCache[tk].slug] = true;
        }
      });
    }
  }
  const slugList = Object.keys(mappedSlugs).filter(Boolean);
  const season = item && item.season ? String(item.season) : '';
  const epNum = item && (item.number || item.episode) ? String(item.number || item.episode) : '';
  Object.keys(repelisStreamCache).forEach(k => {
    const matchesSlug = !slugList.length || slugList.some(s => k.indexOf(s + '|') === 0);
    if (matchesSlug) {
      if (!season || k.indexOf('|S' + season + 'E' + epNum + '|') >= 0) {
        delete repelisStreamCache[k];
      }
    }
  });
}

/** Resuelve un stream HLS maestro (.m3u8) desde RepelisPlus (watchfun -> nupload -> sb*.ibra.lat). */
export function resolveRepelisPlus(slugOrTarget, opts) {
  const o = opts || {};
  if (o.skipRepelis || !canUseRepelisPlus(o)) {
    return Promise.reject(new Error('RepelisPlus: requiere app Android TV con soporte de cabeceras'));
  }
  const traceLabel = traceItemLabel(typeof slugOrTarget === 'object' ? slugOrTarget : { slug: slugOrTarget });
  const rpStarted = Date.now();
  const obj = typeof slugOrTarget === 'object' && slugOrTarget ? slugOrTarget : null;
  const slug = normalizeRepelisSlug(slugOrTarget);
  if (!slug || slug === 'naruto') {
    return Promise.reject(new Error('RepelisPlus: sin enlaces nupload disponibles'));
  }
  const isEp = !!(o.season != null || o.episode != null || o.number != null || (obj && (obj.type === 'episode' || obj.season != null)));
  const season = isEp ? (o.season != null ? o.season : (obj && obj.season != null ? obj.season : 1)) : null;
  const episode = isEp ? (o.episode != null ? o.episode : (o.number != null ? o.number : (obj && (obj.number || obj.episode) ? (obj.number || obj.episode) : 1))) : null;
  const prefLang = normalizeRepelisLang(o.lang || o.preferredLang || (obj && (obj.lang || obj._preferredLang)) || 'latino') || 'latino';
  const exclLang = o.excludeLang ? normalizeRepelisLang(o.excludeLang) : '';
  const order = o.strictLangOnly ? [prefLang] : strictLangOrder(prefLang);
  const timeoutMs = o.timeoutMs || 6000;
  const wantType = isEp ? 2 : 1;

  return fetchRepelisPage(slugOrTarget, timeoutMs, wantType).then(page => {
    if (!page || !page.jaljz) {
      throw new Error('RepelisPlus: título no encontrado');
    }
    const buckets = extractRepelisBuckets(page.jaljz, season, episode);
    const availLangs = [];
    order.forEach(l => {
      if (exclLang && l === exclLang) return;
      if (Array.isArray(buckets[l]) && buckets[l].length && availLangs.indexOf(l) < 0) availLangs.push(l);
    });
    if (!o.strictLangOnly) {
      Object.keys(buckets).forEach(l => {
        if (exclLang && l === exclLang) return;
        if (Array.isArray(buckets[l]) && buckets[l].length && availLangs.indexOf(l) < 0) availLangs.push(l);
      });
    }
    if (!availLangs.length) {
      throw new Error('RepelisPlus: sin enlaces nupload disponibles');
    }

    const now = Date.now();
    const epTag = season != null ? ('S' + season + 'E' + episode) : 'movie';
    let attemptChain = Promise.reject(new Error('RepelisPlus: sin servidores'));

    availLangs.forEach(lang => {
      const cacheKey = page.slug + '|' + epTag + '|' + lang;
      if (!o.bypassCache && repelisStreamCache[cacheKey] && repelisStreamCache[cacheKey].expiresAt > now) {
        const cached = repelisStreamCache[cacheKey];
        attemptChain = attemptChain.catch(() => Promise.resolve({ url: cached.url, lang: cached.lang, cached: true }));
        return;
      }
      const keys = buckets[lang] || [];
      keys.forEach(srvKey => {
        attemptChain = attemptChain.catch(() =>
          resolveRepelisKeyWithRetry(srvKey, timeoutMs, page.gatewayUrl).then(masterUrl => {
            repelisStreamCache[cacheKey] = {
              url: masterUrl,
              lang,
              expiresAt: Date.now() + REPELIS_CACHE_TTL
            };
            return { url: masterUrl, lang, cached: false };
          })
        );
      });
    });

    return attemptChain.then(res => {
      markProviderOk('repelisplus');
      if (obj) {
        const repLangs = ['latino', 'castellano', 'english'].filter(l => Array.isArray(buckets[l]) && buckets[l].length);
        obj._lastError = '';
        obj._actualLang = res.lang;
        obj._actualQuality = '';
        obj._sourceProvider = 'repelisplus';
        obj._repelisSlug = page.slug;
        obj._repelisLanguages = repLangs;
        if (obj.repelisOnly && (!Array.isArray(obj.languages) || !obj.languages.length)) {
          obj.languages = repLangs;
        }
      }
      const rpSec = ((Date.now() - rpStarted) / 1000).toFixed(1) + 's';
      recordTrace((res.cached ? '✓ RepelisPlus caché ' : '✓ RepelisPlus OK ') + res.lang + ' (' + hostOf(res.url) + ', ' + rpSec + ')', traceLabel);
      return res.url;
    });
  }).catch(err => {
    if (isNetworkTimeoutError(err)) markProviderFailed('repelisplus');
    recordTrace('✗ RepelisPlus falló: ' + (err && err.message ? err.message : 'sin enlace'), traceLabel);
    throw err;
  });
}

function buildRepelisCard(slug, title, poster, art, overview) {
  const cleanTitle = String(title || slug.replace(/-/g, ' ')).trim();
  const cleanPoster = normalizeRepelisImgUrl(poster);
  const cleanArt = normalizeRepelisImgUrl(art) || cleanPoster;
  return {
    key: 'repelis:' + slug,
    type: 'movie',
    src: 'poseidon',
    repelisOnly: true,
    repelisSlug: slug,
    slug: '',
    name: cleanTitle,
    quality: '',
    languages: [],
    servers: {},
    subs: false,
    genres: [],
    regions: [],
    runtime: 5400,
    duration: 5400,
    poster: cleanPoster,
    img: cleanPoster,
    art: cleanArt,
    overview: overview || '',
    summary: overview || '',
    lang: 'es'
  };
}

/** Busca en RepelisPlus bajo demanda solo títulos que no estén ya en PoseidonHD. */
export function searchRepelisLive(query, existingItems, timeoutMs, opts) {
  if (!canUseRepelisPlus(opts) || !query || String(query).trim().length < 2) {
    return Promise.resolve([]);
  }
  const q = String(query).trim();
  const existingNorms = {};
  (Array.isArray(existingItems) ? existingItems : []).forEach(it => {
    const n = normTitle(it && (it.seriesName || it.name));
    if (n) existingNorms[n] = true;
  });

  return requestGetText('https://repelisplus.my/?s=' + encodeURIComponent(q), timeoutMs || 5000, {
    'User-Agent': REPELIS_UA
  }).then(html => {
    const cards = parseRepelisSearchCards(html || '');
    const out = [];
    const seenSlugs = {};
    cards.forEach(c => {
      const slugLower = String(c.slug || '').toLowerCase();
      if (!slugLower || slugLower === 'naruto' || seenSlugs[slugLower]) return;
      const tNorm = normTitle(c.title);
      if (tNorm && existingNorms[tNorm]) return;
      seenSlugs[slugLower] = true;
      out.push(buildRepelisCard(c.slug, c.title, c.poster, c.poster, ''));
    });
    if (out.length > 0) return out.slice(0, 10);

    const directSlug = slugifyTitleForRepelis(q);
    if (!directSlug || directSlug.length < 3 || directSlug === 'naruto') return [];
    const qNorm = normTitle(q);
    if (qNorm && existingNorms[qNorm]) return [];
    return fetchRepelisPage(directSlug, Math.min(timeoutMs || 4500, 4500), 0).then(page => {
      if (!page || !page.slug || page.slug.toLowerCase() === 'naruto') return [];
      const pNorm = normTitle(page.title);
      if (pNorm && existingNorms[pNorm]) return [];
      const card = buildRepelisCard(page.slug, page.title, page.ogImg, page.ogImg, page.overview);
      if (page.type === 2) card.type = 'series';
      return [card];
    }).catch(() => []);
  }).catch(() => []);
}

function normNoParensTitle(raw) {
  return normTitle(String(raw || '').replace(/\s*\([^)]*\)\s*/g, ' '));
}

function buildExistingTitleMaps(existingItems) {
  const playableNorms = {};
  const rescueByNorm = {};
  const addRescue = (norm, item) => {
    if (!norm) return;
    if (!Array.isArray(rescueByNorm[norm])) rescueByNorm[norm] = [];
    if (rescueByNorm[norm].indexOf(item) < 0) rescueByNorm[norm].push(item);
  };
  const hasOnlyBlockedPoseidon = it => {
    if (!it || typeof it !== 'object' || it.repelisOnly || it.repelisApproved) return false;
    const map = it.servers;
    if (!map || typeof map !== 'object') return false;
    let total = 0;
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length; i++) {
      const arr = map[keys[i]];
      if (!Array.isArray(arr) || !arr.length) continue;
      for (let j = 0; j < arr.length; j++) {
        total++;
        if (isResolvableServer(arr[j])) return false;
      }
    }
    return total > 0;
  };
  (Array.isArray(existingItems) ? existingItems : []).forEach(it => {
    const raw = it && (it.seriesName || it.name);
    const full = normTitle(raw);
    const noParens = normNoParensTitle(raw);
    if (hasOnlyBlockedPoseidon(it)) {
      if (full) addRescue(full, it);
      if (noParens && noParens.length >= 5) addRescue(noParens, it);
    } else {
      if (full) playableNorms[full] = true;
      if (noParens && noParens.length >= 5) playableNorms[noParens] = true;
    }
  });
  Object.keys(rescueByNorm).forEach(k => {
    if (playableNorms[k]) delete rescueByNorm[k];
  });
  return { playableNorms, rescueByNorm };
}

function extractRepelisSummary(jaljz) {
  if (!jaljz || typeof jaljz !== 'object') return { hasNupload: false, languages: [], seasonsCount: 0 };
  const pageType = Number(jaljz.type) || 0;
  const rootPos = (jaljz.pos && typeof jaljz.pos === 'object') ? jaljz.pos : jaljz;
  const langMap = {};
  let seasonsCount = 0;

  const scanBuckets = rawMap => {
    if (!rawMap || typeof rawMap !== 'object') return;
    Object.keys(rawMap).forEach(k => {
      const bucket = rawMap[k];
      if (!bucket || typeof bucket !== 'object' || !bucket.pos || typeof bucket.pos !== 'object') return;
      const lang = normalizeRepelisLang(bucket.id || k);
      if (!lang) return;
      const hasNu = Object.keys(bucket.pos).some(sk => {
        const srv = bucket.pos[sk];
        return !!(srv && (srv.name === 'nuuuppp' || srv.name === 'nupload') && srv.key);
      });
      if (hasNu) langMap[lang] = true;
    });
  };

  if (pageType === 2) {
    Object.keys(rootPos).forEach(sk => {
      const sObj = rootPos[sk];
      if (!sObj || typeof sObj !== 'object') return;
      seasonsCount++;
      Object.keys(sObj).forEach(ek => scanBuckets(sObj[ek]));
    });
  } else {
    scanBuckets(rootPos);
  }

  const languages = ['latino', 'castellano', 'english'].filter(l => !!langMap[l]);
  return { hasNupload: languages.length > 0, languages, seasonsCount };
}

function verifyRepelisCandidates(cards, timeoutMs) {
  if (!Array.isArray(cards) || !cards.length) return Promise.resolve([]);
  let idx = 0;
  let anyPageLoaded = false;
  const approved = [];
  const perMs = Math.min(timeoutMs || 5500, 6000);

  function worker() {
    if (idx >= cards.length) return Promise.resolve();
    const card = cards[idx++];
    return fetchRepelisPage(card.repelisSlug, perMs, 0).then(page => {
      if (page && page.jaljz) {
        anyPageLoaded = true;
        const summary = extractRepelisSummary(page.jaljz);
        if (summary.hasNupload) {
          card.repelisApproved = true;
          card.type = page.type === 2 ? 'series' : 'movie';
          card.languages = summary.languages;
          if (page.overview) {
            card.overview = page.overview;
            card.summary = page.overview;
          }
          if (page.ogImg && !card.art) card.art = page.ogImg;
          if (page.type === 2 && summary.seasonsCount > 0) card.seasons = summary.seasonsCount;
          approved.push(card);
        }
      }
      return worker();
    }, () => worker());
  }

  const workers = [];
  const n = Math.min(4, cards.length);
  for (let i = 0; i < n; i++) workers.push(worker());
  return Promise.all(workers).then(() => (anyPageLoaded ? approved : cards));
}

/** Obtiene estrenos exclusivos recientes de RepelisPlus (películas y series) que no existen en PoseidonHD. */
export function loadRepelisLiveFeed(existingItems, timeoutMs, opts) {
  if (!canUseRepelisPlus(opts)) {
    return Promise.resolve({ latestMovies: [], latestSeries: [] });
  }
  const maps = buildExistingTitleMaps(existingItems);
  const existingNorms = maps.playableNorms;
  const rescueByNorm = maps.rescueByNorm;
  const hdrs = { 'User-Agent': REPELIS_UA };
  const t = timeoutMs || 5500;
  const seenSlugs = {};

  function filterFeed(rawCards, isSeries, limit) {
    const out = [];
    const rescues = [];
    for (let i = 0; i < rawCards.length; i++) {
      const c = rawCards[i];
      const slugLower = String(c.slug || '').toLowerCase();
      if (!slugLower || slugLower === 'naruto' || seenSlugs[slugLower]) continue;
      if (!c.poster || c.poster.indexOf('404x.jpg') >= 0) continue;
      const fullNorm = normTitle(c.title);
      const noParens = normNoParensTitle(c.title);
      if ((fullNorm && existingNorms[fullNorm]) || (noParens && noParens.length >= 5 && existingNorms[noParens])) continue;
      const rescueTargets = (fullNorm && rescueByNorm[fullNorm]) || (noParens && noParens.length >= 5 && rescueByNorm[noParens]) || null;
      if (rescueTargets && rescueTargets.length) {
        seenSlugs[slugLower] = true;
        const rescueCard = buildRepelisCard(c.slug, c.title, c.poster, c.poster, '');
        if (isSeries) rescueCard.type = 'series';
        rescueCard._rescueTargets = rescueTargets.slice();
        rescues.push(rescueCard);
        continue;
      }
      if (out.length >= limit) continue;
      seenSlugs[slugLower] = true;
      if (fullNorm) existingNorms[fullNorm] = true;
      const card = buildRepelisCard(c.slug, c.title, c.poster, c.poster, '');
      if (isSeries) card.type = 'series';
      out.push(card);
    }
    return out.concat(rescues);
  }

  return Promise.all([
    requestGetText('https://repelisplus.my/', t, hdrs).catch(() => ''),
    requestGetText('https://repelisplus.my/peliculas/', t, hdrs).catch(() => ''),
    requestGetText('https://repelisplus.my/series/', t, hdrs).catch(() => '')
  ]).then(([homeHtml, moviesHtml, seriesHtml]) => {
    const movieCards = parseRepelisSearchCards(homeHtml || '').concat(parseRepelisSearchCards(moviesHtml || ''));
    const seriesCards = parseRepelisSearchCards(seriesHtml || '');
    const filteredMovies = filterFeed(movieCards, false, 12);
    const filteredSeries = filterFeed(seriesCards, true, 12);
    return verifyRepelisCandidates(filteredMovies.concat(filteredSeries), t).then(verified => {
      const latestMovies = [];
      const latestSeries = [];
      const seenKeys = {};
      verified.forEach(card => {
        if (!card || !card.key) return;
        if (Array.isArray(card._rescueTargets) && card._rescueTargets.length) {
          if (card.repelisApproved) {
            card._rescueTargets.forEach(target => {
              if (!target || typeof target !== 'object') return;
              target.repelisSlug = card.repelisSlug;
              target.repelisApproved = true;
              if (Array.isArray(card.languages) && card.languages.length) {
                target._repelisLanguages = card.languages.slice();
              }
            });
          }
          return;
        }
        if (seenKeys[card.key]) return;
        seenKeys[card.key] = true;
        if (card.type === 'series') latestSeries.push(card);
        else latestMovies.push(card);
      });
      return { latestMovies, latestSeries };
    });
  }).catch(() => ({ latestMovies: [], latestSeries: [] }));
}

/** Inspecciona una ficha exclusiva de RepelisPlus y la hidrata con sus idiomas/temporadas reales (sin inventar calidad). */
export function inspectRepelisTitle(item, timeoutMs, opts) {
  if (!item || !item.repelisSlug || !canUseRepelisPlus(opts)) return Promise.resolve(item);
  return fetchRepelisPage(item.repelisSlug, timeoutMs || 6000, 0).then(page => {
    item._liveCheckedAt = Date.now();
    if (!page || !page.jaljz) return item;
    if (page.title && (!item.name || item.name === item.repelisSlug)) item.name = page.title;
    if (page.ogImg) {
      if (!item.poster) item.poster = page.ogImg;
      if (!item.img) item.img = page.ogImg;
      item.art = page.ogImg;
    }
    if (page.overview) {
      item.overview = page.overview;
      item.summary = page.overview;
    }
    item.quality = '';

    const langOrder = ['latino', 'castellano', 'english'];
    const pageType = Number(page.jaljz.type) || 0;

    if (pageType === 2) {
      const rootPos = (page.jaljz.pos && typeof page.jaljz.pos === 'object') ? page.jaljz.pos : {};
      let epImgBase = page.jaljz.uroa ? String(page.jaljz.uroa) : '';
      if (epImgBase.indexOf('//') === 0) epImgBase = 'https:' + epImgBase;
      if (epImgBase && epImgBase.charAt(epImgBase.length - 1) !== '/') epImgBase += '/';
      const seasonKeys = Object.keys(rootPos).filter(k => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
      const seriesLangSeen = {};
      const seasons = [];

      seasonKeys.forEach(sk => {
        const sNum = Number(sk);
        const sObj = rootPos[sk];
        if (!sObj || typeof sObj !== 'object') return;
        const epKeys = Object.keys(sObj).filter(k => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
        const episodes = [];
        epKeys.forEach(ek => {
          const eNum = Number(ek);
          const epRaw = sObj[ek];
          if (!epRaw || typeof epRaw !== 'object') return;
          const buckets = extractRepelisBuckets(page.jaljz, sNum, eNum);
          const epServers = {};
          const epLangs = [];
          langOrder.forEach(l => {
            if (Array.isArray(buckets[l]) && buckets[l].length > 0) {
              epServers[l] = [{ type: 'repelisplus', repelisSlug: page.slug, season: sNum, number: eNum, lang: l }];
              epLangs.push(l);
              seriesLangSeen[l] = true;
            }
          });
          let epPoster = '';
          if (epRaw.image) {
            const rawImg = String(epRaw.image).trim();
            if (/^https?:\/\//i.test(rawImg)) epPoster = rawImg;
            else if (epImgBase) epPoster = epImgBase + rawImg.replace(/^\/+/, '');
          }
          if (!epPoster) epPoster = item.art || item.poster || '';
          episodes.push({
            type: 'episode',
            key: 'repelis:ep:' + page.slug + '-' + sNum + '-' + eNum,
            seriesKey: item.key,
            seriesName: item.name,
            season: sNum,
            number: eNum,
            title: epRaw.title || ('Episodio ' + eNum),
            name: item.name + ' · T' + sNum + ':E' + eNum,
            description: '',
            runtime: 2700,
            poster: epPoster,
            art: item.art || epPoster,
            quality: '',
            src: 'poseidon',
            repelisOnly: true,
            repelisSlug: page.slug,
            languages: epLangs,
            servers: epServers,
            subs: epLangs.indexOf('english') >= 0
          });
        });
        if (episodes.length) seasons.push({ number: sNum, episodes });
      });

      const seriesLangs = langOrder.filter(l => !!seriesLangSeen[l]);
      item.type = 'series';
      item.seasons = seasons;
      item.seasonsCount = seasons.length;
      item.languages = seriesLangs;
      item.subs = seriesLangs.indexOf('english') >= 0;
      item.servers = {};
      return item;
    }

    if (pageType === 1) {
      const buckets = extractRepelisBuckets(page.jaljz, null, null);
      const servers = {};
      const langs = [];
      langOrder.forEach(l => {
        if (Array.isArray(buckets[l]) && buckets[l].length > 0) {
          servers[l] = [{ type: 'repelisplus', repelisSlug: page.slug, lang: l }];
          langs.push(l);
        }
      });
      item.type = 'movie';
      item.servers = servers;
      item.languages = langs;
      item.subs = langs.indexOf('english') >= 0;
    }
    return item;
  }).catch(() => {
    item._liveCheckedAt = Date.now();
    return item;
  });
}

/** Resuelve stream de Vidara (HLS .m3u8 maestro) validando que el CDN esté sano */
export function resolveVidara(filecode, timeoutMs) {
  const now = Date.now();
  if (cache[filecode] && cache[filecode].expiresAt > now && !isHostCooled(cache[filecode].streamUrl)) {
    return Promise.resolve(cache[filecode].streamUrl);
  }
  return requestPostJson('https://vidara.to/api/stream', {
    filecode: filecode,
    device: 'web',
    codecs: []
  }, null, timeoutMs || 4500).then(res => {
    const stream = res && res.streaming_url;
    if (!stream) throw new Error('Vidara: No se encontró URL de stream');
    return probeHlsMaster(stream, 2400).then(ok => {
      if (!ok) throw new Error('Vidara: CDN sin respuesta');
      // Token dura ~8h -> cache de 4 horas solo si el CDN respondió #EXTM3U
      markProviderOk('vidara');
      cache[filecode] = { streamUrl: stream, expiresAt: Date.now() + 4 * 3600 * 1000 };
      return stream;
    });
  }).catch(err => {
    if (isNetworkTimeoutError(err)) markProviderFailed('vidara');
    throw err;
  });
}

const altStreamMap = {};

function extractPackedHlsCandidates(unpacked, mirrorOrigin) {
  const hls2Match = unpacked.match(/["']hls2["']\s*:\s*["']([^"']+)["']/);
  const hls4Match = unpacked.match(/["']hls4["']\s*:\s*["']([^"']+)["']/);
  const hasHls3 = /["']hls3["']\s*:\s*["'][^"']+["']/.test(unpacked);
  const fileMatch = unpacked.match(/file["']?\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/);
  const anyM3u8 = unpacked.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/);
  const hls2 = (hls2Match && hls2Match[1]) || (fileMatch && fileMatch[1]) || (anyM3u8 && anyM3u8[0]) || '';
  let hls4 = hls4Match && hls4Match[1] ? hls4Match[1] : '';
  if (hls4 && hls4.indexOf('http') !== 0 && mirrorOrigin) {
    hls4 = mirrorOrigin + (hls4.charAt(0) === '/' ? hls4 : '/' + hls4);
  }
  const primary = hls2 || hls4 || '';
  const fallback = (hls4 && hls4 !== primary) ? hls4 : '';
  return { primary, fallback, hasAltMarker: !!(fallback || hasHls3) };
}

function probeHlsMaster(url, timeoutMs) {
  if (!url) return Promise.resolve(false);
  return requestGetText(url, timeoutMs || 2200).then(txt => {
    const ok = typeof txt === 'string' && txt.indexOf('#EXTM3U') >= 0;
    if (ok) markHostOk(url);
    return ok;
  }).catch(err => {
    if (isNetworkTimeoutError(err)) markHostFailed(url);
    return false;
  });
}

function isProxyStreamUrl(url) {
  return typeof url === 'string' && /\/stream\/[^/]+\//i.test(url);
}

function resolveRelativeUrl(baseUrl, rel) {
  const cleanRel = String(rel || '').trim();
  if (!cleanRel) return '';
  if (/^https?:\/\//i.test(cleanRel)) return cleanRel;
  if (cleanRel.indexOf('//') === 0) return 'https:' + cleanRel;
  if (cleanRel.charAt(0) === '/') {
    const origin = String(baseUrl || '').match(/^(https?:\/\/[^/]+)/i);
    return origin ? (origin[1] + cleanRel) : cleanRel;
  }
  const base = String(baseUrl || '');
  const slash = base.lastIndexOf('/');
  return (slash >= 0 ? base.substring(0, slash + 1) : '') + cleanRel;
}

function requestRangeProbeOk(url, timeoutMs) {
  if (!url) return Promise.resolve(false);
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    return fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-63' },
      signal: AbortSignal.timeout(timeoutMs || 2200)
    }).then(r => !!(r && r.ok && (r.status === 200 || r.status === 206))).catch(() => false);
  }
  return new Promise(resolve => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = timeoutMs || 2200;
      try { xhr.setRequestHeader('Range', 'bytes=0-63'); } catch (e) {}
      xhr.onload = () => resolve(xhr.status === 200 || xhr.status === 206);
      xhr.onerror = () => resolve(false);
      xhr.ontimeout = () => resolve(false);
      xhr.send();
    } catch (e) {
      resolve(false);
    }
  });
}

function pickProxySampleIndices(len) {
  if (len <= 0) return [];
  const raw = [0, 1, 3, 6, Math.floor(len * 0.25), Math.floor(len * 0.6)];
  const seen = {};
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const idx = raw[i];
    if (idx >= 0 && idx < len && !seen[idx]) {
      seen[idx] = true;
      out.push(idx);
    }
  }
  return out;
}

function probeProxyStreamHealth(masterUrl, timeoutMs) {
  if (!masterUrl) return Promise.resolve(false);
  const tMs = timeoutMs || 2800;
  let swissGaps = 0;
  let swissTotal = 0;
  let headFailed = false;
  return requestGetText(masterUrl, tMs).then(txt => {
    if (!txt || typeof txt !== 'string' || txt.indexOf('#EXTM3U') < 0) return false;
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(l => l && l.charAt(0) !== '#');
    if (!lines.length) return false;
    const firstLine = lines[0];
    const isMaster = txt.indexOf('#EXT-X-STREAM-INF') >= 0 || /\.m3u8/i.test(firstLine) || /index-/i.test(firstLine);
    const nextPromise = isMaster
      ? (() => {
          const subUrl = resolveRelativeUrl(masterUrl, firstLine);
          return requestGetText(subUrl, tMs).then(subTxt => {
            if (!subTxt || typeof subTxt !== 'string' || subTxt.indexOf('#EXTM3U') < 0) {
              return { base: subUrl, segs: [] };
            }
            return {
              base: subUrl,
              segs: subTxt.split(/\r?\n/).map(l => l.trim()).filter(l => l && l.charAt(0) !== '#')
            };
          });
        })()
      : Promise.resolve({ base: masterUrl, segs: lines });
    return nextPromise.then(res => {
      if (!res.segs.length) return false;
      const sampleIdxs = pickProxySampleIndices(res.segs.length);
      return Promise.all(sampleIdxs.map(i => requestRangeProbeOk(resolveRelativeUrl(res.base, res.segs[i]), 2400)))
        .then(oks => {
          swissTotal = oks.length;
          let badCount = 0;
          for (let i = 0; i < oks.length; i++) if (!oks[i]) badCount++;
          swissGaps = badCount;
          if (!oks[0] || (oks.length >= 2 && !oks[1])) {
            headFailed = true;
            return false;
          }
          return badCount <= 1;
        });
    });
  }).catch(() => false).then(ok => {
    if (!ok) {
      const msg = (!headFailed && swissGaps >= 2)
        ? 'Proxy /stream/ roto e incompleto (' + swissGaps + '/' + swissTotal + ' huecos 404): descartado'
        : 'Proxy /stream/ roto (segmentos 404/caídos): descartado';
      recordTrace(msg, hostOf(masterUrl));
    }
    return ok;
  });
}

function selectBestPackedUrls(unpacked, mirrorOrigin) {
  const cands = extractPackedHlsCandidates(unpacked, mirrorOrigin);
  if (!cands.primary) return Promise.resolve([]);
  const hadProxyFallback = !!(cands.fallback && isProxyStreamUrl(cands.fallback));
  const emptyRes = () => {
    const out = [];
    if (hadProxyFallback) out._hadProxyFallback = true;
    return out;
  };
  const fbOkPromise = (!cands.fallback || isHostCooled(cands.fallback))
    ? Promise.resolve(false)
    : (hadProxyFallback ? probeProxyStreamHealth(cands.fallback, 3200) : probeHlsMaster(cands.fallback, 3200));

  if (isHostCooled(cands.primary)) {
    // El host principal sufrió stall/timeout reciente: usar hls4 solo si pasa validación; si no, descartar.
    return cands.fallback ? fbOkPromise.then(fbOk => (fbOk ? [cands.fallback] : emptyRes())) : Promise.resolve(emptyRes());
  }

  if (isProxyStreamUrl(cands.primary)) {
    return probeProxyStreamHealth(cands.primary, 3200).then(ok => {
      if (ok) return [cands.primary];
      return cands.fallback ? fbOkPromise.then(fbOk => (fbOk ? [cands.fallback] : emptyRes())) : emptyRes();
    });
  }

  return probeHlsMaster(cands.primary, 3800).then(ok => {
    if (ok) {
      if (!cands.fallback || isHostCooled(cands.fallback)) {
        delete altStreamMap[cands.primary];
        return [cands.primary];
      }
      let fbCapTimer = null;
      return Promise.race([
        fbOkPromise.then(res => { if (fbCapTimer) clearTimeout(fbCapTimer); return res; }),
        new Promise(resolve => { fbCapTimer = setTimeout(() => resolve(false), 300); })
      ]).then(fbOk => {
        if (fbOk) {
          altStreamMap[cands.primary] = cands.fallback;
          return [cands.primary, cands.fallback];
        }
        delete altStreamMap[cands.primary];
        return [cands.primary];
      });
    }
    // hls2 devolvió 502/timeout: esperar validación completa de hls4 o rechazar este locker.
    return cands.fallback ? fbOkPromise.then(fbOk => (fbOk ? [cands.fallback] : emptyRes())) : emptyRes();
  });
}

// AES-128-CBC puro (compatible ES5) para decodificar el reproductor EarnSharing de StreamWish.
const ES_SBOX = [];
const ES_INV_SBOX = [];
(function () {
  let i, p = 1, q = 1, xf;
  for (i = 0; i < 256; i++) { ES_SBOX.push(0); ES_INV_SBOX.push(0); }
  do {
    p = p ^ ((p << 1) & 255) ^ (p & 128 ? 27 : 0);
    q ^= (q << 1) & 255;
    q ^= (q << 2) & 255;
    q ^= (q << 4) & 255;
    q &= 255;
    if (q & 128) q ^= 9;
    xf = q ^ (((q << 1) | (q >> 7)) & 255) ^ (((q << 2) | (q >> 6)) & 255) ^ (((q << 3) | (q >> 5)) & 255) ^ (((q << 4) | (q >> 4)) & 255);
    ES_SBOX[p] = xf ^ 99;
  } while (p !== 1);
  ES_SBOX[0] = 99;
  for (i = 0; i < 256; i++) ES_INV_SBOX[ES_SBOX[i]] = i;
})();

function aesXtime(b) {
  return ((b << 1) ^ (b & 128 ? 27 : 0)) & 255;
}

function aesGmul(a, b) {
  let r = 0;
  let x = a & 255;
  let y = b & 255;
  while (y) {
    if (y & 1) r ^= x;
    x = aesXtime(x);
    y >>= 1;
  }
  return r;
}

function aesExpandKey(key) {
  const w = [];
  let i, rcon = 1, t0, t1, t2, t3, tmp;
  for (i = 0; i < 16; i++) w.push(key[i] & 255);
  for (i = 16; i < 176; i += 4) {
    t0 = w[i - 4]; t1 = w[i - 3]; t2 = w[i - 2]; t3 = w[i - 1];
    if (i % 16 === 0) {
      tmp = t0;
      t0 = ES_SBOX[t1] ^ rcon;
      t1 = ES_SBOX[t2];
      t2 = ES_SBOX[t3];
      t3 = ES_SBOX[tmp];
      rcon = aesXtime(rcon);
    }
    w.push(w[i - 16] ^ t0, w[i - 15] ^ t1, w[i - 14] ^ t2, w[i - 13] ^ t3);
  }
  return w;
}

function aesAddRoundKey(s, w, round) {
  const off = round * 16;
  for (let i = 0; i < 16; i++) s[i] ^= w[off + i];
}

function aesEncryptBlock(block, w) {
  const s = block.slice(0, 16);
  let r, i, t, a0, a1, a2, a3;
  aesAddRoundKey(s, w, 0);
  for (r = 1; r <= 10; r++) {
    for (i = 0; i < 16; i++) s[i] = ES_SBOX[s[i]];
    t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
    if (r < 10) {
      for (i = 0; i < 16; i += 4) {
        a0 = s[i]; a1 = s[i + 1]; a2 = s[i + 2]; a3 = s[i + 3];
        s[i] = aesXtime(a0) ^ (aesXtime(a1) ^ a1) ^ a2 ^ a3;
        s[i + 1] = a0 ^ aesXtime(a1) ^ (aesXtime(a2) ^ a2) ^ a3;
        s[i + 2] = a0 ^ a1 ^ aesXtime(a2) ^ (aesXtime(a3) ^ a3);
        s[i + 3] = (aesXtime(a0) ^ a0) ^ a1 ^ a2 ^ aesXtime(a3);
      }
    }
    aesAddRoundKey(s, w, r);
  }
  return s;
}

function aesDecryptBlock(block, w) {
  const s = block.slice(0, 16);
  let r, i, t, a0, a1, a2, a3;
  aesAddRoundKey(s, w, 10);
  for (r = 9; r >= 0; r--) {
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
    for (i = 0; i < 16; i++) s[i] = ES_INV_SBOX[s[i]];
    aesAddRoundKey(s, w, r);
    if (r > 0) {
      for (i = 0; i < 16; i += 4) {
        a0 = s[i]; a1 = s[i + 1]; a2 = s[i + 2]; a3 = s[i + 3];
        s[i] = aesGmul(a0, 14) ^ aesGmul(a1, 11) ^ aesGmul(a2, 13) ^ aesGmul(a3, 9);
        s[i + 1] = aesGmul(a0, 9) ^ aesGmul(a1, 14) ^ aesGmul(a2, 11) ^ aesGmul(a3, 13);
        s[i + 2] = aesGmul(a0, 13) ^ aesGmul(a1, 9) ^ aesGmul(a2, 14) ^ aesGmul(a3, 11);
        s[i + 3] = aesGmul(a0, 11) ^ aesGmul(a1, 13) ^ aesGmul(a2, 9) ^ aesGmul(a3, 14);
      }
    }
  }
  return s;
}

function esUtf8ToBytes(str) {
  let bin = String(str || '');
  try { bin = unescape(encodeURIComponent(bin)); } catch (e) {}
  const out = [];
  for (let i = 0; i < bin.length; i++) out.push(bin.charCodeAt(i) & 255);
  return out;
}

function esBytesToUtf8(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] & 255);
  try { return decodeURIComponent(escape(bin)); } catch (e) { return bin; }
}

function esHexToBytes(hex) {
  const clean = String(hex || '').replace(/\s+/g, '');
  if (!clean || clean.length % 2 !== 0) throw new Error('Hex inválido');
  const out = [];
  for (let i = 0; i < clean.length; i += 2) {
    out.push(parseInt(clean.substr(i, 2), 16) & 255);
  }
  return out;
}

function esBytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const h = (bytes[i] & 255).toString(16);
    hex += h.length < 2 ? ('0' + h) : h;
  }
  return hex;
}

function esPad32(str) {
  let s = String(str || '');
  if (s.length > 32) return s.slice(0, 32);
  while (s.length < 32) s += '0';
  return s;
}

function earnSharingKeyBytes() {
  const cps = [0x1D54A, 0x1D53C, 0x1D56E, 0x1D681, 0x1D53C, 0x1D683, 0x1D4DA, 0x1D4D4, 0x1D4E8, 0x1D7D9, 0x1D7DA, 0x1D7DB];
  let e = '';
  for (let i = 0; i < cps.length; i++) e += cps[i].toString(16);
  e += Math.floor(Date.now() / 86400000).toString(16);
  return esHexToBytes(esPad32(e));
}

function earnSharingIvBytes(host) {
  const cps = [0x1F510, 0x1F5DD, 0x1F511, 0x1F6AA, 0x1F6E1, 0x26A1];
  let r = '';
  for (let i = 0; i < cps.length; i++) r += cps[i].toString(16);
  if (host) r += esBytesToHex(esUtf8ToBytes(host));
  return esHexToBytes(esPad32(r));
}

/** Cifra el identificador de EarnSharing (AES-128-CBC hex) compatible ES5. */
export function encryptEarnSharing(plainText, host) {
  const key = aesExpandKey(earnSharingKeyBytes());
  const iv = earnSharingIvBytes(host);
  const src = esUtf8ToBytes(plainText);
  const padLen = 16 - (src.length % 16);
  const data = src.slice();
  for (let i = 0; i < padLen; i++) data.push(padLen);
  const out = [];
  let prev = iv;
  for (let off = 0; off < data.length; off += 16) {
    const xored = [];
    for (let j = 0; j < 16; j++) xored.push(data[off + j] ^ prev[j]);
    prev = aesEncryptBlock(xored, key);
    for (let j = 0; j < 16; j++) out.push(prev[j]);
  }
  return esBytesToHex(out);
}

/** Descifra la cabecera `x-tracking` de EarnSharing (AES-128-CBC hex) compatible ES5. */
export function decryptEarnSharing(hexCipher, host) {
  const cipher = esHexToBytes(hexCipher);
  if (!cipher.length || cipher.length % 16 !== 0) throw new Error('Longitud cifrada inválida');
  const key = aesExpandKey(earnSharingKeyBytes());
  let prev = earnSharingIvBytes(host);
  const out = [];
  for (let off = 0; off < cipher.length; off += 16) {
    const blk = cipher.slice(off, off + 16);
    const dec = aesDecryptBlock(blk, key);
    for (let j = 0; j < 16; j++) out.push(dec[j] ^ prev[j]);
    prev = blk;
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16) throw new Error('Relleno PKCS7 inválido');
  for (let i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) throw new Error('Relleno PKCS7 corrupto');
  }
  return esBytesToUtf8(out.slice(0, out.length - pad));
}

function detectEarnSharingRedirect(finalUrl, html) {
  const m = String(finalUrl || '').match(/^https?:\/\/([^/:?#]+)(\/[^?#]*)?/i);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const pathname = m[2] || '/';
  const sm = pathname.match(/^\/([A-Za-z0-9_-]{3,16})\/?$/);
  if (!sm) return null;
  const isEsHost = host.indexOf('earnsharing') >= 0 || host.indexOf('todayfiles') >= 0;
  const isEsSpa = !!(html && html.length < 15000 &&
    html.indexOf('/assets/index-') >= 0 &&
    (html.indexOf('site.webmanifest') >= 0 || html.indexOf('tfl-css') >= 0) &&
    html.indexOf('eval(function(p,a,c,k,e,d)') < 0);
  if (!isEsHost && !isEsSpa) return null;
  return { host: host, slug: sm[1] };
}

function resolveEarnSharing(host, slug, timeoutMs) {
  registerEarnSharingHost(host);
  let enc = '';
  try {
    enc = encryptEarnSharing(slug, host);
  } catch (e) {
    return Promise.reject(Object.assign(new Error('StreamWish/EarnSharing: error cifrando solicitud'), { _deadStream: true }));
  }
  const apiUrl = 'https://' + host + '/api/stream/tracking?c=' + enc;
  return requestGetWithMeta(apiUrl, timeoutMs || 5000, {
    'Accept': 'application/json, text/plain, */*',
    'Referer': 'https://' + host + '/' + slug
  }).then(res => {
    let tracking = res.getHeader('x-tracking') || '';
    if (!tracking && res.text) {
      try {
        const parsedBody = JSON.parse(res.text);
        if (parsedBody && parsedBody.tracking) tracking = parsedBody.tracking;
      } catch (e) {}
    }
    if (!tracking) {
      const err = new Error('StreamWish/EarnSharing: sin datos de stream');
      err._deadStream = true;
      throw err;
    }
    let st = null;
    try {
      const parsed = JSON.parse(decryptEarnSharing(tracking, host));
      st = (parsed && parsed.stream) ? parsed.stream : parsed;
    } catch (e) {
      const err = new Error('StreamWish/EarnSharing: fallo al descifrar stream');
      err._deadStream = true;
      throw err;
    }
    const rawList = [st && st.hls, st && st.hls_alt, st && st.direct];
    const cands = [];
    for (let i = 0; i < rawList.length; i++) {
      const u = rawList[i];
      if (typeof u === 'string' && u.indexOf('http') === 0 && cands.indexOf(u) < 0) cands.push(u);
    }
    if (!cands.length) {
      const err = new Error('StreamWish/EarnSharing: no se encontró enlace HLS');
      err._deadStream = true;
      throw err;
    }
    const primary = cands[0];
    const secondary = cands.length > 1 ? cands[1] : '';
    const secOkPromise = (!secondary || isHostCooled(secondary))
      ? Promise.resolve(false)
      : probeHlsMaster(secondary, 3200);
    if (isHostCooled(primary)) {
      return secondary ? secOkPromise.then(ok => (ok ? [secondary] : [])) : Promise.resolve([]);
    }
    return probeHlsMaster(primary, 3600).then(ok => {
      if (ok) {
        if (!secondary || isHostCooled(secondary)) {
          delete altStreamMap[primary];
          return [primary];
        }
        let capTimer = null;
        return Promise.race([
          secOkPromise.then(r => { if (capTimer) clearTimeout(capTimer); return r; }),
          new Promise(resolve => { capTimer = setTimeout(() => resolve(false), 350); })
        ]).then(secOk => {
          if (secOk) {
            altStreamMap[primary] = secondary;
            return [primary, secondary];
          }
          delete altStreamMap[primary];
          return [primary];
        });
      }
      return secondary ? secOkPromise.then(secOk => (secOk ? [secondary] : [])) : [];
    }).then(urls => {
      if (!urls.length) {
        const err = new Error('StreamWish/EarnSharing: CDN sin respuesta');
        err._deadStream = true;
        throw err;
      }
      return urls;
    });
  });
}

/** Resuelve stream de StreamWish (HLS .m3u8 desempaquetado o EarnSharing vía espejos activos, con failover hls4/hls_alt) */
export function resolveStreamWish(codeOrParam, timeoutMs) {
  let code = codeOrParam;
  if (!code) return Promise.reject(new Error('StreamWish: código vacío'));
  if (typeof code === 'object') {
    code = code.code || code.url || '';
  }
  code = String(code).trim();
  if (code.indexOf('streamwish:') === 0) code = code.slice(11).trim();
  if (code.indexOf('http') === 0) {
    const m = code.match(/\/(?:e|v|f|embed)\/([a-zA-Z0-9_-]+)/i);
    code = m ? m[1] : '';
  }
  if (!code) return Promise.reject(new Error('StreamWish: código no encontrado'));

  const now = Date.now();
  const cached = cache['sw_' + code];
  if (cached && cached.expiresAt > now && !isHostCooled(cached.streamUrl)) {
    if (cached.altUrl && !isHostCooled(cached.altUrl)) altStreamMap[cached.streamUrl] = cached.altUrl;
    else delete altStreamMap[cached.streamUrl];
    return Promise.resolve(cached.streamUrl);
  }

  const orderedMirrors = orderMirrorsByHealth([
    'https://cdnwish.com/e/' + encodeURIComponent(code),
    'https://embedwish.com/e/' + encodeURIComponent(code),
    'https://asnwish.com/e/' + encodeURIComponent(code)
  ]);
  let sawNetTimeout = false;

  function tryMirror(index) {
    if (index >= orderedMirrors.length) {
      return Promise.reject(new Error('StreamWish: no se pudo resolver el stream'));
    }
    const mirrorUrl = orderedMirrors[index];
    const perTimeout = isHostCooled(mirrorUrl)
      ? Math.min(timeoutMs || 1800, 1800)
      : (index === 0 ? Math.min(timeoutMs || 4000, 4000) : Math.min(timeoutMs || 2800, 2800));
    return requestGetWithMeta(mirrorUrl, perTimeout).then(res => {
      const html = res.text;
      const effUrl = res.finalUrl || mirrorUrl;
      const originMatch = effUrl.match(/^(https?:\/\/[^/]+)/i) || mirrorUrl.match(/^(https?:\/\/[^/]+)/i);
      const mirrorOrigin = originMatch ? originMatch[1] : '';
      if (html) markHostOk(mirrorUrl);
      if (!html || html.indexOf('File is no longer available') >= 0 || html.indexOf('File was deleted') >= 0) {
        const gone = new Error('StreamWish: archivo no disponible o expirado');
        gone._fileGone = true;
        throw gone;
      }
      const es = detectEarnSharingRedirect(effUrl, html);
      if (es) {
        return resolveEarnSharing(es.host, es.slug, Math.min(timeoutMs || 5500, 5500)).then(urls => {
          markProviderOk('streamwish');
          cache['sw_' + code] = { streamUrl: urls[0], altUrl: urls[1] || '', expiresAt: now + 2 * 3600 * 1000 };
          return urls[0];
        }).catch(err => {
          const dead = err instanceof Error ? err : new Error('StreamWish/EarnSharing: sin stream');
          dead._deadStream = true;
          dead._skipOtherMirrors = true;
          throw dead;
        });
      }
      const packedMatch = html.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]+?\.split\('\|'\)\)\)/);
      if (!packedMatch) {
        throw new Error('StreamWish: no se encontró script empaquetado');
      }
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (!unpacked) {
        throw new Error('StreamWish: fallo al desempaquetar');
      }
      return selectBestPackedUrls(unpacked, mirrorOrigin).then(urls => {
        if (!urls.length) {
          const dead = new Error('StreamWish: no se encontró stream HLS');
          dead._deadStream = true;
          dead._hadProxyFallback = !!(urls && urls._hadProxyFallback);
          throw dead;
        }
        markProviderOk('streamwish');
        // Token dura ~4h -> cache de 2 horas
        cache['sw_' + code] = { streamUrl: urls[0], altUrl: urls[1] || '', expiresAt: now + 2 * 3600 * 1000 };
        return urls[0];
      });
    }).catch(err => {
      if (isNetworkTimeoutError(err)) {
        sawNetTimeout = true;
        markHostFailed(mirrorUrl);
      }
      if (err && (err._fileGone || err._skipOtherMirrors || (err._deadStream && !err._hadProxyFallback))) throw err;
      if (index + 1 < orderedMirrors.length) return tryMirror(index + 1);
      if (sawNetTimeout) markProviderFailed('streamwish');
      throw err;
    });
  }

  return tryMirror(0);
}

/** Resuelve stream de VidHide (HLS .m3u8 maestro desempaquetado, con failover hls4) */
export function resolveVidHide(codeOrUrl, timeoutMs) {
  const code = extractVidHideCode(codeOrUrl);
  if (!code) return Promise.reject(new Error('VidHide: código no encontrado'));

  const now = Date.now();
  const cached = cache['vh_' + code];
  if (cached && cached.expiresAt > now && !isHostCooled(cached.streamUrl)) {
    if (cached.altUrl && !isHostCooled(cached.altUrl)) altStreamMap[cached.streamUrl] = cached.altUrl;
    else delete altStreamMap[cached.streamUrl];
    return Promise.resolve(cached.streamUrl);
  }

  const mirrors = [
    'https://vidhidepre.com/v/' + code,
    'https://callistanise.com/v/' + code
  ];
  if (typeof codeOrUrl === 'string' && codeOrUrl.indexOf('http') === 0 && codeOrUrl.indexOf('vidhidepro.com') < 0) {
    if (mirrors.indexOf(codeOrUrl) < 0) mirrors.push(codeOrUrl);
  }
  const orderedMirrors = orderMirrorsByHealth(mirrors);
  let sawNetTimeout = false;

  function tryMirror(index) {
    if (index >= orderedMirrors.length) {
      return Promise.reject(new Error('VidHide: no se pudo resolver el stream'));
    }
    const mirrorUrl = orderedMirrors[index];
    const originMatch = mirrorUrl.match(/^(https?:\/\/[^/]+)/);
    const mirrorOrigin = originMatch ? originMatch[1] : '';
    const perTimeout = isHostCooled(mirrorUrl)
      ? Math.min(timeoutMs || 1800, 1800)
      : (index === 0 ? Math.min(timeoutMs || 4000, 4000) : Math.min(timeoutMs || 2800, 2800));
    return requestGetText(mirrorUrl, perTimeout).then(html => {
      if (html) markHostOk(mirrorUrl);
      if (!html || html.indexOf('File is no longer available') >= 0 || html.indexOf('File was deleted') >= 0) {
        const gone = new Error('VidHide: archivo no disponible o expirado');
        gone._fileGone = true;
        throw gone;
      }
      const packedMatch = html.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]+?\.split\('\|'\)\)\)/);
      if (!packedMatch) {
        throw new Error('VidHide: no se encontró script empaquetado');
      }
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (!unpacked) {
        throw new Error('VidHide: fallo al desempaquetar');
      }
      return selectBestPackedUrls(unpacked, mirrorOrigin).then(urls => {
        if (!urls.length) {
          const dead = new Error('VidHide: no se encontró stream HLS');
          dead._deadStream = true;
          dead._hadProxyFallback = !!(urls && urls._hadProxyFallback);
          throw dead;
        }
        markProviderOk('vidhide');
        // Token dura ~36h -> cache de 2 horas
        cache['vh_' + code] = { streamUrl: urls[0], altUrl: urls[1] || '', expiresAt: now + 2 * 3600 * 1000 };
        return urls[0];
      });
    }).catch(err => {
      if (isNetworkTimeoutError(err)) {
        sawNetTimeout = true;
        markHostFailed(mirrorUrl);
      }
      if (err && (err._fileGone || (err._deadStream && !err._hadProxyFallback))) throw err;
      if (index + 1 < orderedMirrors.length) return tryMirror(index + 1);
      if (sawNetTimeout) markProviderFailed('vidhide');
      throw err;
    });
  }

  return tryMirror(0);
}

/** Resuelve stream de Doodstream (MP4 directo con 10 dígitos aleatorios y expiry) */
export function resolveDood(baseWithToken) {
  if (!baseWithToken || typeof baseWithToken !== 'string') return Promise.reject(new Error('Dood: URL vacía'));
  if (baseWithToken.indexOf('/e/') >= 0) {
    return Promise.reject(new Error('Dood: Embed protegido no reproducible'));
  }
  const rnd = Math.floor(1000000000 + Math.random() * 9000000000).toString();
  const expiry = Date.now();
  if (baseWithToken.indexOf('?') >= 0) {
    const parts = baseWithToken.split('?');
    const base = parts[0];
    const query = parts[1];
    return Promise.resolve(base + rnd + '?' + query + '&expiry=' + expiry);
  }
  return Promise.resolve(baseWithToken + rnd + '?expiry=' + expiry);
}

/** Cifrado ROT13 estándar */
export function rot13(str) {
  if (!str) return '';
  return str.replace(/[a-zA-Z]/g, c => {
    const code = c.charCodeAt(0);
    const base = code <= 90 ? 65 : 97;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
}

/** Decodifica el payload ofuscado de VOE (rot13 -> replace -> atob -> charCode - 3 -> reverse -> atob -> json) */
export function decodeVoePayload(encoded) {
  if (!encoded || typeof encoded !== 'string') return null;
  try {
    let s = rot13(encoded);
    s = s.replace(/@(?:\[email protected\])?~@%\?\*~!!#&/g, '_').replace(/_/g, '');
    let s2 = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    let s3 = '';
    for (let i = 0; i < s2.length; i++) {
      s3 += String.fromCharCode(s2.charCodeAt(i) - 3);
    }
    let s4 = s3.split('').reverse().join('');
    let s5 = typeof atob === 'function' ? atob(s4) : Buffer.from(s4, 'base64').toString('binary');
    return JSON.parse(s5);
  } catch (e) {
    return null;
  }
}

/** Resuelve un descriptor de stream individual */
export function resolveSingleDescriptor(target, timeoutMs) {
  if (!target) return Promise.reject(new Error('Destino vacío'));
  if (typeof target === 'object') {
    if (target.type === 'voe' || target.cyberlocker === 'voesx') {
      if (target.hls || target.source) return Promise.resolve(target.hls || target.source);
      if (target.payload) {
        const dec = decodeVoePayload(target.payload);
        if (dec && (dec.source || dec.mp4)) return Promise.resolve(dec.source || dec.mp4);
      }
      if (target.url && (target.url.indexOf('.m3u8') >= 0 || target.url.indexOf('.mp4') >= 0)) {
        return Promise.resolve(target.url);
      }
    }
    if (target.type === 'vidara' || target.cyberlocker === 'vidara') {
      return resolveVidara(target.code || target.filecode, timeoutMs);
    }
    if (isVidHideHost((target.type || '') + ' ' + (target.cyberlocker || '') + ' ' + (target.url || ''))) {
      return resolveVidHide(target.code || target.url, timeoutMs);
    }
    if (target.type === 'streamwish' || target.cyberlocker === 'streamwish') {
      return resolveStreamWish(target.code || target.url, timeoutMs);
    }
    if (target.type === 'dood' || target.cyberlocker === 'doodstream') {
      return resolveDood(target.url || target.code);
    }
    if (target.type === 'repelisplus' || target.cyberlocker === 'repelisplus' || target.cyberlocker === 'nuuuppp') {
      const targetLang = target.lang || target.preferredLang || '';
      return resolveRepelisPlus(target, {
        season: target.season,
        episode: target.episode || target.number,
        lang: targetLang,
        strictLangOnly: !!targetLang,
        timeoutMs: timeoutMs,
        forceRepelis: target.forceRepelis
      });
    }
    if (target.url) return resolveSingleDescriptor(target.url, timeoutMs);
  }
  if (typeof target === 'string') {
    if (target.indexOf('repelisplus:') === 0) {
      return resolveRepelisPlus(target.slice(12), { timeoutMs: timeoutMs });
    }
    if (target.indexOf('voe:') === 0) {
      const rest = target.slice(4);
      if (rest.indexOf('http') === 0) return Promise.resolve(rest);
      const dec = decodeVoePayload(rest);
      if (dec && (dec.source || dec.mp4)) return Promise.resolve(dec.source || dec.mp4);
      return Promise.reject(new Error('Payload VOE no válido'));
    }
    if (target.indexOf('vidara:') === 0) return resolveVidara(target.slice(7), timeoutMs);
    if (target.indexOf('vidhide:') === 0) return resolveVidHide(target.slice(8), timeoutMs);
    if (target.indexOf('streamwish:') === 0) return resolveStreamWish(target.slice(11), timeoutMs);
    if (target.indexOf('dood:') === 0) return resolveDood(target.slice(5));
    if (target.indexOf('http://') === 0 || target.indexOf('https://') === 0) {
      if (target.indexOf('voe.sx') >= 0) {
        return Promise.reject(new Error('Servidor embed no reproducible directamente'));
      }
      if (isVidHideHost(target)) {
        return resolveVidHide(target, timeoutMs);
      }
      return Promise.resolve(target);
    }
  }
  return Promise.reject(new Error('Servidor no soportado: ' + JSON.stringify(target)));
}

export function normalizePoseidonLang(lk) {
  const clean = String(lk || '').toLowerCase();
  if (clean === 'spanish') return 'castellano';
  if (clean === 'subtitulado') return 'english';
  return clean;
}

export function isCamQualityTag(q) {
  const clean = String(q || '').trim().toUpperCase();
  return !!clean && /(?:CAM|HDTS|(?:^|\b)TS(?:\b|$)|TELESYNC|CAMRIP)/.test(clean);
}

export function isHdQualityTag(q) {
  const clean = String(q || '').trim().toUpperCase();
  return !!clean && !isCamQualityTag(clean) && /(?:HD|FHD|1080|720|4K|WEB|BLURAY)/.test(clean);
}

function inspectBucketQuality(list) {
  const arr = Array.isArray(list) ? list : [];
  const resolvable = arr.filter(isResolvableServer);
  const usingResolvable = resolvable.length > 0;
  const target = usingResolvable ? resolvable : arr;
  let hasServerQualities = false;
  let hasHd = false;
  let hasResolvableHd = false;
  let hasNonCam = false;
  let hasCam = false;

  for (let i = 0; i < target.length; i++) {
    const s = target[i];
    const q = s && typeof s === 'object' ? String(s.quality || '').trim().toUpperCase() : '';
    if (!q) continue;
    hasServerQualities = true;
    if (isHdQualityTag(q)) {
      hasHd = true;
      if (isResolvableServer(s)) hasResolvableHd = true;
      hasNonCam = true;
    } else if (isCamQualityTag(q)) {
      hasCam = true;
    } else {
      hasNonCam = true;
    }
  }
  return { hasServerQualities, hasHd, hasResolvableHd, hasNonCam, hasCam, resolvableCount: resolvable.length };
}

function combineLangBucket(servers, normLang) {
  if (!servers || typeof servers !== 'object') return [];
  const keys = normLang === 'castellano' ? ['castellano', 'spanish']
    : (normLang === 'english' ? ['english', 'subtitulado'] : [normLang]);
  let out = [];
  for (let i = 0; i < keys.length; i++) {
    const arr = servers[keys[i]];
    if (Array.isArray(arr) && arr.length) out = out.concat(arr);
  }
  return out;
}

/** Calcula la calidad real (HD vs CAM) para un idioma específico */
export function deriveQualityForLang(servers, lang, fallback) {
  const norm = normalizePoseidonLang(lang || 'latino') || 'latino';
  const bucket = combineLangBucket(servers, norm);
  if (!bucket.length) return fallback ? String(fallback).toUpperCase() : '';
  const stats = inspectBucketQuality(bucket);
  if (stats.hasResolvableHd) return 'HD';
  if (stats.hasServerQualities && stats.hasCam && !stats.hasNonCam) return 'CAM';
  if (!stats.hasResolvableHd && stats.hasCam) return 'CAM';
  if (stats.hasHd) return 'HD';
  return fallback ? String(fallback).toUpperCase() : '';
}

/** Indica si un título aún tiene copia en cámara (global o en alguno de sus idiomas resolubles sin HD) */
export function hasPendingCamUpgrade(item) {
  if (!item || typeof item !== 'object') return false;
  if (isCamQualityTag(item.quality)) return true;
  const servers = item.servers && typeof item.servers === 'object' ? item.servers : null;
  if (!servers) return false;
  const seenLang = {};
  const langs = Object.keys(servers).map(normalizePoseidonLang).filter(l => {
    if (!l || seenLang[l]) return false;
    seenLang[l] = true;
    return true;
  });
  for (let i = 0; i < langs.length; i++) {
    const bucket = combineLangBucket(servers, langs[i]);
    const st = inspectBucketQuality(bucket);
    if (st.resolvableCount > 0 && st.hasCam && !st.hasResolvableHd) return true;
  }
  return false;
}

/** Calcula la calidad real (HD vs CAM) a partir de los servidores disponibles, priorizando Latino y servidores resolubles */
export function deriveQualityFromServers(servers, fallback) {
  if (servers && typeof servers === 'object') {
    const latStats = inspectBucketQuality(combineLangBucket(servers, 'latino'));
    if (latStats.resolvableCount > 0 && latStats.hasServerQualities) {
      if (latStats.hasResolvableHd) return 'HD';
      if (latStats.hasCam && !latStats.hasNonCam) return 'CAM';
    }
    const castStats = inspectBucketQuality(combineLangBucket(servers, 'castellano'));
    if (latStats.resolvableCount === 0 && castStats.resolvableCount > 0 && castStats.hasServerQualities) {
      if (castStats.hasResolvableHd) return 'HD';
      if (castStats.hasCam && !castStats.hasNonCam) return 'CAM';
    }
    let all = [];
    Object.keys(servers).forEach(k => {
      if (Array.isArray(servers[k]) && servers[k].length) all = all.concat(servers[k]);
    });
    const allStats = inspectBucketQuality(all);
    if (allStats.hasResolvableHd) return 'HD';
    if (allStats.hasServerQualities && allStats.hasCam && !allStats.hasNonCam) return 'CAM';
    if (allStats.hasHd && allStats.resolvableCount === 0) return 'HD';
  }
  return fallback ? String(fallback).toUpperCase() : '';
}

function normalizePoseidonSlug(slug) {
  const path = String(slug || '').replace(/^\/+/, '').replace(/^movies\//, 'pelicula/').replace(/^series\//, 'serie/')
    .replace(/\/seasons\//g, '/temporada/').replace(/\/episodes\//g, '/episodio/');
  const isEpisode = /^serie\/[^/]+\/[^/]+\/temporada\/[^/]+\/episodio\/[^/]+$/.test(path);
  const cleanPath = isEpisode || path.indexOf('pelicula/') === 0 ? path : 'pelicula/' + path;
  if (!cleanPath || /\.\.|[?#]/.test(cleanPath) || cleanPath.length > 300) return null;
  return { cleanPath, isEpisode };
}

function syncItemMetaFromServers(target, sMap) {
  if (!target || typeof target !== 'object' || target === sMap || !sMap || typeof sMap !== 'object') return;
  const order = ['latino', 'castellano', 'english'];
  const langs = [];
  order.forEach(k => {
    const matchKeys = k === 'castellano' ? ['castellano', 'spanish']
      : (k === 'english' ? ['english', 'subtitulado'] : [k]);
    for (let i = 0; i < matchKeys.length; i++) {
      const list = sMap[matchKeys[i]];
      if (Array.isArray(list) && list.length > 0 && langs.indexOf(k) < 0) langs.push(k);
    }
  });
  Object.keys(sMap).forEach(k => {
    const norm = normalizePoseidonLang(k);
    const list = sMap[k];
    if (Array.isArray(list) && list.length > 0 && langs.indexOf(norm) < 0) langs.push(norm);
  });
  if (langs.length) target.languages = langs;
  const derived = deriveQualityFromServers(sMap, target.quality);
  if (derived) target.quality = derived;
}

function isDirectCyberlockerName(name) {
  const clean = String(name || '').toLowerCase();
  return clean === 'vidara' || clean === 'streamwish' || isVidHideHost(clean);
}

/** Sonda completa en una sola petición: idiomas, calidad y enlaces directos vs protegidos sin tocar player.php */
export function probePoseidonHealth(slug, timeoutMs) {
  const parsed = normalizePoseidonSlug(slug);
  if (!parsed) return Promise.resolve(null);
  const url = 'https://www.poseidonhd2.co/' + parsed.cleanPath;
  return requestGetText(url, timeoutMs || 4500).then(html => {
    if (!html) return null;
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return null;
    try {
      const data = JSON.parse(match[1]);
      const pp = data.props && data.props.pageProps;
      const mediaObj = parsed.isEpisode ? (pp && (pp.thisEpisode || pp.episode)) : (pp && pp.thisMovie);
      const vids = (mediaObj && mediaObj.videos) || {};
      const langKeys = ['latino', 'spanish', 'english', 'subtitulado'];
      const languages = [];
      const blockedLockers = [];
      const byLang = {};
      let hasHd = false;
      let hasResolvableHd = false;
      let hasCam = false;
      let totalServers = 0;
      let directCount = 0;

      for (let i = 0; i < langKeys.length; i++) {
        const lk = langKeys[i];
        const list = vids[lk];
        if (!Array.isArray(list) || !list.length) continue;
        const norm = normalizePoseidonLang(lk);
        if (languages.indexOf(norm) < 0) languages.push(norm);
        if (!byLang[norm]) byLang[norm] = { total: 0, direct: 0, hasHd: false, hasResolvableHd: false, hasCam: false };
        for (let j = 0; j < list.length; j++) {
          const entry = list[j] || {};
          const locker = String(entry.cyberlocker || 'externo').toLowerCase();
          const q = String(entry.quality || '');
          const isHd = isHdQualityTag(q);
          const isCam = isCamQualityTag(q);
          const isDirect = isDirectCyberlockerName(locker);
          if (isHd) hasHd = true;
          else if (isCam) hasCam = true;
          totalServers++;
          byLang[norm].total++;
          if (isHd) byLang[norm].hasHd = true;
          if (isCam && isDirect) byLang[norm].hasCam = true;
          if (isDirect) {
            directCount++;
            byLang[norm].direct++;
            if (isHd) {
              hasResolvableHd = true;
              byLang[norm].hasResolvableHd = true;
            }
          } else if (blockedLockers.indexOf(locker) < 0) {
            blockedLockers.push(locker);
          }
        }
      }
      const prioQuality = (byLang.latino && byLang.latino.direct > 0)
        ? (byLang.latino.hasResolvableHd ? 'HD' : (byLang.latino.hasCam ? 'CAM' : ''))
        : ((byLang.castellano && byLang.castellano.direct > 0)
          ? (byLang.castellano.hasResolvableHd ? 'HD' : (byLang.castellano.hasCam ? 'CAM' : ''))
          : (hasResolvableHd ? 'HD' : (hasCam ? 'CAM' : '')));
      return {
        languages,
        quality: prioQuality,
        hasHd,
        hasResolvableHd,
        totalServers,
        directCount,
        blockedLockers,
        byLang
      };
    } catch (e) {
      return null;
    }
  }).catch(() => null);
}

/** Sondea en una sola petición qué idiomas y calidades existen en PoseidonHD sin tocar player.php */
export function probePoseidonLanguages(slug, timeoutMs) {
  return probePoseidonHealth(slug, timeoutMs).then(h => {
    if (!h) return null;
    return {
      languages: h.languages,
      quality: h.quality,
      hasHd: h.hasResolvableHd || h.hasHd
    };
  });
}

const inFlightLiveServers = {};

/** Extrae servidores en vivo para películas o episodios encontrados en búsquedas de PoseidonHD */
export function fetchLiveServers(slug, timeoutMs) {
  const parsed = normalizePoseidonSlug(slug);
  if (!parsed) return Promise.resolve(null);
  if (inFlightLiveServers[parsed.cleanPath]) return inFlightLiveServers[parsed.cleanPath];
  const url = 'https://www.poseidonhd2.co/' + parsed.cleanPath;
  const req = getTextRetryOnTimeout(url, timeoutMs || 6500, null, 350).then(html => {
    if (!html) return null;
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return null;
    try {
      const data = JSON.parse(match[1]);
      const pp = data.props && data.props.pageProps;
      const mediaObj = parsed.isEpisode ? (pp && (pp.thisEpisode || pp.episode)) : (pp && pp.thisMovie);
      const vids = (mediaObj && mediaObj.videos) || {};
      const servers = {};
      const langKeys = ['latino', 'spanish', 'english', 'subtitulado'];
      const extractPromises = [];
      const priority = { vidara: 0, vidhide: 1, streamwish: 2, voesx: 3, doodstream: 4 };

      for (let i = 0; i < langKeys.length; i++) {
        const lk = langKeys[i];
        const streamList = (vids[lk] || []).slice().sort((a, b) =>
          (priority[(a.cyberlocker || '').toLowerCase()] ?? 5) - (priority[(b.cyberlocker || '').toLowerCase()] ?? 5)
        ).slice(0, 5);
        if (!streamList.length) continue;
        const normLang = normalizePoseidonLang(lk);
        if (!Array.isArray(servers[normLang])) servers[normLang] = [];

        streamList.forEach(s => {
          if (s.result && /^https:\/\/player\.poseidonhd2\.co\/player\.php\?h=[A-Za-z0-9._-]+$/.test(s.result)) {
            const extractPlayerEmbed = attempt =>
              requestGetText(s.result, 4500).then(pHtml => {
                const pMatch = pHtml && pHtml.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/);
                if (pMatch && pMatch[1]) return pMatch[1];
                if (attempt === 0) {
                  return new Promise(resolve => setTimeout(resolve, 300)).then(() => extractPlayerEmbed(1));
                }
                return null;
              }).catch(() => {
                if (attempt === 0) {
                  return new Promise(resolve => setTimeout(resolve, 300)).then(() => extractPlayerEmbed(1));
                }
                return null;
              });
            extractPromises.push(
              extractPlayerEmbed(0).then(embed => {
                if (!embed) return;
                if (isVidHideHost(embed)) {
                  const code = extractVidHideCode(embed);
                  servers[normLang].push({ type: 'vidhide', code: code, url: embed, cyberlocker: 'vidhide', quality: s.quality || 'HD' });
                } else if (embed.indexOf('vidara.to/e/') >= 0) {
                  const rawCode = (embed.split('/e/')[1] || '').replace(/[/?#].*$/, '');
                  servers[normLang].push({ type: 'vidara', code: rawCode, url: embed, cyberlocker: 'vidara', quality: s.quality || 'HD' });
                } else if (embed.indexOf('streamwish') >= 0 || embed.indexOf('strwish') >= 0 || embed.indexOf('wish') >= 0) {
                  const parts = embed.split('/e/');
                  const rawSwCode = (parts[1] || '').replace(/[/?#].*$/, '');
                  servers[normLang].push({ type: 'streamwish', code: rawSwCode, url: embed, cyberlocker: 'streamwish', quality: s.quality || 'HD' });
                } else if (embed.indexOf('voe.sx/e/') >= 0) {
                  servers[normLang].push({ type: 'voe', url: embed, cyberlocker: 'voesx', quality: s.quality || 'HD' });
                } else if (embed.indexOf('dood') >= 0) {
                  servers[normLang].push({ type: 'dood', url: embed, cyberlocker: 'doodstream', quality: s.quality || 'HD' });
                }
              }).catch(() => {})
            );
          }
        });
      }

      return Promise.all(extractPromises).then(() => servers);
    } catch (e) {
      return null;
    }
  }).catch(() => null);
  const cleanup = res => { delete inFlightLiveServers[parsed.cleanPath]; return res; };
  inFlightLiveServers[parsed.cleanPath] = req.then(cleanup, err => { delete inFlightLiveServers[parsed.cleanPath]; throw err; });
  return inFlightLiveServers[parsed.cleanPath];
}

/** Indica si un descriptor de servidor tiene un stream resoluble directo en TeleLibre */
export function isResolvableServer(server) {
  if (!server) return false;
  if (typeof server === 'string') {
    if (server.indexOf('vidhide:') === 0 || server.indexOf('vidara:') === 0 || server.indexOf('streamwish:') === 0 || server.indexOf('repelisplus:') === 0) return true;
    if (server.indexOf('voe:') === 0) return server.slice(4).indexOf('http') === 0 || !!decodeVoePayload(server.slice(4));
    if (server.indexOf('dood:') === 0) return server.slice(5).indexOf('/e/') < 0;
    if (server.indexOf('http://') === 0 || server.indexOf('https://') === 0) {
      if (server.indexOf('voe.sx') >= 0) return false;
      if (server.indexOf('dood') >= 0 && server.indexOf('/e/') >= 0) return false;
      return true;
    }
    return false;
  }
  if (typeof server !== 'object') return false;
  const type = String(server.type || server.cyberlocker || '').toLowerCase();
  const url = String(server.url || '');
  if (isVidHideHost(type + ' ' + url)) return !!(server.code || url);
  if (type === 'vidara') return !!(server.code || server.filecode);
  if (type === 'streamwish') return !!(server.code || url);
  if (type === 'voe' || type === 'voesx') {
    if (server.hls || server.source) return true;
    if (server.payload) {
      const dec = decodeVoePayload(server.payload);
      return !!(dec && (dec.source || dec.mp4));
    }
    return !!(url && (url.indexOf('.m3u8') >= 0 || url.indexOf('.mp4') >= 0));
  }
  if (type === 'dood' || type === 'doodstream') {
    const u = url || server.code || '';
    return !!u && u.indexOf('/e/') < 0;
  }
  if (type === 'repelisplus' || type === 'nuuuppp') {
    return !!(server.slug || server.repelisSlug || server.name || server.seriesName);
  }
  if (url.indexOf('http://') === 0 || url.indexOf('https://') === 0) {
    return isResolvableServer(url);
  }
  return false;
}

/** Busca el slug real en PoseidonHD cuando una ficha antigua (película, serie o episodio) no lo conserva */
export function findSlugLive(item, timeoutMs) {
  if (!item) return Promise.resolve('');
  if (item.slug) return Promise.resolve(item.slug);
  const isEp = item.type === 'episode';
  const rawName = isEp ? (item.seriesName || String(item.name || '').split('·')[0].trim()) : item.name;
  if (!rawName) return Promise.resolve('');
  const keyStr = isEp ? String(item.seriesKey || '') : String(item.key || '');
  const keyMatch = keyStr.match(/^poseidon:(?:serie:)?(\d+)$/);
  const tmdbId = keyMatch ? keyMatch[1] : '';
  const wantSeries = isEp || item.type === 'series';
  const expectedName = normTitle(rawName);
  const url = 'https://www.poseidonhd2.co/search?q=' + encodeURIComponent(rawName.trim());
  return requestGetText(url, timeoutMs || 4500).then(html => {
    if (!html) return '';
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return '';
    try {
      const data = JSON.parse(match[1]);
      const list = (data.props && data.props.pageProps && data.props.pageProps.movies) || [];
      let found = null;
      if (tmdbId) {
        found = list.filter(m => {
          const id = String(m && (m.TMDbId || m.id) || '');
          const slug = String(m && m.url && m.url.slug || '');
          if (id !== tmdbId || !slug) return false;
          return wantSeries ? slug.indexOf('serie') === 0 : slug.indexOf('serie') !== 0;
        })[0] || list.filter(m => String(m && (m.TMDbId || m.id) || '') === tmdbId && m.url && m.url.slug)[0];
      }
      if (!found && expectedName) {
        found = list.filter(m => {
          const slug = String(m && m.url && m.url.slug || '');
          if (!slug) return false;
          const n = normTitle((m.titles && m.titles.name) || m.title || '');
          return n === expectedName && (wantSeries ? slug.indexOf('serie') === 0 : slug.indexOf('serie') !== 0);
        })[0];
      }
      if (found && found.url && found.url.slug) {
        if (isEp) {
          const baseSlug = found.url.slug.replace(/^serie\//, 'series/');
          item.slug = baseSlug + '/seasons/' + (item.season || 1) + '/episodes/' + (item.number || 1);
          return item.slug;
        }
        item.slug = found.url.slug;
        return item.slug;
      }
    } catch (e) {}
    return '';
  }).catch(() => '');
}

function descriptorKey(c) {
  if (!c) return '';
  if (typeof c === 'string') return c;
  const t = String(c.type || c.cyberlocker || '').toLowerCase();
  if (t === 'repelisplus' || t === 'nuuuppp') {
    const rSlug = c.repelisSlug || c.slug || c.name || c.seriesName || '';
    return 'repelisplus:' + rSlug + ':' + (c.season || '') + ':' + (c.episode || c.number || '') + ':' + (c.lang || c.preferredLang || '');
  }
  const id = isVidHideHost(t + ' ' + (c.url || ''))
    ? (extractVidHideCode(c.code || c.url) || c.url || '')
    : (c.code || c.filecode || c.url || '');
  return (t || 'srv') + ':' + id;
}

function serverSortScore(c) {
  const t = typeof c === 'object'
    ? ((c.type || '') + ' ' + (c.cyberlocker || '') + ' ' + (c.url || '')).toLowerCase()
    : (typeof c === 'string' ? c.toLowerCase() : '');
  if (t.indexOf('vidara') >= 0) return 0;
  if (isVidHideHost(t)) return 1;
  if (t.indexOf('streamwish') >= 0) return 2;
  if (t.indexOf('voe') >= 0) return 3;
  if (t.indexOf('dood') >= 0) return 4;
  if (t.indexOf('repelisplus') >= 0 || t.indexOf('nuuuppp') >= 0) return 5;
  return 6;
}

function isCamCandidate(c) {
  return !!(typeof c === 'object' && isCamQualityTag(c && c.quality));
}

function sortServerCandidates(list, preferredProvider) {
  const prefProv = (preferredProvider === 'vidara' || preferredProvider === 'vidhide' || preferredProvider === 'streamwish') && !isProviderCooled(preferredProvider)
    ? preferredProvider
    : '';
  return list.slice().sort((a, b) => {
    const resDiff = (isResolvableServer(a) ? 0 : 1) - (isResolvableServer(b) ? 0 : 1);
    if (resDiff) return resDiff;
    const camA = isCamCandidate(a) ? 1 : 0;
    const camB = isCamCandidate(b) ? 1 : 0;
    if (camA !== camB) return camA - camB;
    const coolA = isProviderCooled(a) ? 1 : 0;
    const coolB = isProviderCooled(b) ? 1 : 0;
    if (coolA !== coolB) return coolA - coolB;
    const scoreA = serverSortScore(a);
    const scoreB = serverSortScore(b);
    if (scoreA < 5 && scoreB < 5) {
      const slowA = (providerLatencyMs[providerOf(a)] || 0) >= 2500 ? 1 : 0;
      const slowB = (providerLatencyMs[providerOf(b)] || 0) >= 2500 ? 1 : 0;
      if (slowA !== slowB) return slowA - slowB;
      if (prefProv) {
        const prefA = providerOf(a) === prefProv ? 0 : 1;
        const prefB = providerOf(b) === prefProv ? 0 : 1;
        if (prefA !== prefB) return prefA - prefB;
      }
    }
    return scoreA - scoreB;
  });
}

function mergeFreshServersPreservingResolvable(existingMap, freshMap) {
  const merged = {};
  if (existingMap && typeof existingMap === 'object') {
    Object.keys(existingMap).forEach(k => {
      const list = existingMap[k];
      if (!Array.isArray(list) || !list.length) return;
      const nk = normalizePoseidonLang(k) || k;
      if (!Array.isArray(merged[nk])) merged[nk] = [];
      list.forEach(s => {
        const dk = descriptorKey(s);
        const dup = dk && merged[nk].some(x => descriptorKey(x) === dk);
        if (!dup) merged[nk].push(s);
      });
    });
  }
  let sawHdUpgrade = false;
  if (freshMap && typeof freshMap === 'object') {
    Object.keys(freshMap).forEach(k => {
      const rawFresh = freshMap[k];
      if (!Array.isArray(rawFresh) || !rawFresh.length) return;
      const nk = normalizePoseidonLang(k) || k;
      const freshList = rawFresh.slice();
      const prevList = Array.isArray(merged[nk]) ? merged[nk] : [];
      const freshHasHd = freshList.some(s => isResolvableServer(s) && isHdQualityTag(s && s.quality));
      if (freshHasHd) sawHdUpgrade = true;
      const seen = {};
      freshList.forEach(s => { const dk = descriptorKey(s); if (dk) seen[dk] = true; });
      prevList.forEach(s => {
        if (!isResolvableServer(s)) return;
        if (freshHasHd && isCamCandidate(s)) return;
        const dk = descriptorKey(s);
        if (dk && !seen[dk]) {
          seen[dk] = true;
          freshList.push(s);
        }
      });
      merged[nk] = freshList;
    });
  }
  return { merged: merged, sawHdUpgrade: sawHdUpgrade };
}

function collectLangBucket(sMap, normLang, preferredProvider) {
  const keys = normLang === 'castellano' ? ['castellano', 'spanish']
    : (normLang === 'english' ? ['english', 'subtitulado'] : [normLang]);
  let combined = [];
  for (let i = 0; i < keys.length; i++) {
    const arr = sMap[keys[i]];
    if (Array.isArray(arr) && arr.length > 0) combined = combined.concat(arr);
  }
  return sortServerCandidates(combined, preferredProvider);
}

function strictLangOrder(pref) {
  const norm = normalizePoseidonLang(pref || 'latino');
  const base = norm === 'castellano'
    ? ['castellano', 'latino', 'english']
    : (norm === 'english'
      ? ['english', 'latino', 'castellano']
      : ['latino', 'castellano', 'english']);
  return norm && base.indexOf(norm) < 0 ? [norm].concat(base) : base;
}

/**
 * Resolutor universal con cascada estricta de idioma (Latino -> Castellano -> Inglés Subtitulado) y calidad (HD -> CAM):
 * Devuelve un array de URLs funcionales [primaria, respaldo] ordenadas por salud y preferencia.
 */
export function resolvePoseidonUrls(movieOrServers, preferredLang, opts) {
  if (!movieOrServers) return Promise.reject(new Error('No hay contenido'));
  const hedgeMs = (opts && typeof opts.hedgeMs === 'number') ? opts.hedgeMs : 1200;

  const rawSlug = typeof movieOrServers === 'object' ? (movieOrServers.slug || '') : '';
  const needsLiveFetch = typeof movieOrServers === 'object' && rawSlug &&
    (!movieOrServers.servers || Object.keys(movieOrServers.servers).length === 0);

  const getServersPromise = needsLiveFetch
    ? fetchLiveServers(rawSlug, 6500).then(fetched => {
        if (fetched && Object.keys(fetched).length > 0) {
          movieOrServers.servers = fetched;
          syncItemMetaFromServers(movieOrServers, fetched);
        }
        return movieOrServers.servers;
      })
    : Promise.resolve(movieOrServers.servers || (movieOrServers.latino || movieOrServers.castellano || movieOrServers.spanish || movieOrServers.english || movieOrServers.subtitulado ? movieOrServers : null));

  return getServersPromise.then(serversMap => {
    if (typeof movieOrServers === 'object') {
      movieOrServers._actualLang = '';
      movieOrServers._winnerProvider = '';
    }
    const strictLangOnly = !!(opts && opts.strictLangOnly);
    const order = strictLangOrder(preferredLang || 'latino');
    const triedKeys = {};
    const failNotes = [];
    const quietWarm = !!(opts && (opts.quietWarm || opts.skipRepelis));
    const preferredProvider = (opts && opts.preferredProvider) || (typeof movieOrServers === 'object' && movieOrServers._preferredProvider) || '';
    const traceLabel = traceItemLabel(movieOrServers);
    let repelisErrNote = '';
    let activeMap = serversMap;

    function recordFailNote(cand, err) {
      if (!err) return;
      const p = providerOf(cand);
      const label = p === 'vidhide' ? 'VidHide' : (p === 'streamwish' ? 'StreamWish' : (p === 'vidara' ? 'Vidara' : 'Servidor'));
      let note = '';
      if (err._fileGone) note = label + ': archivo eliminado o expirado';
      else if (err._deadStream) note = label + ': nodo caído (502 o sin respuesta)';
      if (note && failNotes.indexOf(note) < 0) failNotes.push(note);
    }

    function resolveBucket(sMap, normLang, timeoutMs, includeBackup) {
      if (!sMap || typeof sMap !== 'object' || Object.keys(sMap).length === 0) {
        return Promise.reject(new Error('Sin mapa de servidores'));
      }
      const candidates = collectLangBucket(sMap, normLang, preferredProvider).filter(c => {
        if (!isResolvableServer(c)) return false;
        const dk = descriptorKey(c);
        return !dk || !triedKeys[dk];
      });
      if (!candidates.length) {
        return Promise.reject(new Error('Sin servidores para ' + normLang));
      }

      const failedInBucket = {};
      const bucketStarted = Date.now();

      function runCandidate(i) {
        const candidate = candidates[i];
        const dk = descriptorKey(candidate);
        if (dk) triedKeys[dk] = true;
        if (candidate && typeof candidate === 'object' && providerOf(candidate) === 'repelisplus') {
          candidate._actualLang = '';
        }
        const started = Date.now();
        return resolveSingleDescriptor(candidate, timeoutMs).then(
          url => {
            const prov = providerOf(candidate);
            if (prov) recordProviderLatency(prov, Date.now() - started);
            return { idx: i, url };
          },
          err => {
            if (dk) failedInBucket[dk] = true;
            recordFailNote(candidate, err);
            if (!quietWarm) {
              const rp = providerOf(candidate);
              const rl = rp === 'vidhide' ? 'VidHide' : (rp === 'streamwish' ? 'StreamWish' : (rp === 'vidara' ? 'Vidara' : (rp || 'Servidor')));
              const reason = err && err._fileGone
                ? 'archivo eliminado'
                : (err && err._deadStream
                  ? '502/sin HLS'
                  : (isNetworkTimeoutError(err) ? 'timeout' : ((err && err.message) ? String(err.message).slice(0, 50) : 'sin enlace')));
              recordTrace('✗ ' + rl + ': ' + reason, traceLabel);
            }
            throw err;
          }
        );
      }

      function resolvePrimaryCandidate() {
        const canHedge = hedgeMs > 0 && candidates.length >= 2 && isCamCandidate(candidates[0]) === isCamCandidate(candidates[1]);
        if (!canHedge) {
          let seq = Promise.reject(new Error('Sin servidor inicial'));
          candidates.forEach((_, i) => {
            seq = seq.catch(() => runCandidate(i).then(r => ({ idx: r.idx, url: r.url, partnerPromise: null, partnerIdx: -1 })));
          });
          return seq;
        }

        const pairPromise = new Promise((resolve, reject) => {
          let settled = false;
          let hedgeTimer = null;
          let p1Started = false;
          let failures = 0;
          let p0Promise = null;
          let p1Promise = null;

          function finishOk(res) {
            if (settled) return;
            settled = true;
            if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
            const isZero = res && res.idx === 0;
            resolve({
              idx: res.idx,
              url: res.url,
              partnerPromise: isZero ? p1Promise : p0Promise,
              partnerIdx: isZero ? (p1Promise ? 1 : -1) : 0
            });
          }

          function onPairFail(err) {
            failures++;
            if (failures >= 2 && !settled) {
              settled = true;
              if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
              reject(err || new Error('Sin servidor en par inicial'));
            }
          }

          function launchSecond() {
            if (settled || p1Started) return;
            p1Started = true;
            if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
            p1Promise = runCandidate(1).then(
              r => { finishOk(r); return r.url; },
              err => { onPairFail(err); return ''; }
            );
          }

          hedgeTimer = setTimeout(launchSecond, hedgeMs);

          p0Promise = runCandidate(0).then(
            r => { finishOk(r); return r.url; },
            err => {
              if (!settled && !p1Started) launchSecond();
              onPairFail(err);
              return '';
            }
          );
        });

        if (candidates.length <= 2) return pairPromise;
        let rest = pairPromise;
        for (let i = 2; i < candidates.length; i++) {
          ((idx) => {
            rest = rest.catch(() => runCandidate(idx).then(r => ({ idx: r.idx, url: r.url, partnerPromise: null, partnerIdx: -1 })));
          })(i);
        }
        return rest;
      }

      return resolvePrimaryCandidate().then(winnerRes => {
        const primaryIndex = winnerRes.idx;
        const primaryUrl = winnerRes.url;
        const winner = candidates[primaryIndex];
        if (typeof movieOrServers === 'object') {
          movieOrServers._lastError = '';
          const resolvedWinnerLang = (winner && typeof winner === 'object' && winner._actualLang) ? winner._actualLang : '';
          movieOrServers._actualLang = resolvedWinnerLang || normLang;
          movieOrServers._winnerProvider = providerOf(winner) || '';
          if (providerOf(winner) === 'repelisplus') {
            movieOrServers._sourceProvider = 'repelisplus';
            movieOrServers._actualQuality = '';
          } else {
            movieOrServers._sourceProvider = '';
            movieOrServers._actualQuality = (winner && typeof winner === 'object' && winner.quality)
              ? String(winner.quality).toUpperCase()
              : (movieOrServers.quality || '');
          }
        }
        if (!quietWarm && providerOf(winner) !== 'repelisplus') {
          const psSec = ((Date.now() - bucketStarted) / 1000).toFixed(1) + 's';
          recordTrace('✓ Poseidon OK ' + (normLang || order[0]) + ' (' + (providerOf(winner) || hostOf(primaryUrl) || 'cdn') + ', ' + psSec + ')', traceLabel);
        }
        const out = [primaryUrl];
        const packedAlt = altStreamMap[primaryUrl];
        if (packedAlt && !isHostCooled(packedAlt) && out.indexOf(packedAlt) < 0) out.push(packedAlt);
        if (!includeBackup || out.length >= 3) return out;

        // Respaldo: otro proveedor sano del mismo audio/calidad (nunca bajar HD -> CAM ni mezclar inglés aquí).
        const winnerCand = candidates[primaryIndex];
        const winnerIsCam = isCamCandidate(winnerCand);
        const primaryProv = providerOf(winnerCand);
        const needOtherProvider = out.length >= 2;
        const sameTierOrOk = c => winnerIsCam || !isCamCandidate(c);
        const partnerCand = winnerRes.partnerIdx >= 0 ? candidates[winnerRes.partnerIdx] : null;
        const canUsePartner = !!(winnerRes.partnerPromise && partnerCand && sameTierOrOk(partnerCand) &&
          (!needOtherProvider || !primaryProv || providerOf(partnerCand) !== primaryProv));

        const altCandidates = candidates.filter((c, i) => {
          if (i === primaryIndex || i === winnerRes.partnerIdx) return false;
          const dk = descriptorKey(c);
          if ((dk && failedInBucket[dk]) || isProviderCooled(c) || !sameTierOrOk(c)) return false;
          if (needOtherProvider && primaryProv && providerOf(c) === primaryProv) return false;
          return true;
        });
        if (!canUsePartner && !altCandidates.length) return out;

        let raceSettled = false;
        let altP = canUsePartner
          ? winnerRes.partnerPromise.then(u => { if (u) return u; throw new Error('Sin respaldo en par'); })
          : Promise.reject(new Error('Sin alt'));
        altCandidates.forEach(cand => {
          altP = altP.catch(() => (raceSettled ? '' : resolveSingleDescriptor(cand, 2600)));
        });
        const altWaitMs = isProxyStreamUrl(primaryUrl)
          ? 2600
          : (winnerRes.partnerPromise ? 20 : 2200);
        let capTimer = null;
        const timeoutP = new Promise(resolve => {
          capTimer = setTimeout(() => { raceSettled = true; resolve(''); }, altWaitMs);
        });
        return Promise.race([
          altP.then(altUrl => {
            raceSettled = true;
            if (capTimer) { clearTimeout(capTimer); capTimer = null; }
            return altUrl;
          }).catch(() => {
            raceSettled = true;
            if (capTimer) { clearTimeout(capTimer); capTimer = null; }
            return '';
          }),
          timeoutP
        ]).then(altUrl => {
          raceSettled = true;
          if (altUrl && out.indexOf(altUrl) < 0) {
            if (isProxyStreamUrl(primaryUrl) && !isProxyStreamUrl(altUrl)) {
              out.unshift(altUrl);
            } else if (out.length < 3) {
              out.push(altUrl);
            }
            if (out.length > 3) out.length = 3;
          }
          return out;
        });
      });
    }

    const canTryRepelis = !(opts && opts.skipRepelis) &&
      canUseRepelisPlus(opts) &&
      typeof movieOrServers === 'object' &&
      !!(movieOrServers.slug || movieOrServers.repelisSlug || movieOrServers.name || movieOrServers.seriesName);

    const canTryCuevana = !(opts && opts.skipCuevana) &&
      canUseCuevanaS3(opts) &&
      typeof movieOrServers === 'object' &&
      !movieOrServers.repelisOnly &&
      !!(movieOrServers.name || movieOrServers.seriesName || movieOrServers.slug);

    const tryBackupProviders = (targetLang, isStrict) => {
      const invokeRepelis = () => resolveRepelisPlus(movieOrServers, {
        lang: targetLang,
        strictLangOnly: isStrict,
        timeoutMs: 7500,
        forceRepelis: opts && opts.forceRepelis
      }).then(url => {
        if (typeof movieOrServers === 'object') movieOrServers._winnerProvider = 'repelisplus';
        return [url];
      }).catch(err => {
        if (err && err.message && (!isStrict || !repelisErrNote)) repelisErrNote = err.message;
        throw err;
      });
      const invokeCuevana = () => resolveCuevanaS3(movieOrServers, {
        lang: targetLang,
        strictLangOnly: isStrict,
        timeoutMs: 8000,
        forceCuevana: opts && opts.forceCuevana
      }).then(url => [url]).catch(err => {
        if (err && err.message && (!isStrict || !repelisErrNote)) repelisErrNote = err.message;
        throw err;
      });

      const list = [];
      if (preferredProvider === 'repelisplus') {
        if (canTryRepelis) list.push({ name: 'RepelisPlus', fn: invokeRepelis });
        if (canTryCuevana) list.push({ name: 'CuevanaS3', fn: invokeCuevana });
      } else {
        if (canTryCuevana) list.push({ name: 'CuevanaS3', fn: invokeCuevana });
        if (canTryRepelis) list.push({ name: 'RepelisPlus', fn: invokeRepelis });
      }
      if (!list.length) return Promise.reject(new Error('Sin respaldo en idioma ' + targetLang));
      let chain = Promise.reject(new Error('Probando respaldos'));
      list.forEach(entry => {
        chain = chain.catch(() => {
          if (!quietWarm) {
            recordTrace(isStrict
              ? ('Poseidon falló en ' + targetLang + ' → probando ' + entry.name)
              : ('Poseidon falló en todos los idiomas → ' + entry.name + ' multi-idioma'), traceLabel);
          }
          return entry.fn();
        });
      });
      return chain;
    };

    const shouldPrecheckCam = typeof movieOrServers === 'object' &&
      movieOrServers.type === 'movie' &&
      !movieOrServers.repelisOnly &&
      !!rawSlug &&
      !needsLiveFetch &&
      !quietWarm &&
      (!movieOrServers._liveCheckedAt || Date.now() - movieOrServers._liveCheckedAt > 10 * 60 * 1000);

    const primResolvablePre = shouldPrecheckCam && activeMap && typeof activeMap === 'object'
      ? collectLangBucket(activeMap, order[0]).filter(isResolvableServer)
      : [];
    const preCheckCamPromise = (primResolvablePre.length > 0 && primResolvablePre.every(isCamCandidate))
      ? fetchLiveServers(rawSlug, 4500).then(fresh => {
          movieOrServers._liveCheckedAt = Date.now();
          if (fresh && typeof fresh === 'object') {
            const freshKeys = Object.keys(fresh).filter(k => Array.isArray(fresh[k]) && fresh[k].length > 0);
            if (freshKeys.length) {
              const mergeRes = mergeFreshServersPreservingResolvable(movieOrServers.servers, fresh);
              if (mergeRes.sawHdUpgrade) {
                movieOrServers.servers = mergeRes.merged;
                syncItemMetaFromServers(movieOrServers, mergeRes.merged);
                movieOrServers._upgradedToHd = true;
                movieOrServers._persistUpgrade = true;
                activeMap = mergeRes.merged;
              }
            }
          }
        }).catch(() => {
          movieOrServers._liveCheckedAt = Date.now();
        })
      : Promise.resolve();

    // Etapa 1: intentar estrictamente el idioma principal solicitado en el mapa actual (tras pre-chequeo CAM→HD si aplica).
    return preCheckCamPromise.then(() => resolveBucket(activeMap, order[0], 6500, true)).catch(() => {
      // Etapa 2: refrescar servidores en vivo para recuperar el idioma principal antes de degradar de idioma.
      if ((!needsLiveFetch || !activeMap || Object.keys(activeMap).length === 0) && typeof movieOrServers === 'object' && !movieOrServers.repelisOnly &&
        (strictLangOnly || (opts && opts.forceFresh) || !(movieOrServers._liveCheckedAt && Date.now() - movieOrServers._liveCheckedAt < 60000)) &&
        (rawSlug || movieOrServers.name || movieOrServers.seriesName)) {
        const slugPromise = rawSlug ? Promise.resolve(rawSlug) : findSlugLive(movieOrServers, 4500);
        return slugPromise.then(slug => {
          if (!slug) throw new Error('Sin slug para reintento');
          return fetchLiveServers(slug, 6500).then(fresh => {
            if (fresh && Object.keys(fresh).length > 0) {
              const mergeRes = mergeFreshServersPreservingResolvable(activeMap, fresh);
              movieOrServers.servers = mergeRes.merged;
              syncItemMetaFromServers(movieOrServers, mergeRes.merged);
              activeMap = mergeRes.merged;
              return resolveBucket(activeMap, order[0], 6500, true);
            }
            throw new Error('Servidores frescos vacíos');
          });
        });
      }
      throw new Error('Sin refresco en vivo disponible');
    }).catch(() => {
      // Etapa 2.5: respaldos nativos (CuevanaS3 / RepelisPlus) en el mismo idioma antes de degradar de audio.
      if (canTryCuevana || canTryRepelis) {
        return tryBackupProviders(order[0], true);
      }
      throw new Error('Sin respaldo en idioma principal');
    }).catch(() => {
      if (strictLangOnly) throw new Error('Audio ' + order[0] + ' no disponible en modo estricto');
      // Etapa 3: cascada estricta de respaldo (p. ej. latino -> castellano -> english), nunca al azar.
      if (activeMap && typeof activeMap === 'object') {
        const fallbackLangs = order.slice(1);
        Object.keys(activeMap).forEach(rawK => {
          const nk = normalizePoseidonLang(rawK);
          if (nk && nk !== order[0] && fallbackLangs.indexOf(nk) < 0) fallbackLangs.push(nk);
        });
        let fallbackP = Promise.reject(new Error('Probando idiomas alternativos'));
        fallbackLangs.forEach(altLang => {
          fallbackP = fallbackP.catch(() => resolveBucket(activeMap, altLang, 4200, true));
        });
        return fallbackP;
      }
      throw new Error('Ningún servidor en mapa respondió');
    }).catch(() => {
      if (strictLangOnly) throw new Error('Audio ' + order[0] + ' no disponible en modo estricto');
      const direct = movieOrServers.stream || movieOrServers.url;
      if (direct) return resolveSingleDescriptor(direct, 4500).then(u => {
        if (typeof movieOrServers === 'object') {
          movieOrServers._lastError = '';
          movieOrServers._sourceProvider = '';
          if (!movieOrServers._actualLang) {
            movieOrServers._actualLang = (Array.isArray(movieOrServers.languages) && movieOrServers.languages[0]) || order[0];
          }
        }
        const out = [u];
        const alt = altStreamMap[u];
        if (alt && !isHostCooled(alt) && out.indexOf(alt) < 0) out.push(alt);
        return out;
      });
      throw new Error('Sin enlace directo');
    }).catch(() => {
      if (strictLangOnly) throw new Error('Audio ' + order[0] + ' no disponible en modo estricto');
      // Etapa 3.5: último respaldo multi-idioma en CuevanaS3 / RepelisPlus si Poseidon falló en todos los idiomas.
      if (canTryCuevana || canTryRepelis) {
        return tryBackupProviders(order[0], false);
      }
      throw new Error('Sin respaldo multi-idioma');
    }).catch(() => {
      if (typeof movieOrServers === 'object') {
        const map = movieOrServers.servers && typeof movieOrServers.servers === 'object' ? movieOrServers.servers : {};
        const entries = Object.keys(map).reduce((acc, k) => acc.concat(Array.isArray(map[k]) ? map[k] : []), []);
        const resolvable = entries.some(isResolvableServer);
        const errParts = failNotes.slice(0, 2);
        if (repelisErrNote && errParts.indexOf(repelisErrNote) < 0) errParts.push(repelisErrNote);
        movieOrServers._lastError = (movieOrServers.repelisOnly && !canUseRepelisPlus(opts))
          ? 'Este título solo está disponible en la app de Android TV'
          : (strictLangOnly
            ? ('No hay servidores activos para audio ' + order[0] + ' ahora')
            : (entries.length > 0 && !resolvable && !canTryRepelis
              ? 'El proveedor solo tiene enlaces protegidos externos que no abren directo en TV'
              : (errParts.length
                ? 'En el proveedor no hay enlaces activos ahora (' + errParts.join(' · ') + ')'
                : (entries.length > 0
                  ? 'Los servidores directos del proveedor no respondieron (caídos o error 502)'
                  : 'Sin enlaces de video disponibles en el proveedor ahora'))));
        if (!quietWarm) recordTrace('Sin enlace activo: ' + movieOrServers._lastError, traceLabel);
      }
      return Promise.reject(new Error('Ningún servidor respondió'));
    });
  });
}

export function resolvePoseidon(movieOrServers, preferredLang) {
  return resolvePoseidonUrls(movieOrServers, preferredLang).then(urls => urls[0]);
}

// Tras un fallo real del reproductor, obtener tokens nuevos aunque el código del locker sea el mismo.
export function refreshPoseidonUrls(item, preferredLang, opts) {
  if (!item || (!item.slug && !item.repelisSlug && !item.name && !item.seriesName)) {
    return Promise.reject(new Error('Sin ruta para recuperar el video'));
  }
  clearRepelisCacheFor(item);
  clearCuevanaCacheFor(item);
  const canTryRepelis = canUseRepelisPlus(opts);
  const canTryCuevana = !item.repelisOnly && canUseCuevanaS3(opts);
  const traceLabel = traceItemLabel(item);

  const strictOnly = !!(opts && opts.strictLangOnly);
  const tryCuevanaStrictFirst = targetLang => {
    const reqLang = targetLang || 'latino';
    return resolveCuevanaS3(item, {
      lang: reqLang,
      strictLangOnly: true,
      bypassCache: true,
      timeoutMs: 8000,
      forceCuevana: opts && opts.forceCuevana
    }).then(url => [url]).catch(err => {
      if (strictOnly) throw err;
      return resolveCuevanaS3(item, {
        lang: reqLang,
        strictLangOnly: false,
        excludeLang: reqLang,
        bypassCache: true,
        timeoutMs: 8000,
        forceCuevana: opts && opts.forceCuevana
      }).then(url => [url]);
    });
  };

  if (item._sourceProvider === 'cuevanas3' && canTryCuevana) {
    const reqLang = preferredLang || item._preferredLang || item._actualLang || 'latino';
    return tryCuevanaStrictFirst(reqLang).catch(err => {
      if (!item.slug && !item.name && !item.seriesName) throw err;
      item._sourceProvider = '';
      return refreshPoseidonUrls(item, preferredLang, Object.assign({}, opts, { skipCuevana: true }));
    });
  }
  if ((item.repelisOnly || item._sourceProvider === 'repelisplus') && canTryRepelis) {
    const reqLang = preferredLang || item._preferredLang || item._actualLang || 'latino';
    return resolveRepelisPlus(item, {
      lang: reqLang,
      strictLangOnly: true,
      bypassCache: true,
      timeoutMs: 7500,
      forceRepelis: opts && opts.forceRepelis
    }).then(url => [url]).catch(err => {
      if (strictOnly) throw err;
      return resolveRepelisPlus(item, {
        lang: reqLang,
        strictLangOnly: false,
        excludeLang: reqLang,
        bypassCache: true,
        timeoutMs: 7500,
        forceRepelis: opts && opts.forceRepelis
      }).then(url => [url]);
    }).catch(err => {
      if (item.repelisOnly || (!item.slug && !item.name && !item.seriesName)) throw err;
      item._sourceProvider = '';
      return refreshPoseidonUrls(item, preferredLang, opts);
    });
  }

  const prevFailedUrl = (item._urls && item._urls[0]) || '';
  const prevHostWasCooled = !!(prevFailedUrl && isHostCooled(prevFailedUrl));
  const hasUncooledPoseidon = () => {
    const map = item.servers && typeof item.servers === 'object' ? item.servers : null;
    if (!map) return false;
    const langs = Object.keys(map);
    for (let i = 0; i < langs.length; i++) {
      const list = map[langs[i]];
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j++) {
        const s = list[j];
        if (!s || providerOf(s) === 'repelisplus') continue;
        if (isResolvableServer(s) && !isProviderCooled(s)) return true;
      }
    }
    return false;
  };

  const clearServerMapCache = mapObj => {
    if (!mapObj || typeof mapObj !== 'object') return;
    Object.keys(mapObj).forEach(lang => {
      (mapObj[lang] || []).forEach(server => {
        if (!server || typeof server !== 'object') return;
        const kind = server.type || server.cyberlocker;
        const code = server.code || server.filecode;
        if (!code) return;
        if (kind === 'vidhide' || isVidHideHost(server.url)) delete cache['vh_' + extractVidHideCode(code)];
        else if (kind === 'vidara') delete cache[code];
        else if (kind === 'streamwish') { delete cache[code]; delete cache['sw_' + code]; }
      });
    });
  };

  const tryPoseidonLiveRefresh = () => {
    item._poseidonRefreshTried = true;
    recordTrace('↻ Renovando enlaces en vivo', traceLabel);
    const slugPromise = item.slug ? Promise.resolve(item.slug) : findSlugLive(item, 4500);
    return slugPromise.then(slug => {
      if (!slug) throw new Error('Sin ruta para recuperar el video');
      return fetchLiveServers(slug, 5000);
    }).then(fresh => {
      const hasServers = fresh && Object.keys(fresh).some(lang => Array.isArray(fresh[lang]) && fresh[lang].length);
      if (!hasServers) throw new Error('Sin servidores nuevos');
      const mergedMap = mergeFreshServersPreservingResolvable(item.servers, fresh).merged;
      clearServerMapCache(item.servers);
      clearServerMapCache(mergedMap);
      const box = {
        type: item.type,
        slug: item.slug,
        repelisSlug: item.repelisSlug || item._repelisSlug,
        name: item.name,
        seriesName: item.seriesName,
        season: item.season,
        number: item.number,
        servers: mergedMap
      };
      const syncItemFromBox = () => {
        item.servers = mergedMap;
        if (box._actualLang) item._actualLang = box._actualLang;
        item._actualQuality = box._actualQuality || '';
        item._sourceProvider = box._sourceProvider || '';
        if (box._repelisSlug) item._repelisSlug = box._repelisSlug;
        if (box._cuevanaPostId) item._cuevanaPostId = box._cuevanaPostId;
        if (Array.isArray(box._cuevanaLanguages) && box._cuevanaLanguages.length) {
          item._cuevanaLanguages = box._cuevanaLanguages.slice();
        }
        syncItemMetaFromServers(item, mergedMap);
      };
      return resolvePoseidonUrls(box, preferredLang, opts).then(urls => {
        const sameBrokenProxy = !!(prevHostWasCooled && isProxyStreamUrl(prevFailedUrl) && isProxyStreamUrl(urls[0]) && providerOf(urls[0]) && providerOf(urls[0]) === providerOf(prevFailedUrl));
        if ((canTryCuevana || canTryRepelis) && urls[0] && (isHostCooled(urls[0]) || (prevHostWasCooled && hostOf(urls[0]) === hostOf(prevFailedUrl)) || sameBrokenProxy)) {
          const fallbackP = canTryCuevana
            ? tryCuevanaStrictFirst(preferredLang || 'latino').catch(() => (canTryRepelis ? tryRepelisStrictFirst(preferredLang || 'latino') : Promise.reject(new Error('Sin respaldo'))))
            : tryRepelisStrictFirst(preferredLang || 'latino');
          return fallbackP.then(repUrls => {
            item.servers = mergedMap;
            syncItemMetaFromServers(item, mergedMap);
            return repUrls;
          }).catch(() => {
            syncItemFromBox();
            return urls;
          });
        }
        syncItemFromBox();
        return urls;
      });
    });
  };

  const tryRepelisStrictFirst = targetLang => {
    const reqLang = targetLang || 'latino';
    return resolveRepelisPlus(item, {
      lang: reqLang,
      strictLangOnly: true,
      bypassCache: true,
      timeoutMs: 7500,
      forceRepelis: opts && opts.forceRepelis
    }).then(url => [url]).catch(err => {
      if (strictOnly) throw err;
      return resolveRepelisPlus(item, {
        lang: reqLang,
        strictLangOnly: false,
        excludeLang: reqLang,
        bypassCache: true,
        timeoutMs: 7500,
        forceRepelis: opts && opts.forceRepelis
      }).then(url => [url]);
    });
  };

  // Si Poseidon ya se agotó/enfrió en todos sus nodos conocidos, ir directo a CuevanaS3 / RepelisPlus sin perder tiempo re-raspando.
  if ((canTryCuevana || canTryRepelis) && (prevHostWasCooled || item._poseidonRefreshTried) && !hasUncooledPoseidon()) {
    recordTrace('↻ Poseidon enfriado → directo a respaldo nativo', traceLabel);
    const cooledP = canTryCuevana
      ? tryCuevanaStrictFirst(preferredLang || 'latino').catch(() => (canTryRepelis ? tryRepelisStrictFirst(preferredLang || 'latino') : Promise.reject(new Error('Sin respaldo'))))
      : tryRepelisStrictFirst(preferredLang || 'latino');
    return cooledP.catch(err => {
      if (item._poseidonRefreshTried) throw err;
      return tryPoseidonLiveRefresh();
    });
  }

  return tryPoseidonLiveRefresh().catch(err => {
    if (canTryCuevana) {
      return tryCuevanaStrictFirst(preferredLang || 'latino').catch(() => (canTryRepelis ? tryRepelisStrictFirst(preferredLang || 'latino') : Promise.reject(err)));
    }
    if (!canTryRepelis) throw err;
    return tryRepelisStrictFirst(preferredLang || 'latino');
  });
}
