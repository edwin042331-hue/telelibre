// Búsqueda: canales y películas ya cargados al instante, y luego todo Internet Archive.
import { h, clear, closest, toArray } from './dom.js';
import { focus, getFocused } from './focus.js';
import { createKeyboard, handlePhysicalKey } from './keyboard.js';
import { itemCard, loadVisibleImages } from './card.js';
import { icon } from './icons.js';
import { searchChannels } from '../catalog.js';
import { searchArchive } from '../vod.js';
import { searchPoseidonLive, matchesSearchQuery } from '../poseidon.js';
import { searchRepelisLive, canUseRepelisPlus } from '../resolvers.js';

// Resultados que se dibujan de una vez: crear 90 tarjetas por cada letra escrita trababa la TV.
const PAGE = 20;

export function createSearchScreen(app) {
  const query = h('input', {
    type: 'text',
    class: 'search-query search-native-input focusable',
    placeholder: '¿Qué quieres ver?',
    tabindex: '-1'
  });
  const status = h('div', { class: 'search-status', text: 'Escribe el nombre de un canal o película' });
  const results = h('div', { class: 'grid results' });
  const resultsScroll = h('div', { class: 'grid-scroll', 'data-scroll': 'y', 'data-scroll-pad': '20' }, results);
  let timer = null;
  let remoteTimer = null;
  let imgTimer = null;
  let token = 0;
  let found = [];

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
    if (v === kb.getValue()) return;
    kb.setValue(v);
    clearTimeout(timer);
    timer = setTimeout(() => run(v), 220);
  }
  query.addEventListener('input', onNativeQueryChange);
  query.addEventListener('compositionend', onNativeQueryChange);
  query.addEventListener('keydown', e => {
    if (e.keyCode === 13 && getFocused() === query) {
      e.preventDefault();
      e.stopPropagation();
      if (app.hideKeyboard) app.hideKeyboard();
      query.blur();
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
    found = items;
    showMore();
  }

  function showMore() {
    const from = results.childNodes.length;
    found.slice(from, from + PAGE).forEach((item, i) => {
      const card = itemCard(item);
      card._index = from + i;
      card._onEnter = () => app.open(item, found, card._index);
      results.appendChild(card);
    });
    loadVisibleImages(el);
  }

  function searchMovies(q) {
    return (app.data.visibleMovies || app.data.movies).filter(m => matchesSearchQuery(m.name, q)).slice(0, 30);
  }

  function searchSeries(q) {
    return (app.data.seriesAll || []).filter(s => matchesSearchQuery(s.name, q)).slice(0, 20);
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
        canUseRepelisPlus() ? searchRepelisLive(q, local).catch(() => []) : Promise.resolve([]),
        searchArchive(q).catch(() => [])
      ]).then(([poseidonFound, repelisFound, archiveFound]) => {
        if (my !== token || !el.classList.contains('active')) return;
        const seen = {};
        const seenNames = {};
        local.forEach(i => {
          seen[i.key] = true;
          const n = String((i && (i.seriesName || i.name)) || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          if (n) seenNames[n] = true;
        });
        const extra = [];
        (poseidonFound || []).forEach(item => {
          if (!item || seen[item.key]) return;
          seen[item.key] = true;
          const n = String((item.seriesName || item.name) || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          if (n) seenNames[n] = true;
          extra.push(item);
        });
        (repelisFound || []).forEach(item => {
          if (!item || seen[item.key]) return;
          const n = String((item.seriesName || item.name) || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          if (n && seenNames[n]) return;
          seen[item.key] = true;
          if (n) seenNames[n] = true;
          extra.push(item);
        });
        (archiveFound || []).forEach(item => {
          if (!item || seen[item.key]) return;
          seen[item.key] = true;
          extra.push(item);
        });
        if (!extra.length) { if (!local.length) status.textContent = 'Sin resultados para "' + q + '"'; return; }
        const all = local.concat(extra);
        // Si el usuario está navegando los resultados no se le mueve el foco: solo se agregan al final.
        found = all;
        if (results.childNodes.length < PAGE) showMore();
        status.textContent = all.length + ' resultados (incluye PoseidonHD e Internet Archive)';
        const cur = getFocused();
        if (!local.length && results.firstChild && document.activeElement !== query && (!cur || (!closest(cur, '.results') && !closest(cur, '.search-left')))) {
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
      query.placeholder = '¿Qué quieres ver?';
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
      if (document.activeElement === query) return false;
      return handlePhysicalKey(e, kb);
    },
    candidates(current, dir) {
      if (closest(current, '.results')) {
        return toArray(results.querySelectorAll('.focusable'));
      }
      if (closest(current, '.search-left')) {
        if ((dir === 'left' || dir === 'right') && kb.el.contains(current)) {
          return toArray(kb.el.querySelectorAll('.focusable'));
        }
        return toArray(el.querySelector('.search-left').querySelectorAll('.focusable'));
      }
      return null;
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
    onFocus(card) {
      if (document.activeElement === query && card !== query) query.blur();
      if (card._index >= results.childNodes.length - 8 && results.childNodes.length < found.length) showMore();
      clearTimeout(imgTimer);
      imgTimer = setTimeout(() => { if (el.classList.contains('active')) loadVisibleImages(el); }, 100);
    },
    onHide() {
      token++;
      clearTimeout(timer);
      clearTimeout(remoteTimer);
      clearTimeout(imgTimer);
      if (document.activeElement === query) query.blur();
    }
  };
  return screen;
}
