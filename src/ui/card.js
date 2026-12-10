// Tarjetas: canal en vivo (16:9 con logo) y película (póster 2:3 con barra de progreso).
import { h } from './dom.js';
import { icon } from './icons.js';
import { isFavorite, getProgress } from '../store.js';
import { nowNext } from '../epg.js';
import { ratingLabel, formatTime } from './format.js';
import { hasDirectPoseidonServer } from '../poseidon.js';

function hash(str) {
  let x = 5381;
  for (let i = 0; i < str.length; i++) x = ((x << 5) + x + str.charCodeAt(i)) | 0;
  return Math.abs(x);
}

// Color de fondo estable por canal, para que el logo no flote sobre gris plano.
export function tintFor(key) {
  return 'hsl(' + (hash(key) % 360) + ', 32%, 20%)';
}

function initials(name) {
  const words = name.replace(/[^\w\sáéíóúñ]/gi, '').split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : name.slice(0, 2)).toUpperCase();
}

// La imagen se carga después (data-src) para no pedir mil logos al abrir la app.
function lazyImage(src, holder) {
  const img = h('img', { 'data-src': src, alt: '' });
  img.decoding = 'async';
  img.onerror = () => holder.classList.remove('has-img');
  img.onload = () => holder.classList.add('img-ready');
  return img;
}

function qualityBadge(q) {
  const n = parseInt(q, 10) || 0;
  if (n >= 2160) return '4K';
  if (n >= 1080) return 'FHD';
  if (n >= 720) return 'HD';
  return '';
}

export function liveCard(ch) {
  const tile = h('div', { class: 'tile' + (ch.logo ? ' has-img' : ''), style: 'background-color:' + tintFor(ch.key) }, [
    h('span', { class: 'initials', text: initials(ch.name) })
  ]);
  if (ch.logo) tile.appendChild(lazyImage(ch.logo, tile));
  const badge = qualityBadge(ch.quality);
  if (badge) tile.appendChild(h('span', { class: 'badge', text: badge }));
  tile.appendChild(h('span', { class: 'live-dot', text: 'EN VIVO' }));
  if (isFavorite(ch.key)) tile.appendChild(icon('star', 'fav-mark'));
  const np = nowNext(ch);
  const card = h('div', { class: 'card live focusable', 'data-key': ch.key }, [
    tile,
    h('div', { class: 'card-name', text: ch.name }),
    np ? h('div', { class: 'card-meta now', text: 'Ahora: ' + np.now.title }) : null
  ]);
  card._item = ch;
  return card;
}

export function movieCard(movie, opts) {
  const poster = h('div', { class: 'poster has-img', style: 'background-color:' + tintFor(movie.key) }, [
    h('span', { class: 'poster-title', text: movie.name })
  ]);
  poster.appendChild(lazyImage(movie.poster, poster));
  const directOk = hasDirectPoseidonServer(movie);
  if (!directOk) poster.appendChild(h('span', { class: 'badge ext', text: 'EXTERNO' }));
  else if (movie.quality) poster.appendChild(h('span', { class: 'badge ' + movie.quality.toLowerCase(), text: movie.quality.toUpperCase() }));
  if (isFavorite(movie.key)) poster.appendChild(icon('star', 'fav-mark'));
  const p = getProgress(movie.key);
  const isContinue = !!(opts && opts.continueRow && p);
  const promoBadge = opts && opts.promoBadge ? String(opts.promoBadge) : '';
  if (promoBadge) {
    const promoCls = promoBadge === 'PELÍCULA NUEVA' ? 'is-new-movie'
      : (promoBadge === 'SERIE NUEVA' ? 'is-new-series' : 'is-top10');
    poster.appendChild(h('span', { class: 'promo-badge ' + promoCls, text: promoBadge }));
  }
  if (p && !p.readyNext && p.t >= 10) poster.appendChild(h('div', { class: 'progress' }, h('div', { class: 'progress-fill', style: 'width:' + Math.round(100 * p.t / p.d) + '%' })));
  if (isContinue) poster.appendChild(h('span', { class: 'resume-play-badge', text: '▶' }));
  const numSeasons = Array.isArray(movie.seasons) ? movie.seasons.length : (movie.seasons || 0);
  const rating = ratingLabel(movie.rating);
  let movieAudioTag = movie.subs ? 'Subtitulada' : '';
  if (movie.src === 'poseidon') {
    const langs = Array.isArray(movie.languages) ? movie.languages : [];
    movieAudioTag = langs.indexOf('latino') >= 0 ? 'Latino'
      : ((langs.indexOf('castellano') >= 0 || langs.indexOf('spanish') >= 0) ? 'Castellano'
      : ((langs.indexOf('english') >= 0 || langs.indexOf('subtitulado') >= 0) ? 'Subtitulado' : ''));
  }
  let meta = movie.type === 'series' ? [rating, numSeasons ? numSeasons + (numSeasons === 1 ? ' temporada' : ' temporadas') : 'Serie'].filter(Boolean).join(' · ')
    : movie.type === 'episode' ? 'T' + movie.season + ':E' + movie.number + ' · ' + movie.title
    : [movie.year, rating, !directOk ? '⚠ Solo web' : (movie.quality ? movie.quality.toUpperCase() : ''), movieAudioTag].filter(Boolean).join(' · ');
  if (isContinue) {
    meta = movie.type === 'episode'
      ? ('▶ T' + movie.season + ':E' + movie.number + ((p.readyNext || p.t < 10) ? ' · Siguiente' : ' · ' + formatTime(p.t)))
      : '▶ Reanudar · ' + formatTime(p.t);
  }
  const card = h('div', { class: 'card movie focusable' + (isContinue ? ' is-continue' : ''), 'data-key': movie.key }, [
    poster,
    h('div', { class: 'card-name', text: movie.type === 'episode' ? movie.seriesName : movie.name }),
    h('div', { class: 'card-meta', text: meta })
  ]);
  card._item = movie;
  return card;
}

export function isPosterItem(item) {
  return !!item && (item.type === 'movie' || item.type === 'series' || item.type === 'episode');
}

export function itemCard(item, opts) {
  return isPosterItem(item) ? movieCard(item, opts) : liveCard(item);
}

export function moreCard(count, kind, label) {
  const card = h('div', { class: 'card more focusable ' + kind }, [
    h('div', { class: kind === 'movie' ? 'poster' : 'tile' }, [icon('plus', 'more-icon'), h('span', { class: 'more-text', text: label || 'Ver los ' + count })])
  ]);
  return card;
}

export function loadVisibleImages(scope) {
  const imgs = scope.querySelectorAll('img[data-src]');
  const W = window.innerWidth;
  const H = window.innerHeight;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    const r = img.getBoundingClientRect();
    if (r.right > -W * 0.25 && r.left < W * 1.6 && r.bottom > -H * 0.25 && r.top < H * 1.6) {
      img.src = img.getAttribute('data-src');
      img.removeAttribute('data-src');
    }
  }
}
