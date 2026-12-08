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
  }, () => !!cached);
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
export function checkUpdate(current, currentBuild) {
  return getText(base() + 'version.json?t=' + Date.now(), 15000).then(text => {
    const data = JSON.parse(text);
    if (!isUpdateAvailable(data, current, currentBuild)) return null;
    const v = data.version || current;
    return isNewer(v, current) ? v : (v + ' (build ' + data.build + ')');
  }, () => null);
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

function sha256Hex(text) {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (!c || !c.subtle || typeof c.subtle.digest !== 'function') return Promise.resolve(null);
  try {
    return c.subtle.digest('SHA-256', toUtf8Bytes(text)).then(buf => {
      const bytes = new Uint8Array(buf);
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
      return hex;
    }, () => null);
  } catch (e) {
    return Promise.resolve(null);
  }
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
          localStorage.setItem(OTA_KEY, JSON.stringify(payload));
          localStorage.setItem(OTA_FAILS_KEY, '0');
          localStorage.setItem(OTA_UPDATED_KEY, '1');
          return { version: payload.version, build: payload.build, entry: payload.entry };
        });
      });
    });
  });
}
