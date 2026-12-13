// Resolutores de streams de video (Vidara, StreamWish, Doodstream, etc.).
// Diseñado con XHR para máxima compatibilidad con webOS 3 / Tizen 3 (Chromium 38-47).

const cache = {};
const HOST_COOLDOWN_MS = 3 * 60 * 1000;
const hostFailUntil = {};
const providerFailUntil = {};

export function resetResolverHealth() {
  Object.keys(hostFailUntil).forEach(k => { delete hostFailUntil[k]; });
  Object.keys(providerFailUntil).forEach(k => { delete providerFailUntil[k]; });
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

function isHostCooled(url) {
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
  if (t.indexOf('streamwish') >= 0 || t.indexOf('cdnwish') >= 0 || t.indexOf('hlswish') >= 0) return 'streamwish';
  return '';
}

function isProviderCooled(c) {
  const p = (c === 'vidhide' || c === 'vidara' || c === 'streamwish') ? c : providerOf(c);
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

function normTitle(s) {
  return String(s || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/[^a-z0-9]+/g, ' ').trim();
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

function requestGetText(url, timeoutMs) {
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    return fetch(url, { signal: AbortSignal.timeout(timeoutMs || 8000) }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }
  return new Promise((resolve, reject) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = timeoutMs || 8000;
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 400) {
          resolve(xhr.responseText);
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

  const base = url.substring(0, url.lastIndexOf('/') + 1);
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs || 2500) })
    .then(r => r.ok ? r.text() : '')
    .then(txt => {
      if (!txt || typeof txt !== 'string') return false;
      const subline = txt.split('\n').find(l => l.indexOf('.m3u8') >= 0);
      if (!subline) return true;
      return fetch(base + subline.trim(), { signal: AbortSignal.timeout(timeoutMs || 2500) })
        .then(sr => sr.ok ? sr.text() : '')
        .then(subtxt => {
          if (!subtxt) return false;
          const segline = subtxt.split('\n').find(l => l && l.charAt(0) !== '#');
          if (!segline) return true;
          return fetch(base + segline.trim(), { signal: AbortSignal.timeout(timeoutMs || 2500) })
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

/** Resuelve stream de Vidara (HLS .m3u8 maestro) validando que el CDN esté sano */
export function resolveVidara(filecode, timeoutMs) {
  const now = Date.now();
  if (cache[filecode] && cache[filecode].expiresAt > now) {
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

function selectBestPackedUrls(unpacked, mirrorOrigin) {
  const cands = extractPackedHlsCandidates(unpacked, mirrorOrigin);
  if (!cands.primary) return Promise.resolve([]);
  if (!cands.fallback && !cands.hasAltMarker) return Promise.resolve([cands.primary]);
  if (cands.fallback && isHostCooled(cands.primary)) {
    altStreamMap[cands.fallback] = cands.primary;
    return Promise.resolve([cands.fallback, cands.primary]);
  }
  return probeHlsMaster(cands.primary, 3800).then(ok => {
    if (ok) {
      if (cands.fallback) {
        altStreamMap[cands.primary] = cands.fallback;
        return [cands.primary, cands.fallback];
      }
      return [cands.primary];
    }
    if (cands.fallback) {
      altStreamMap[cands.fallback] = cands.primary;
      return [cands.fallback, cands.primary];
    }
    // hls2 devolvió 502/timeout y no hay hls4: rechazar este locker para pasar al siguiente servidor.
    return [];
  });
}

/** Resuelve stream de StreamWish (HLS .m3u8 desempaquetado vía espejos activos, con failover hls4) */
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
  if (cached && cached.expiresAt > now) {
    if (cached.altUrl) altStreamMap[cached.streamUrl] = cached.altUrl;
    return Promise.resolve(cached.streamUrl);
  }

  const orderedMirrors = orderMirrorsByHealth([
    'https://cdnwish.com/e/' + encodeURIComponent(code),
    'https://embedwish.com/e/' + encodeURIComponent(code),
    'https://hlswish.com/e/' + encodeURIComponent(code)
  ]);
  let sawNetTimeout = false;

  function tryMirror(index) {
    if (index >= orderedMirrors.length) {
      return Promise.reject(new Error('StreamWish: no se pudo resolver el stream'));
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
        const gone = new Error('StreamWish: archivo no disponible o expirado');
        gone._fileGone = true;
        throw gone;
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
      if (err && (err._fileGone || err._deadStream)) throw err;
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
  if (cached && cached.expiresAt > now) {
    if (cached.altUrl) altStreamMap[cached.streamUrl] = cached.altUrl;
    return Promise.resolve(cached.streamUrl);
  }

  const mirrors = [
    'https://vidhidepre.com/v/' + code,
    'https://callistanise.com/v/' + code,
    'https://filelions.to/v/' + code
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
      if (err && (err._fileGone || err._deadStream)) throw err;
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
    if (target.url) return resolveSingleDescriptor(target.url, timeoutMs);
  }
  if (typeof target === 'string') {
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

function normalizePoseidonLang(lk) {
  const clean = String(lk || '').toLowerCase();
  if (clean === 'spanish') return 'castellano';
  if (clean === 'subtitulado') return 'english';
  return clean;
}

function isHdQualityTag(q) {
  const clean = String(q || '').trim().toUpperCase();
  return !!clean && clean.indexOf('CAM') < 0 && !/(?:^|\b)TS(?:\b|$)|TELESYNC/.test(clean) && /(?:HD|FHD|1080|720|4K|WEB|BLURAY)/.test(clean);
}

function isCamQualityTag(q) {
  const clean = String(q || '').trim().toUpperCase();
  return !!clean && /(?:CAM|(?:^|\b)TS(?:\b|$)|TELESYNC|HDCAM|CAMRIP)/.test(clean);
}

/** Calcula la calidad real (HD vs CAM) a partir de los servidores disponibles, corrigiendo falsos HD */
export function deriveQualityFromServers(servers, fallback) {
  let hasServerQualities = false;
  let hasHd = false;
  let hasNonCam = false;
  let hasCam = false;

  if (servers && typeof servers === 'object') {
    Object.keys(servers).forEach(k => {
      const list = servers[k];
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const q = s && typeof s === 'object' ? String(s.quality || '').trim().toUpperCase() : '';
        if (!q) continue;
        hasServerQualities = true;
        if (isHdQualityTag(q)) {
          hasHd = true;
          hasNonCam = true;
        } else if (isCamQualityTag(q)) {
          hasCam = true;
        } else {
          hasNonCam = true;
        }
      }
    });
  }

  if (hasHd) return 'HD';
  if (hasServerQualities && hasCam && !hasNonCam) return 'CAM';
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
      let hasCam = false;
      let totalServers = 0;
      let directCount = 0;

      for (let i = 0; i < langKeys.length; i++) {
        const lk = langKeys[i];
        const list = vids[lk];
        if (!Array.isArray(list) || !list.length) continue;
        const norm = normalizePoseidonLang(lk);
        if (languages.indexOf(norm) < 0) languages.push(norm);
        if (!byLang[norm]) byLang[norm] = { total: 0, direct: 0, hasHd: false };
        for (let j = 0; j < list.length; j++) {
          const entry = list[j] || {};
          const locker = String(entry.cyberlocker || 'externo').toLowerCase();
          const q = String(entry.quality || '');
          const isHd = /(?:HD|1080|720|4K)/i.test(q) && !/CAM/i.test(q);
          if (isHd) hasHd = true;
          else if (/CAM|\bTS\b/i.test(q)) hasCam = true;
          totalServers++;
          byLang[norm].total++;
          if (isHd) byLang[norm].hasHd = true;
          if (isDirectCyberlockerName(locker)) {
            directCount++;
            byLang[norm].direct++;
          } else if (blockedLockers.indexOf(locker) < 0) {
            blockedLockers.push(locker);
          }
        }
      }
      return {
        languages,
        quality: hasHd ? 'HD' : (hasCam ? 'CAM' : ''),
        hasHd,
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
      hasHd: h.hasHd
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
  const req = requestGetText(url, timeoutMs || 5000).then(html => {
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
      const priority = { vidhide: 0, vidara: 1, streamwish: 2, voesx: 3, doodstream: 4 };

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
            extractPromises.push(
              requestGetText(s.result, 4000).then(pHtml => {
                const pMatch = pHtml && pHtml.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/);
                const embed = pMatch ? pMatch[1] : null;
                if (!embed) return;
                if (isVidHideHost(embed)) {
                  const code = extractVidHideCode(embed);
                  servers[normLang].push({ type: 'vidhide', code: code, url: embed, cyberlocker: 'vidhide', quality: s.quality || 'HD' });
                } else if (embed.indexOf('vidara.to/e/') >= 0) {
                  servers[normLang].push({ type: 'vidara', code: embed.split('/e/')[1], url: embed, cyberlocker: 'vidara', quality: s.quality || 'HD' });
                } else if (embed.indexOf('streamwish') >= 0 || embed.indexOf('strwish') >= 0 || embed.indexOf('wish') >= 0) {
                  const parts = embed.split('/e/');
                  servers[normLang].push({ type: 'streamwish', code: parts[1] || '', url: embed, cyberlocker: 'streamwish', quality: s.quality || 'HD' });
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
    if (server.indexOf('vidhide:') === 0 || server.indexOf('vidara:') === 0 || server.indexOf('streamwish:') === 0) return true;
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
  const id = isVidHideHost(t + ' ' + (c.url || ''))
    ? (extractVidHideCode(c.code || c.url) || c.url || '')
    : (c.code || c.filecode || c.url || '');
  return (t || 'srv') + ':' + id;
}

function serverSortScore(c) {
  const t = typeof c === 'object'
    ? ((c.type || '') + ' ' + (c.cyberlocker || '') + ' ' + (c.url || '')).toLowerCase()
    : (typeof c === 'string' ? c.toLowerCase() : '');
  if (isVidHideHost(t)) return 0;
  if (t.indexOf('vidara') >= 0) return 1;
  if (t.indexOf('streamwish') >= 0) return 2;
  if (t.indexOf('voe') >= 0) return 3;
  if (t.indexOf('dood') >= 0) return 4;
  return 5;
}

function isCamCandidate(c) {
  return !!(typeof c === 'object' && isCamQualityTag(c && c.quality));
}

function sortServerCandidates(list) {
  return list.slice().sort((a, b) => {
    const resDiff = (isResolvableServer(a) ? 0 : 1) - (isResolvableServer(b) ? 0 : 1);
    if (resDiff) return resDiff;
    const camA = isCamCandidate(a) ? 1 : 0;
    const camB = isCamCandidate(b) ? 1 : 0;
    if (camA !== camB) return camA - camB;
    const coolA = isProviderCooled(a) ? 1 : 0;
    const coolB = isProviderCooled(b) ? 1 : 0;
    if (coolA !== coolB) return coolA - coolB;
    return serverSortScore(a) - serverSortScore(b);
  });
}

function collectLangBucket(sMap, normLang) {
  const keys = normLang === 'castellano' ? ['castellano', 'spanish']
    : (normLang === 'english' ? ['english', 'subtitulado'] : [normLang]);
  let combined = [];
  for (let i = 0; i < keys.length; i++) {
    const arr = sMap[keys[i]];
    if (Array.isArray(arr) && arr.length > 0) combined = combined.concat(arr);
  }
  return sortServerCandidates(combined);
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
  const hedgeMs = (opts && typeof opts.hedgeMs === 'number') ? opts.hedgeMs : 2000;

  const rawSlug = typeof movieOrServers === 'object' ? (movieOrServers.slug || '') : '';
  const needsLiveFetch = typeof movieOrServers === 'object' && rawSlug &&
    (!movieOrServers.servers || Object.keys(movieOrServers.servers).length === 0);

  const getServersPromise = needsLiveFetch
    ? fetchLiveServers(rawSlug, 5000).then(fetched => {
        if (fetched && Object.keys(fetched).length > 0) {
          movieOrServers.servers = fetched;
          syncItemMetaFromServers(movieOrServers, fetched);
        }
        return movieOrServers.servers;
      })
    : Promise.resolve(movieOrServers.servers || (movieOrServers.latino || movieOrServers.castellano || movieOrServers.spanish || movieOrServers.english || movieOrServers.subtitulado ? movieOrServers : null));

  return getServersPromise.then(serversMap => {
    const order = strictLangOrder(preferredLang || 'latino');
    const triedKeys = {};
    const failNotes = [];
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
      const candidates = collectLangBucket(sMap, normLang).filter(c => {
        if (!isResolvableServer(c)) return false;
        const dk = descriptorKey(c);
        return !dk || !triedKeys[dk];
      });
      if (!candidates.length) {
        return Promise.reject(new Error('Sin servidores para ' + normLang));
      }

      const failedInBucket = {};

      function runCandidate(i) {
        const candidate = candidates[i];
        const dk = descriptorKey(candidate);
        if (dk) triedKeys[dk] = true;
        return resolveSingleDescriptor(candidate, timeoutMs).then(
          url => ({ idx: i, url }),
          err => {
            if (dk) failedInBucket[dk] = true;
            recordFailNote(candidate, err);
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
        if (typeof movieOrServers === 'object') {
          const winner = candidates[primaryIndex];
          movieOrServers._lastError = '';
          movieOrServers._actualLang = normLang;
          movieOrServers._actualQuality = (winner && typeof winner === 'object' && winner.quality)
            ? String(winner.quality).toUpperCase()
            : (movieOrServers.quality || '');
        }
        const out = [primaryUrl];
        const packedAlt = altStreamMap[primaryUrl];
        if (packedAlt && out.indexOf(packedAlt) < 0) out.push(packedAlt);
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
        if (!needOtherProvider && (normLang === 'latino' || normLang === 'castellano')) {
          const otherSpanish = normLang === 'latino' ? 'castellano' : 'latino';
          const spList = collectLangBucket(sMap, otherSpanish).filter(c => isResolvableServer(c) && !isProviderCooled(c) && sameTierOrOk(c));
          if (spList.length > 0) altCandidates.push(spList[0]);
        }
        if (!canUsePartner && !altCandidates.length) return out;

        let altP = canUsePartner
          ? winnerRes.partnerPromise.then(u => { if (u) return u; throw new Error('Sin respaldo en par'); })
          : Promise.reject(new Error('Sin alt'));
        altCandidates.forEach(cand => {
          altP = altP.catch(() => resolveSingleDescriptor(cand, 2600));
        });
        const altWaitMs = isProxyStreamUrl(primaryUrl)
          ? 2600
          : (winnerRes.partnerPromise ? 20 : 2200);
        let capTimer = null;
        const timeoutP = new Promise(resolve => {
          capTimer = setTimeout(() => resolve(''), altWaitMs);
        });
        return Promise.race([
          altP.then(altUrl => {
            if (capTimer) { clearTimeout(capTimer); capTimer = null; }
            return altUrl;
          }).catch(() => {
            if (capTimer) { clearTimeout(capTimer); capTimer = null; }
            return '';
          }),
          timeoutP
        ]).then(altUrl => {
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

    // Etapa 1: intentar estrictamente el idioma principal solicitado en el mapa actual.
    return resolveBucket(activeMap, order[0], 6500, true).catch(() => {
      // Etapa 2: refrescar servidores en vivo para recuperar el idioma principal antes de degradar de idioma.
      if (!needsLiveFetch && typeof movieOrServers === 'object' &&
        !(movieOrServers._liveCheckedAt && Date.now() - movieOrServers._liveCheckedAt < 60000) &&
        (rawSlug || movieOrServers.name || movieOrServers.seriesName)) {
        const slugPromise = rawSlug ? Promise.resolve(rawSlug) : findSlugLive(movieOrServers, 4500);
        return slugPromise.then(slug => {
          if (!slug) throw new Error('Sin slug para reintento');
          return fetchLiveServers(slug, 5000).then(fresh => {
            if (fresh && Object.keys(fresh).length > 0) {
              movieOrServers.servers = fresh;
              syncItemMetaFromServers(movieOrServers, fresh);
              activeMap = fresh;
              return resolveBucket(activeMap, order[0], 6500, true);
            }
            throw new Error('Servidores frescos vacíos');
          });
        });
      }
      throw new Error('Sin refresco en vivo disponible');
    }).catch(() => {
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
      const direct = movieOrServers.stream || movieOrServers.url;
      if (direct) return resolveSingleDescriptor(direct, 4500).then(u => {
        if (typeof movieOrServers === 'object') {
          movieOrServers._lastError = '';
          if (!movieOrServers._actualLang) {
            movieOrServers._actualLang = (Array.isArray(movieOrServers.languages) && movieOrServers.languages[0]) || order[0];
          }
        }
        const out = [u];
        const alt = altStreamMap[u];
        if (alt && out.indexOf(alt) < 0) out.push(alt);
        return out;
      });
      if (typeof movieOrServers === 'object') {
        const map = movieOrServers.servers && typeof movieOrServers.servers === 'object' ? movieOrServers.servers : {};
        const entries = Object.keys(map).reduce((acc, k) => acc.concat(Array.isArray(map[k]) ? map[k] : []), []);
        const resolvable = entries.some(isResolvableServer);
        movieOrServers._lastError = entries.length > 0 && !resolvable
          ? 'El proveedor solo tiene enlaces protegidos externos que no abren directo en TV'
          : (entries.length > 0
            ? (failNotes.length
              ? 'En el proveedor no hay enlaces activos ahora (' + failNotes.slice(0, 2).join(' · ') + ')'
              : 'Los servidores directos del proveedor no respondieron (caídos o error 502)')
            : 'Sin enlaces de video disponibles en el proveedor ahora');
      }
      return Promise.reject(new Error('Ningún servidor respondió'));
    });
  });
}

export function resolvePoseidon(movieOrServers, preferredLang) {
  return resolvePoseidonUrls(movieOrServers, preferredLang).then(urls => urls[0]);
}

// Tras un fallo real del reproductor, obtener tokens nuevos aunque el código del locker sea el mismo.
export function refreshPoseidonUrls(item, preferredLang) {
  if (!item || (!item.slug && !item.name && !item.seriesName)) return Promise.reject(new Error('Sin ruta para recuperar el video'));
  const slugPromise = item.slug ? Promise.resolve(item.slug) : findSlugLive(item, 4500);
  return slugPromise.then(slug => {
    if (!slug) throw new Error('Sin ruta para recuperar el video');
    return fetchLiveServers(slug, 5000);
  }).then(fresh => {
    const hasServers = fresh && Object.keys(fresh).some(lang => Array.isArray(fresh[lang]) && fresh[lang].length);
    if (!hasServers) throw new Error('Sin servidores nuevos');
    const old = item.servers || {};
    Object.keys(old).forEach(lang => {
      (old[lang] || []).forEach(server => {
        if (!server || typeof server !== 'object') return;
        const kind = server.type || server.cyberlocker;
        const code = server.code || server.filecode;
        if (!code) return;
        if (kind === 'vidhide' || isVidHideHost(server.url)) delete cache['vh_' + extractVidHideCode(code)];
        else if (kind === 'vidara') delete cache[code];
        else if (kind === 'streamwish') { delete cache[code]; delete cache['sw_' + code]; }
      });
    });
    const box = { servers: fresh };
    return resolvePoseidonUrls(box, preferredLang).then(urls => {
      item.servers = fresh;
      if (box._actualLang) item._actualLang = box._actualLang;
      if (box._actualQuality) item._actualQuality = box._actualQuality;
      syncItemMetaFromServers(item, fresh);
      return urls;
    });
  });
}
