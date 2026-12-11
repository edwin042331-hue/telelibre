// Parser de listas M3U extendidas, en el formato que publican iptv-org y Free-TV.
// Sin dependencias del DOM: se usa igual en la TV, en el navegador y en los tests de Node.
import { inTurns, detach } from './turns.js';

const ATTR_RE = /([\w-]+)="([^"]*)"/g;
// Letras en círculo que usa Free-TV como marcas: Ⓖ geo-bloqueado, Ⓢ SD, Ⓨ YouTube, Ⓣ Twitch.
const CIRCLED_RE = /[Ⓐ-ⓩ]/g;
const GEO_MARK = 'Ⓖ';

export function parseM3U(text) {
  const out = [];
  readM3U(text, e => out.push(e))(Infinity);
  return out;
}

// Para leer una lista por ratos: cada llamada a la función que devuelve avanza hasta n líneas y dice si ya terminó.
export function readM3U(text, onEntry) {
  const src = String(text || '');
  let pos = 0;
  let cur = null;
  return function (n) {
    for (; n > 0 && pos < src.length; n--) {
      let end = src.indexOf('\n', pos);
      if (end < 0) end = src.length;
      const line = src.slice(pos, end).trim();
      pos = end + 1;
      if (!line) continue;
      if (line.charAt(0) === '#') {
        if (line.indexOf('#EXTINF') === 0) cur = parseExtinf(line);
        else if (cur && line.indexOf('#EXTVLCOPT:') === 0) parseVlcOpt(cur, line.slice(11));
      } else if (cur) {
        cur.url = line;
        onEntry(cur);
        cur = null;
      }
    }
    return pos >= src.length;
  };
}

// Lee una lista por turnos. make(entrada, posición) arma cada elemento, o null para saltarlo.
export function readList(text, make) {
  const out = [];
  let batch = [];
  let i = 0;
  const step = readM3U(text, e => {
    const item = make(e, i++);
    if (item) batch.push(item);
  });
  return inTurns(() => {
    const done = step(40);
    if (batch.length) detach(batch).forEach(x => out.push(x));
    batch = [];
    return done;
  }).then(() => {
    // El motor guarda el último texto en que buscó algo: sin esto se quedaba con la lista entera.
    /^/.test('');
    return out;
  });
}

// Los atributos pueden traer comas dentro de comillas; el nombre empieza en la primera coma fuera de ellas.
function nameComma(line) {
  let from = 0;
  for (;;) {
    const comma = line.indexOf(',', from);
    const open = line.indexOf('"', from);
    if (comma < 0 || open < 0 || comma < open) return comma;
    const close = line.indexOf('"', open + 1);
    if (close < 0) return -1;
    from = close + 1;
  }
}

export function parseExtinf(line) {
  const comma = nameComma(line);
  const head = comma >= 0 ? line.slice(0, comma) : line;
  const rawName = comma >= 0 ? line.slice(comma + 1).trim() : '';

  const attrs = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(head))) attrs[m[1].toLowerCase()] = m[2];

  const info = cleanName(rawName || attrs['tvg-name'] || '');
  return {
    name: info.name,
    logo: attrs['tvg-logo'] || '',
    tvgId: attrs['tvg-id'] || '',
    country: (attrs['tvg-country'] || '').toLowerCase(),
    groups: splitGroups(attrs['group-title']),
    quality: info.quality,
    geo: info.geo,
    not247: info.not247,
    referrer: attrs['http-referrer'] || '',
    userAgent: attrs['http-user-agent'] || '',
    url: ''
  };
}

function parseVlcOpt(entry, opt) {
  const m = /^http-(referrer|user-agent)=(.*)$/i.exec(opt);
  if (!m) return;
  if (m[1].toLowerCase() === 'referrer') entry.referrer = m[2];
  else entry.userAgent = m[2];
}

function splitGroups(value) {
  return (value || '').split(';').map(s => s.trim()).filter(Boolean);
}

// "Canal 4 (1080p) [Geo-blocked]" -> { name: "Canal 4", quality: "1080p", geo: true }
export function cleanName(raw) {
  let quality = '';
  let geo = raw.indexOf(GEO_MARK) >= 0;
  let not247 = false;
  let name = raw;
  if (name.indexOf('(') >= 0) name = name.replace(/\((\d{3,4}p)\)/i, (_, q) => { quality = q.toLowerCase(); return ''; });
  if (name.indexOf('[') >= 0) {
    name = name.replace(/\[([^\]]*)\]/g, (_, tag) => {
      const t = tag.toLowerCase();
      if (t.indexOf('geo') >= 0) geo = true;
      if (t.indexOf('24/7') >= 0) not247 = true;
      return '';
    });
  }
  name = name
    .replace(CIRCLED_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { name, quality, geo, not247 };
}
