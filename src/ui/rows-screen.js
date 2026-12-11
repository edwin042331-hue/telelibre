// Pantalla de filas horizontales con panel superior (Inicio, TV en vivo, Películas).
import { h, clear, append, closest, toArray } from './dom.js';
import { getFocused, ensureVisible } from './focus.js';
import { itemCard, moreCard, loadVisibleImages, isPosterItem, cardSign, smallImage } from './card.js';
import { createBackdrop } from './backdrop.js';
import { itemTags, formatTime, formatClock } from './format.js';
import { getProgress } from '../store.js';
import { nowNext } from '../epg.js';
import { isLiteTV } from '../platform.js';

const ROW_LIMIT = isLiteTV ? 18 : 30;
// Filas que se dejan listas debajo de la que se mira.
const BELOW = isLiteTV ? 1 : 2;
// Filas a cada lado de la que se mira que conservan sus tarjetas: las que quedan más lejos las sueltan, con sus imágenes.
const KEEP = isLiteTV ? 2 : 3;
// Tarjetas que se crean de entrada en una fila: las que se ven y una más. Las otras van saliendo al avanzar.
const SHOWN = { movie: 9, live: 7 };
const ROW_PAD = 60;

export function createRowsScreen(app, name, getRows, emptyText) {
  const backdrop = createBackdrop('hero-bg', 1300 / 600);
  const heroArt = h('img', { class: 'hero-art', alt: '' });
  const heroKicker = h('div', { class: 'hero-kicker' });
  const heroTitle = h('h1', { class: 'hero-title' });
  const heroTags = h('div', { class: 'tags' });
  const heroHint = h('div', { class: 'hero-hint' });
  const hero = h('div', { class: 'hero' }, [backdrop.el, heroArt, h('div', { class: 'hero-shade' }), h('div', { class: 'hero-text' }, [heroKicker, heroTitle, heroTags, heroHint])]);
  const rowsEl = h('div', { class: 'rows', 'data-scroll': 'y', 'data-scroll-pad': '0' });
  const empty = h('div', { class: 'empty', text: emptyText || '' });
  const el = h('section', { class: 'screen rows-screen' }, [hero, rowsEl, empty]);

  let heroTimer = null;
  let imgTimer = null;
  let fillTimer = null;
  let heroKey = null;
  let heroSrc = '';
  let heroSpare = '';

  // La imagen nueva aparece cuando llega; la anterior se va enseguida para que no se quede con el título de otra.
  function showArt(url) {
    const src = url || '';
    if (src === heroSrc) return;
    heroSrc = src;
    heroArt.className = 'hero-art out';
    if (!src) { heroArt.removeAttribute('src'); backdrop.clear(); return; }
    const small = smallImage(src, true);
    heroSpare = small === src ? '' : src;
    heroArt.src = small;
  }
  heroArt.onload = () => {
    if (!heroSrc) return;
    heroArt.className = 'hero-art';
    backdrop.paint(heroArt);
  };
  heroArt.onerror = () => {
    if (heroSpare) { heroArt.src = heroSpare; heroSpare = ''; } else backdrop.clear();
  };

  function setHero(item, row) {
    if (!item || item.key === heroKey) return;
    heroKey = item.key;
    const isMovie = isPosterItem(item);
    el.classList.toggle('hero-movie', isMovie);
    showArt(isMovie ? (item.art || item.poster) : item.logo);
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

  function kindOf(row) {
    return isPosterItem(row.items[0]) ? 'movie' : 'live';
  }

  function headOf(row) {
    const hasCount = /\(\d+\)\s*$/.test(row.title);
    return hasCount ? [row.title] : [row.title, h('span', { class: 'row-count', text: String(row.items.length) })];
  }

  // Las tarjetas de cada fila se crean solo cuando el foco se acerca: con 60+ filas (TV en vivo)
  // pintar todo de golpe serían miles de nodos y la TV se pondría lenta.
  function createRow(row) {
    const kind = kindOf(row);
    const rowEl = h('div', { class: 'row', 'data-anchor': '', 'data-row': row.id }, [
      h('h2', { class: 'row-title' }, headOf(row)),
      h('div', { class: 'track pending steady ' + kind, 'data-scroll': 'x', 'data-scroll-pad': String(ROW_PAD) })
    ]);
    rowEl._row = row;
    rowEl._kind = kind;
    rowEl._count = 0;
    return rowEl;
  }

  function cardOpts(row, item) {
    return { continueRow: row.id === 'continue', promoBadge: row.promoBadges ? row.promoBadges[item.key] : '' };
  }

  function createCard(row, i) {
    const item = row.items[i];
    const opts = cardOpts(row, item);
    const card = itemCard(item, opts);
    card._row = row;
    card._index = i;
    card._sign = cardSign(item, opts);
    card._onEnter = () => {
      if (card._row.id === 'continue') app.resumeItem(card._item);
      else app.open(card._item, card._row.items, card._index);
    };
    return card;
  }

  // Crea las tarjetas que hagan falta para que se vea llena la fila con el foco en la posición "index".
  function fillRow(rowEl, index) {
    if (!rowEl || rowEl._ended) return;
    const row = rowEl._row;
    const track = rowEl.lastChild;
    const total = Math.min(row.items.length, ROW_LIMIT);
    const upTo = Math.min(total, Math.max(index || 0, rowEl._at || 0) + SHOWN[rowEl._kind]);
    const fresh = !rowEl._count;
    if (fresh) {
      track.classList.remove('pending');
      track.style.height = '';
    }
    while (rowEl._count < upTo) track.appendChild(createCard(row, rowEl._count++));
    if (rowEl._count >= total) endRow(rowEl, row, track);
    // Vuelve a mostrarse por donde iba.
    const last = fresh && rowEl._at && track.childNodes[rowEl._at];
    if (last) track.scrollLeft = Math.max(0, last.offsetLeft - ROW_PAD);
  }

  function endRow(rowEl, row, track) {
    rowEl._ended = true;
    if (row.items.length > ROW_LIMIT) {
      const more = moreCard(row.items.length, rowEl._kind);
      more._onEnter = () => app.openGrid(row.title, row.items);
      track.appendChild(more);
    }
    if (row.browseSection) {
      const browse = moreCard(0, 'movie', 'Explorar todo');
      browse._onEnter = () => app.openPoseidonBrowse(row.browseSection, row.title);
      track.appendChild(browse);
    }
  }

  // Al irse lejos, una fila suelta sus tarjetas pero conserva su alto, para que nada se mueva de sitio.
  function emptyRow(rowEl) {
    if (!rowEl._count) return;
    const track = rowEl.lastChild;
    const height = track.offsetHeight;
    if (height) track.style.height = height + 'px';
    clear(track);
    track.classList.add('pending');
    rowEl._count = 0;
    rowEl._ended = false;
  }

  function emptyFar(rowEl, keep) {
    const all = toArray(rowsEl.childNodes);
    const at = all.indexOf(rowEl);
    if (at >= 0) all.forEach((r, i) => { if (Math.abs(i - at) > keep) emptyRow(r); });
  }

  function focusedRow() {
    return screen.lastFocus && rowsEl.contains(screen.lastFocus) ? closest(screen.lastFocus, '.row') : null;
  }

  // Datos nuevos para una fila ya dibujada: solo se cambian las tarjetas que ahora se ven distintas.
  function updateRow(rowEl, row) {
    const head = rowEl.firstChild;
    if (rowEl._row.title !== row.title || rowEl._row.items.length !== row.items.length) {
      clear(head);
      append(head, headOf(row));
    }
    rowEl._row = row;
    if (!rowEl._count) return;
    const track = rowEl.lastChild;
    const count = Math.min(rowEl._count, row.items.length, ROW_LIMIT);
    while (track.childNodes.length > count) track.removeChild(track.lastChild);
    for (let i = 0; i < count; i++) {
      const card = track.childNodes[i];
      const item = row.items[i];
      if (card._sign === cardSign(item, cardOpts(row, item))) {
        card._row = row;
        card._item = item;
      } else track.replaceChild(createCard(row, i), card);
    }
    rowEl._count = count;
    rowEl._ended = false;
    fillRow(rowEl, count - SHOWN[rowEl._kind]);
  }

  // Deja listas la fila actual y sus vecinas.
  function fillAround(rowEl, index) {
    fillRow(rowEl, index);
    fillRow(rowEl.previousSibling);
    let down = rowEl;
    for (let i = 0; i < BELOW && down; i++) {
      down = down.nextSibling;
      fillRow(down);
    }
  }

  function imagesSoon() {
    clearTimeout(imgTimer);
    imgTimer = setTimeout(() => { if (el.classList.contains('active')) loadVisibleImages(el); }, 120);
  }

  // Vuelve a pintar conservando la fila y el elemento enfocados (por ejemplo, tras salir del reproductor).
  function render() {
    const prev = screen.lastFocus;
    const prevRowEl = focusedRow();
    const prevKey = prev && prev._item ? prev._item.key : null;
    const prevIndex = prevRowEl ? toArray(prevRowEl.lastChild.childNodes).indexOf(prev) : -1;
    const rows = getRows();

    const old = {};
    const next = {};
    rows.forEach(r => { next[r.id] = r; });
    toArray(rowsEl.childNodes).forEach(rowEl => {
      const row = next[rowEl._row.id];
      if (row && rowEl._kind === kindOf(row) && !old[row.id]) old[row.id] = rowEl;
      else rowsEl.removeChild(rowEl);
    });
    rows.forEach((row, i) => {
      let rowEl = old[row.id];
      if (rowEl) { updateRow(rowEl, row); old[row.id] = null; } else rowEl = createRow(row);
      const there = rowsEl.childNodes[i];
      if (there === rowEl) return;
      // Al cambiarla de sitio la fila pierde por dónde iba.
      const x = rowEl.parentNode ? rowEl.lastChild.scrollLeft : 0;
      rowsEl.insertBefore(rowEl, there || null);
      if (x) rowEl.lastChild.scrollLeft = x;
    });

    el.classList.toggle('is-empty', !rows.length);
    screen.lastFocus = null;
    if (!prevRowEl || !rowsEl.contains(prevRowEl)) {
      if (rowsEl.firstChild) fillAround(rowsEl.firstChild);
    } else {
      let at = -1;
      prevRowEl._row.items.slice(0, ROW_LIMIT).forEach((it, i) => { if (at < 0 && it.key === prevKey) at = i; });
      if (at < 0) at = prevIndex;
      fillAround(prevRowEl, at);
      const cards = prevRowEl.lastChild.childNodes;
      screen.lastFocus = cards[Math.max(0, Math.min(at, cards.length - 1))] || null;
    }
    heroKey = null;
    const first = rows[0] && rows[0].items[0];
    // El panel muestra la fila donde quedó el foco (no siempre la primera).
    const kept = screen.lastFocus && screen.lastFocus._item ? screen.lastFocus : null;
    setHero(kept ? kept._item : first, kept ? kept._row : rows[0]);
    imagesSoon();
    const f = getFocused();
    if (f && f === screen.lastFocus) ensureVisible(f);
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
      fillRow(rowsEl.firstChild);
      return rowsEl.querySelector('.focusable');
    },
    // Arriba/abajo salta de fila recordando la última tarjeta de cada fila; izquierda/derecha se queda en la fila.
    candidates(current, dir) {
      const rowEl = closest(current, '.row');
      if (!rowEl) return null;
      if (dir === 'left' || dir === 'right') {
        if (dir === 'right') fillRow(rowEl, (current._index || 0) + 1);
        const side = dir === 'right' ? current.nextSibling : current.previousSibling;
        return side ? [side] : [];
      }
      const target = dir === 'down' ? rowEl.nextSibling : rowEl.previousSibling;
      if (!target) return [];
      fillRow(target);
      const cards = toArray(target.lastChild.childNodes);
      return target._at == null ? cards : [cards[Math.min(target._at, cards.length - 1)]];
    },
    onFocus(elFocused) {
      const rowEl = closest(elFocused, '.row');
      if (rowEl) {
        rowEl._at = toArray(rowEl.lastChild.childNodes).indexOf(elFocused);
        // Las vecinas se preparan después de mover el foco, para que el control responda al momento.
        clearTimeout(fillTimer);
        fillTimer = setTimeout(() => {
          if (!rowsEl.contains(rowEl)) return;
          fillAround(rowEl, elFocused._index);
          emptyFar(rowEl, KEEP);
        }, 60);
      }
      imagesSoon();
      if (!elFocused._item) return;
      clearTimeout(heroTimer);
      // Pequeña espera: al recorrer rápido con el control no se repinta el panel en cada paso.
      heroTimer = setTimeout(() => setHero(elFocused._item, elFocused._row), isLiteTV ? 180 : 140);
    },
    afterShow() {
      loadVisibleImages(el);
    },
    onHide() {
      emptyFar(focusedRow(), 1);
    }
  };
  return screen;
}
