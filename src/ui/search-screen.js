// Búsqueda: canales y películas ya cargados al instante, y luego todo Internet Archive.
import { h, clear, closest } from './dom.js';
import { focus, getFocused } from './focus.js';
import { createKeyboard, handlePhysicalKey } from './keyboard.js';
import { itemCard, loadVisibleImages } from './card.js';
import { icon } from './icons.js';
import { searchChannels, normalizeText } from '../catalog.js';
import { searchArchive } from '../vod.js';
import { searchPoseidonLive } from '../poseidon.js';

export function createSearchScreen(app) {
  const query = h('input', {
    type: 'text',
    class: 'search-query search-native-input focusable',
    placeholder: 'Escribe aquí o con el teclado en pantalla…',
    tabindex: '-1'
  });
  const status = h('div', { class: 'search-status', text: 'Escribe el nombre de un canal o película' });
  const results = h('div', { class: 'grid results' });
  const resultsScroll = h('div', { class: 'grid-scroll', 'data-scroll': 'y', 'data-scroll-pad': '20' }, results);
  let timer = null;
  let remoteTimer = null;
  let imgTimer = null;
  let token = 0;

  query._onEnter = () => {
    if (document.activeElement === query && query.value.trim()) {
      if (app.hideKeyboard) app.hideKeyboard();
      query.blur();
      if (results.firstChild) focus(results.firstChild);
      return;
    }
    query.focus();
    if (app.showKeyboard) app.showKeyboard();
  };
  function onNativeQueryChange() {
    const v = query.value;
    kb.setValue(v);
    clearTimeout(timer);
    timer = setTimeout(() => run(v), 220);
  }
  query.addEventListener('input', onNativeQueryChange);
  query.addEventListener('change', onNativeQueryChange);
  query.addEventListener('compositionend', onNativeQueryChange);
  query.addEventListener('keydown', e => {
    if (e.keyCode === 13) {
      if (app.hideKeyboard) app.hideKeyboard();
      if (results.firstChild) focus(results.firstChild);
    }
  });

  const kb = createKeyboard('search', value => {
    query.value = value;
    clearTimeout(timer);
    timer = setTimeout(() => run(value), 220);
  });

  // Solo donde hay micrófono (app de Android TV): dictar es mucho más rápido que el teclado en pantalla.
  const voiceBtn = app.canVoice ? h('div', { class: 'btn primary focusable voice-btn' }, [icon('mic'), h('span', { text: 'Buscar por voz' })]) : null;
  if (voiceBtn) voiceBtn._onEnter = () => app.voiceSearch();
  const el = h('section', { class: 'screen search-screen' }, [
    h('div', { class: 'search-left' }, [h('h1', { class: 'screen-title', text: 'Buscar' }), voiceBtn, query, kb.el]),
    h('div', { class: 'search-right' }, [status, resultsScroll])
  ]);

  function show(items) {
    clear(results);
    items.forEach((item, i) => {
      const card = itemCard(item);
      card._onEnter = () => app.open(item, items, i);
      results.appendChild(card);
    });
    loadVisibleImages(el);
  }

  function searchMovies(q) {
    const tokens = normalizeText(q).split(/\s+/).filter(Boolean);
    return (app.data.visibleMovies || app.data.movies).filter(m => {
      const name = normalizeText(m.name);
      return tokens.every(t => name.indexOf(t) >= 0);
    }).slice(0, 30);
  }

  function searchSeries(q) {
    const tokens = normalizeText(q).split(/\s+/).filter(Boolean);
    return (app.data.seriesAll || []).filter(s => {
      const name = normalizeText(s.name);
      return tokens.every(t => name.indexOf(t) >= 0);
    }).slice(0, 20);
  }

  function run(q) {
    const my = ++token;
    clearTimeout(remoteTimer);
    resultsScroll.scrollTop = 0;
    if (!q.trim()) { show([]); status.textContent = 'Escribe el nombre de un canal o película'; return; }
    const local = searchMovies(q).concat(searchSeries(q), searchChannels(app.data.channels, q, 40));
    show(local);
    status.textContent = local.length ? local.length + ' resultados' : 'Buscando en PoseidonHD e Internet Archive…';
    if (app.kidsOn()) return;
    remoteTimer = setTimeout(() => {
      Promise.all([
        searchPoseidonLive(q).catch(() => []),
        searchArchive(q).catch(() => [])
      ]).then(([poseidonFound, archiveFound]) => {
        if (my !== token) return;
        const seen = {};
        local.forEach(i => { seen[i.key] = true; });
        const extra = [];
        (poseidonFound || []).concat(archiveFound || []).forEach(item => {
          if (!seen[item.key]) {
            seen[item.key] = true;
            extra.push(item);
          }
        });
        if (!extra.length) { if (!local.length) status.textContent = 'Sin resultados para "' + q + '"'; return; }
        const all = local.concat(extra);
        // Si el usuario está navegando los resultados no se le mueve el foco: solo se agregan al final.
        extra.forEach((item, j) => {
          const card = itemCard(item);
          card._onEnter = () => app.open(item, all, local.length + j);
          results.appendChild(card);
        });
        status.textContent = all.length + ' resultados (incluye PoseidonHD e Internet Archive)';
        loadVisibleImages(el);
        const cur = getFocused();
        if (!local.length && results.firstChild && document.activeElement !== query && (!cur || !closest(cur, '.results'))) {
          focus(results.firstChild);
        }
      }, () => {
        if (my === token && !local.length) status.textContent = 'Sin resultados';
      });
    }, 400);
  }

  const screen = {
    name: 'search',
    el,
    lastFocus: null,
    mount() {
      query.value = kb.getValue() || '';
    },
    setVoiceStatus(listening, capturedText) {
      if (listening) {
        status.textContent = '🎙️ Escuchando… di qué quieres ver';
        query.placeholder = 'Escuchando tu voz…';
        return;
      }
      query.placeholder = 'Escribe aquí o con el teclado en pantalla…';
      if (typeof capturedText === 'string' && capturedText.trim()) {
        query.value = capturedText.trim();
        kb.setValue(capturedText.trim().toLowerCase());
        status.textContent = '🎙️ Capturado: "' + capturedText.trim() + '"';
      }
    },
    // Texto dictado por voz: se escribe en la búsqueda y se busca de inmediato.
    setQuery(text) {
      const v = text.toLowerCase();
      kb.setValue(v);
      query.value = v;
      run(v);
      if (results.firstChild) focus(results.firstChild);
    },
    firstFocus() {
      return kb.el.querySelector('.focusable') || query;
    },
    onRawKey(e) {
      return handlePhysicalKey(e, kb);
    },
    // Si no hay nada a la derecha alineado, saltar igual a los resultados (y volver al teclado/búsqueda desde ellos).
    onEdge(dir, current) {
      if (dir === 'right' && (closest(current, '.keyboard') || current === query) && results.firstChild) {
        focus(results.firstChild);
        return true;
      }
      if (dir === 'left' && closest(current, '.results')) {
        focus(kb.el.querySelector('.focusable') || query);
        return true;
      }
      if (dir === 'up' && (closest(current, '.results') || closest(current, '.keyboard'))) {
        focus(query);
        return true;
      }
      if (dir === 'up' && current === query && voiceBtn) {
        focus(voiceBtn);
        return true;
      }
      return false;
    },
    onAction(action, current) {
      if (action === 'back' && closest(current, '.results')) {
        focus(query);
        return true;
      }
      return false;
    },
    onFocus() {
      clearTimeout(imgTimer);
      imgTimer = setTimeout(() => { if (el.classList.contains('active')) loadVisibleImages(el); }, 100);
    }
  };
  return screen;
}
