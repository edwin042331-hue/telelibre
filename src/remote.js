// Datos que publica el propio proyecto en GitHub Pages (CORS abierto):
// - verified.json: canales que respondieron en la revisión nocturna.
// - version.json: última versión publicada, para avisar en la TV que hay actualización.
import { getText } from './net.js';
import { load, save } from './store.js';
import { setVerified } from './smart.js';

const PAGES = 'https://edwin042331-hue.github.io/telelibre/';
const VERIFIED_TTL = 12 * 60 * 60 * 1000;

// En la versión web es el mismo sitio; en las apps de TV (file://) se usa la dirección completa.
function base() {
  const l = typeof window !== 'undefined' && window.location;
  return l && l.protocol === 'https:' && l.hostname.indexOf('github.io') >= 0 ? l.href.replace(/[^/]*$/, '') : PAGES;
}

export function loadVerified() {
  const cached = load('verified', null);
  if (cached) setVerified(cached.keys);
  if (cached && Date.now() - cached.at < VERIFIED_TTL) return Promise.resolve(true);
  return getText(base() + 'verified.json', 20000).then(text => {
    const data = JSON.parse(text);
    setVerified(data.keys);
    save('verified', { at: Date.now(), t: data.t, keys: data.keys });
    return true;
  }).catch(() => !!cached);
}

// "0.10.0" > "0.9.3"
export function isNewer(remote, local) {
  const a = String(remote).split('.').map(n => parseInt(n, 10) || 0);
  const b = String(local).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

// Determina si hay una actualización disponible por versión semántica o número de compilación (build).
export function isUpdateAvailable(remote, currentVersion, currentBuild) {
  if (!remote) return false;
  const rVer = typeof remote === 'string' ? remote : remote.version;
  const rBuild = typeof remote === 'object' ? Number(remote.build || 0) : 0;
  if (rVer && isNewer(rVer, currentVersion)) return true;
  const lBuild = Number(currentBuild || 0);
  return lBuild > 0 && rBuild > lBuild;
}

// Devuelve la versión nueva o null.
export function checkUpdate(current, currentBuild, opts) {
  return getText(base() + 'version.json?t=' + Date.now(), 15000).then(text => {
    const data = JSON.parse(text);
    if (!isUpdateAvailable(data, current, currentBuild)) return null;
    const v = data.version || current;
    return isNewer(v, current) ? v : (v + ' (build ' + data.build + ')');
  }).catch(err => {
    if (opts && opts.throwOnError) throw err;
    return null;
  });
}

const OTA_KEY = 'telelibre:ota';
const OTA_FAILS_KEY = 'telelibre:ota:fails';
const OTA_UPDATED_KEY = 'telelibre:ota:justUpdated';

export function validateOtaEntry(entry) {
  return typeof entry === 'string' && /^assets\/index-legacy-[A-Za-z0-9_-]+\.js$/.test(entry);
}

function toUtf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  const bin = unescape(encodeURIComponent(text));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr(v, n) {
  return (v >>> n) | (v << (32 - n));
}

export function sha256Fallback(text) {
  const msg = toUtf8Bytes(text);
  const len = msg.length;
  const bitLenHi = Math.floor((len * 8) / 4294967296) >>> 0;
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[len] = 0x80;
  padded[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
  padded[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
  padded[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
  padded[paddedLen - 5] = bitLenHi & 0xff;
  padded[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
  padded[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
  padded[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
  padded[paddedLen - 1] = bitLenLo & 0xff;

  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const w = new Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  let hex = '';
  for (let i = 0; i < 8; i++) hex += ('00000000' + h[i].toString(16)).slice(-8);
  return hex;
}

function sha256Hex(text) {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (!c || !c.subtle || typeof c.subtle.digest !== 'function') return Promise.resolve(sha256Fallback(text));
  try {
    return c.subtle.digest('SHA-256', toUtf8Bytes(text)).then(buf => {
      const bytes = new Uint8Array(buf);
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
      return hex;
    }, () => sha256Fallback(text));
  } catch (e) {
    return Promise.resolve(sha256Fallback(text));
  }
}

const OTA_CACHE_RE = /^telelibre:(cache:|vod:|pluto:series|epg:|verified|diag|trace|net)/;
function setOtaStorageSafe(key, value) {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      let victim = '';
      let maxLen = -1;
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (OTA_CACHE_RE.test(k)) {
            const len = (localStorage.getItem(k) || '').length;
            if (len > maxLen) { maxLen = len; victim = k; }
          }
        }
        if (!victim) throw e;
        localStorage.removeItem(victim);
      } catch (err) {
        throw e;
      }
    }
  }
  throw new Error('Sin espacio en memoria para guardar la actualización');
}

export function clearOtaUpdate() {
  try {
    localStorage.removeItem(OTA_KEY);
    localStorage.removeItem(OTA_FAILS_KEY);
    localStorage.removeItem(OTA_UPDATED_KEY);
  } catch (e) { /* sin almacenamiento */ }
}

function extractEntryFromSite(rootUrl) {
  return getText(rootUrl + 'assets/boot-legacy.js?t=' + Date.now(), 12000).catch(() => '').then(bootText => {
    const m1 = bootText && bootText.match(/assets\/index-legacy-[A-Za-z0-9_-]+\.js/);
    if (m1) return m1[0];
    return getText(rootUrl + 'index.html?t=' + Date.now(), 12000).then(html => {
      const m2 = html && html.match(/assets\/index-legacy-[A-Za-z0-9_-]+\.js/);
      return m2 ? m2[0] : '';
    });
  });
}

export function downloadAndStageOta(currentVersion, currentBuild) {
  const rootUrl = base();
  return getText(rootUrl + 'version.json?t=' + Date.now(), 15000).then(raw => {
    const data = JSON.parse(raw);
    if (data && data.version && currentVersion && !isUpdateAvailable(data, currentVersion, currentBuild)) {
      throw new Error('Ya tienes la última versión (' + currentVersion + ')');
    }
    const entryPromise = validateOtaEntry(data && data.entry)
      ? Promise.resolve(data.entry)
      : extractEntryFromSite(rootUrl);
    return entryPromise.then(entry => {
      if (!validateOtaEntry(entry)) throw new Error('Paquete de actualización inválido');
      return getText(rootUrl + entry + '?t=' + Date.now(), 25000).then(jsText => {
        if (!jsText || jsText.length <= 50000 || jsText.replace(/^\s+/, '').charAt(0) === '<') {
          throw new Error('Archivo descargado incompleto o inválido');
        }
        const expectedSha = data && typeof data.entrySha256 === 'string' ? data.entrySha256.toLowerCase() : '';
        return sha256Hex(jsText).then(actualSha => {
          if (expectedSha && actualSha && actualSha.toLowerCase() !== expectedSha) {
            throw new Error('La verificación de integridad falló');
          }
          const payload = {
            version: (data && data.version) || currentVersion || '',
            build: Number((data && data.build) || 0),
            entry: entry,
            sha256: expectedSha,
            appliedAt: Date.now()
          };
          setOtaStorageSafe(OTA_KEY, JSON.stringify(payload));
          setOtaStorageSafe(OTA_FAILS_KEY, '0');
          setOtaStorageSafe(OTA_UPDATED_KEY, '1');
          return { version: payload.version, build: payload.build, entry: payload.entry };
        });
      });
    });
  });
}
