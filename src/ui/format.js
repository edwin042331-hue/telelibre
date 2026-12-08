import { countryName, categoryLabel } from '../catalog.js';
import { genreLabel } from '../vod.js';

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

export function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
}

export function formatDuration(sec) {
  const m = Math.round((sec || 0) / 60);
  if (!m) return '';
  return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
}

// 12 horas, como se usa en RD: "9:05 p. m."
export function formatClock(d) {
  const h = d.getHours();
  return (h % 12 || 12) + ':' + pad(d.getMinutes()) + (h < 12 ? ' a. m.' : ' p. m.');
}

export function ratingLabel(rating) {
  const n = Number(rating);
  return isFinite(n) && n > 0 && n <= 10 ? '★ ' + n.toFixed(1).replace('.', ',') : '';
}

export function formatAudioLabel(lang, short) {
  const l = String(lang || '').toLowerCase();
  if (!l) return '';
  if (l === 'latino') return short ? 'Latino' : 'Audio: Latino';
  if (l === 'castellano' || l === 'spanish') return short ? 'Castellano' : 'Audio: Castellano';
  if (l === 'english' || l === 'subtitulado') return short ? 'Subtitulado (Inglés)' : 'Audio: Inglés (Subtitulado)';
  const cap = l.charAt(0).toUpperCase() + l.slice(1);
  return short ? cap : 'Audio: ' + cap;
}

export function formatLanguagesSummary(langs) {
  if (!Array.isArray(langs) || !langs.length) return '';
  const seen = {};
  const list = [];
  langs.forEach(raw => {
    const l = String(raw || '').toLowerCase();
    const norm = l === 'spanish' ? 'castellano' : (l === 'subtitulado' ? 'english' : l);
    if (norm && !seen[norm]) { seen[norm] = true; list.push(norm); }
  });
  if (!list.length) return '';
  const order = ['latino', 'castellano', 'english'];
  list.sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  if (list.length === 1 && list[0] === 'english') return 'Subtitulado (Inglés)';
  return list.map(l => {
    if (l === 'latino') return 'Latino';
    if (l === 'castellano') return 'Castellano';
    if (l === 'english') return 'Subtitulado';
    return formatAudioLabel(l, true);
  }).join(' · ');
}

// Etiquetas cortas que se muestran como "chips" en el panel superior y en el detalle.
export function itemTags(item) {
  if (item.type === 'series') {
    const sCount = Array.isArray(item.seasons) ? item.seasons.length : (item.seasons || 0);
    const srcTag = item.src === 'poseidon' ? 'Películas Edwin' : item.src === 'tmdb' ? 'TMDB · ficha informativa' : 'Pluto TV';
    return [item.year, ratingLabel(item.rating), item.genre, sCount ? sCount + (sCount === 1 ? ' temporada' : ' temporadas') : '', srcTag].filter(Boolean).map(String);
  }
  if (item.type === 'episode') {
    const audioTag = item._actualLang ? formatAudioLabel(item._actualLang, false) : formatLanguagesSummary(item.languages);
    return ['T' + item.season + ':E' + item.number, item.title, item.quality ? item.quality.toUpperCase() : '', formatDuration(item.runtime), audioTag].filter(Boolean).map(String);
  }
  if (item.type === 'movie') {
    const base = [item.year, ratingLabel(item.rating), item.quality ? item.quality.toUpperCase() : '', formatDuration(item.runtime)].concat((item.genres || []).slice(0, 3).map(genreLabel));
    if (item.src === 'poseidon') {
      return base.concat([formatLanguagesSummary(item.languages)]).filter(Boolean).map(String);
    }
    return base
      .concat(item.subs ? ['Subtitulada'] : []).concat(item.lang === 'en' ? ['Inglés'] : [])
      .concat(item.src === 'tmdb' ? ['TMDB · ficha informativa'] : []).filter(Boolean).map(String);
  }
  return [countryName(item.country)].concat(item.cats.filter(c => c !== 'other').slice(0, 2).map(categoryLabel))
    .concat(item.quality ? [item.quality.toUpperCase()] : []).concat(item.not247 ? ['No 24/7'] : []).filter(Boolean).map(String);
}
