// Pantalla de filas horizontales con panel superior (Inicio, TV en vivo, Películas).
import { h, clear, closest, toArray } from './dom.js';
import { focus } from './focus.js';
import { itemCard, moreCard, loadVisibleImages, isPosterItem } from './card.js';
import { itemTags, formatTime, formatClock } from './format.js';
import { getProgress } from '../store.js';
import { nowNext } from '../epg.js';
import { isLiteTV } from '../platform.js';

const ROW_LIMIT = isLiteTV ? 18 : 30;
const NEIGHBORS = isLiteTV ? 1 : 3;

export function createRowsScreen(app, name, getRows, emptyText) {
  const heroBg = h('div', { class: 'hero-bg' });
  const heroArt = h('img', { class: 'hero-art', alt: '' });
  const heroKicker = h('div', { class: 'hero-kicker' });
  const heroTitle = h('h1', { class: 'hero-title' });
  const heroTags = h('div', { class: 'tags' });
  const heroHint = h('div', { class: 'hero-hint' });
  const hero = h('div', { class: 'hero' }, [heroBg, heroArt, h('div', { class: 'hero-shade' }), h('div', { class: 'hero-text' }, [heroKicker, heroTitle, heroTags, heroHint])]);
  const rowsEl = h('div', { class: 'rows', 'data-scroll': 'y', 'data-scroll-pad': '0' });
  const empty = h('div', { class: 'empty', text: emptyText || '' });
  const el = h('section', { class: 'screen rows-screen' }, [hero, rowsEl, empty]);

  let heroTimer = null;
  let imgTimer = null;
  let heroKey = null;

  function setHero(item, row) {
    if (!item || item.key === heroKey) return;
    heroKey = item.key;
    const isMovie = isPosterItem(item);
    const art = isMovie ? (item.art || item.poster) : item.logo;
    el.classList.toggle('hero-movie', isMovie);
    heroBg.style.backgroundImage = art ? 'url("' + art.replace(/"/g, '%22') + '")' : 'none';
    if (art) { heroArt.src = art; heroArt.style.display = ''; } else { heroArt.removeAttribute('src'); heroArt.style.display = 'none'; }
    heroKicker.textContent = isMovie ? (item.type === 'movie' ? 'PELÍCULA' : 'SERIE') + (row ? ' · ' + row.title.toUpperCase() : '') : '● EN VIVO' + (row ? ' · ' + row.title.toUpperCase() : '');
    heroKicker.className = 'hero-kicker' + (isMovie ? '' : ' live');
    heroTitle.textContent = item.name;
    clear(heroTags);
    itemTags(item).forEach(t => heroTags.appendChild(h('span', { class: 'tag', text: t })));
    const p = isMovie && getProgress(item.key);
    const np = !isMovie && nowNext(item);
    const isContinue = !!(row && row.id === 'continue');
    heroHint.textContent = np
      ? 'Ahora: ' + np.now.title + ' · hasta las ' + formatClock(new Date(np.now.stop)) + (np.next ? '   ·   Después: ' + np.next.title : '')
      : isContinue && item.type === 'episode'
      ? ((p && (p.readyNext || p.t < 10))
        ? '▶ OK para ver siguiente T' + item.season + ':E' + item.number + ' · ▼ en video o Atrás: episodios y temporadas'
        : '▶ OK para reanudar T' + item.season + ':E' + item.number + (p ? ' desde ' + formatTime(p.t) : '') + ' · ▼ en video o Atrás: episodios y temporadas')
      : isContinue && isMovie
      ? '▶ OK para reanudar' + (p ? ' desde ' + formatTime(p.t) + ' (quedan ' + formatTime(Math.max(0, p.d - p.t)) + ')' : '') + ' · Mantén OK: detalles o empezar de cero'
      : item.type === 'series'
      ? 'OK para elegir temporada y episodios'
      : item.type === 'episode'
      ? 'T' + item.season + ':E' + item.number + ' · OK para abrir y ver'
      : isMovie
      ? (p ? 'Te quedaste en ' + formatTime(p.t) + ' de ' + formatTime(p.d) + ' · OK para continuar' : 'OK para ver detalles')
      : 'OK para ver · ● Rojo para Mi lista';
  }

  // Las tarjetas de cada fila se crean solo cuando el foco se acerca: con 60+ filas (TV en vivo)
  // pintar todo de golpe serían miles de nodos y la TV se pondría lenta.
  function renderRow(row) {
    const kind = isPosterItem(row.items[0]) ? 'movie' : 'live';
    const track = h('div', { class: 'track pending ' + kind, 'data-scroll': 'x', 'data-scroll-pad': '60' });
    const hasCount = /\(\d+\)\s*$/.test(row.title);
    const titleChildren = hasCount ? [row.title] : [row.title, h('span', { class: 'row-count', text: String(row.items.length) })];
    const rowEl = h('div', { class: 'row', 'data-anchor': '', 'data-row': row.id }, [
      h('h2', { class: 'row-title' }, titleChildren),
      track
    ]);
    rowEl._row = row;
    return rowEl;
  }

  function fillRow(rowEl) {
    if (!rowEl || !rowEl._row || rowEl._filled) return;
    rowEl._filled = true;
    const row = rowEl._row;
    const track = rowEl.lastChild;
    const isContinue = row.id === 'continue';
    const promoBadges = row.promoBadges || null;
    track.className = track.className.replace(' pending', '');
    row.items.slice(0, ROW_LIMIT).forEach((item, i) => {
      const card = itemCard(item, {
        continueRow: isContinue,
        promoBadge: promoBadges ? promoBadges[item.key] : ''
      });
      card._row = row;
      card._index = i;
      card._onEnter = isContinue ? () => app.resumeItem(item) : () => app.open(item, row.items, i);
      track.appendChild(card);
    });
    if (row.items.length > ROW_LIMIT) {
      const more = moreCard(row.items.length, isPosterItem(row.items[0]) ? 'movie' : 'live');
      more._onEnter = () => app.openGrid(row.title, row.items);
      track.appendChild(more);
    }
    if (row.browseSection) {
      const browse = moreCard(0, 'movie', 'Explorar todo');
      browse._onEnter = () => app.openPoseidonBrowse(row.browseSection, row.title);
      track.appendChild(browse);
    }
  }

  // Llena la fila actual y las vecinas (3 hacia cada lado).
  function fillAround(rowEl) {
    let up = rowEl;
    let down = rowEl;
    fillRow(rowEl);
    for (let i = 0; i < NEIGHBORS; i++) {
      up = up && up.previousSibling;
      down = down && down.nextSibling;
      fillRow(up);
      fillRow(down);
    }
  }

  // Vuelve a pintar conservando la fila y el elemento enfocados (por ejemplo, tras salir del reproductor).
  function render() {
    const prev = screen.lastFocus;
    const prevRow = prev && prev._row ? prev._row.id : null;
    const prevKey = prev && prev._item ? prev._item.key : null;
    const rows = getRows();
    clear(rowsEl);
    rows.forEach(r => rowsEl.appendChild(renderRow(r)));
    el.classList.toggle('is-empty', !rows.length);
    fillAround(rowsEl.firstChild);
    screen.lastFocus = null;
    if (prevRow) {
      const rowEl = rowsEl.querySelector('[data-row="' + prevRow + '"]');
      if (rowEl) fillAround(rowEl);
      const cards = rowEl ? toArray(rowEl.querySelectorAll('.focusable')) : [];
      screen.lastFocus = cards.filter(c => c._item && c._item.key === prevKey)[0] || cards[0] || null;
    }
    heroKey = null;
    const first = rows[0] && rows[0].items[0];
    // El panel muestra la fila donde quedó el foco (no siempre la primera).
    const kept = screen.lastFocus && screen.lastFocus._item ? screen.lastFocus : null;
    setHero(kept ? kept._item : first, kept && kept._row ? kept._row : rows[0]);
  }

  const screen = {
    name,
    el,
    lastFocus: null,
    dirty: true,
    mount() {
      if (screen.dirty) { render(); screen.dirty = false; }
    },
    firstFocus() {
      return rowsEl.querySelector('.focusable');
    },
    // Arriba/abajo salta de fila recordando la última tarjeta de cada fila; izquierda/derecha se queda en la fila.
    candidates(current, dir) {
      const rowEl = closest(current, '.row');
      if (!rowEl) return null;
      if (dir === 'left' || dir === 'right') return toArray(rowEl.querySelectorAll('.focusable'));
      const target = dir === 'down' ? rowEl.nextSibling : rowEl.previousSibling;
      if (!target) return [];
      fillAround(target);
      if (target._last && target.contains(target._last)) return [target._last];
      return toArray(target.querySelectorAll('.focusable'));
    },
    onFocus(elFocused) {
      const rowEl = closest(elFocused, '.row');
      if (rowEl) { rowEl._last = elFocused; fillAround(rowEl); }
      clearTimeout(imgTimer);
      imgTimer = setTimeout(() => { if (el.classList.contains('active')) loadVisibleImages(el); }, 120);
      if (!elFocused._item) return;
      clearTimeout(heroTimer);
      // Pequeña espera: al recorrer rápido con el control no se repinta el panel en cada paso.
      heroTimer = setTimeout(() => setHero(elFocused._item, elFocused._row), isLiteTV ? 180 : 140);
    },
    afterShow() {
      loadVisibleImages(el);
    },
    focusKey(key) {
      toArray(rowsEl.childNodes).forEach(fillRow);
      const card = toArray(rowsEl.querySelectorAll('.focusable')).filter(c => c._item && c._item.key === key)[0];
      if (card) focus(card);
    }
  };
  return screen;
}
