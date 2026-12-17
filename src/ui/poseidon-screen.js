// Pantalla de la Cartelera: catálogo masivo de estrenos con selector interactivo de géneros
import { h, clear, closest, toArray } from './dom.js';
import { focus, getFocused } from './focus.js';
import { itemCard, moreCard, loadVisibleImages, isPosterItem } from './card.js';
import { itemTags, formatTime, formatClock, formatLanguagesSummary } from './format.js';
import { getProgress } from '../store.js';
import { nowNext } from '../epg.js';
import { CARTELERA_GENRES, buildPoseidonRows, getPoseidonMoviesSync, searchPoseidonLive, hasDirectPoseidonServer, matchesSearchQuery } from '../poseidon.js';
import { searchRepelisLive, canUseRepelisPlus } from '../resolvers.js';
import { TMDB_SECTIONS, loadTmdbManifest } from '../tmdb.js';
import { createKeyboard, handlePhysicalKey } from './keyboard.js';
import { icon } from './icons.js';
import { isLiteTV } from '../platform.js';

const ROW_LIMIT = isLiteTV ? 18 : 30;
const NEIGHBORS = isLiteTV ? 1 : 3;

export function createPoseidonScreen(app) {
  const heroBg = h('div', { class: 'hero-bg' });
  const heroArt = h('img', { class: 'hero-art', alt: '' });
  const heroKicker = h('div', { class: 'hero-kicker' });
  const heroTitle = h('h1', { class: 'hero-title' });
  const heroTags = h('div', { class: 'tags' });
  const heroHint = h('div', { class: 'hero-hint' });
  const hero = h('div', { class: 'hero' }, [
    heroBg,
    heroArt,
    h('div', { class: 'hero-shade' }),
    h('div', { class: 'hero-text' }, [heroKicker, heroTitle, heroTags, heroHint])
  ]);

  const genreBar = h('div', { class: 'genre-bar' });
  const genreBarWrap = h('div', { class: 'genre-bar-wrap' }, genreBar);
  const rowsEl = h('div', { class: 'rows', 'data-scroll': 'y', 'data-scroll-pad': '0' });
  const empty = h('div', { class: 'empty', text: 'Cargando la Cartelera…' });

  // Modal / overlay de búsqueda dentro de la Cartelera
  const searchInputVal = h('input', {
    type: 'text',
    class: 'search-query cartelera-native-input focusable',
    placeholder: 'Escribe aquí o con el teclado en pantalla…',
    tabindex: '-1'
  });
  const searchStatus = h('div', { class: 'search-status', text: 'Escribe para filtrar el catálogo de la Cartelera' });
  const voiceSearchBtn = app.canVoice ? h('div', { class: 'btn primary focusable voice-btn cartelera-search-voice-btn' }, [
    icon('mic'),
    h('span', { text: 'Hablar por micrófono' })
  ]) : null;
  const searchBox = h('div', { class: 'cartelera-search-box' });
  const searchActions = h('div', { class: 'cartelera-search-actions' }, [
    h('div', { class: 'btn primary focusable', text: 'Ver todos los resultados', style: 'margin-top: 15px;' })
  ]);
  const liveGrid = h('div', { class: 'grid cartelera-live-grid' });
  const liveRight = h('div', { class: 'cartelera-search-right', 'data-scroll': 'y', 'data-scroll-pad': '20' }, liveGrid);
  const searchLeft = h('div', { class: 'cartelera-search-left' }, [
    h('h2', { class: 'cartelera-search-title', text: 'Buscar en la Cartelera' }),
    voiceSearchBtn,
    searchInputVal,
    searchStatus,
    searchBox,
    searchActions
  ]);
  const searchModal = h('div', { class: 'cartelera-search-modal' }, [
    h('div', { class: 'cartelera-search-card' }, [searchLeft, liveRight])
  ]);

  const el = h('section', { class: 'screen rows-screen poseidon-screen' }, [
    hero,
    genreBarWrap,
    rowsEl,
    empty,
    searchModal
  ]);

  let activeGenre = 'all';
  let searchQuery = '';
  let liveResults = [];
  let liveSearchTimer = null;
  let genrePreviewTimer = null;
  let heroTimer = null;
  let imgTimer = null;
  let heroKey = null;
  let searchKeyboard = null;
  let tmdbSections = [];

  function getUpGenreTarget() {
    if (searchQuery) return genreBar.querySelector('.genre-search') || genreBar.querySelector('.genre-pill.focusable');
    return genreBar.querySelector('.genre-pill.active') || genreBar.querySelector('.genre-pill.focusable');
  }

  function focusAfterSearch() {
    const firstCard = rowsEl.querySelector('.focusable');
    if (firstCard) { focus(firstCard); return; }
    const pill = getUpGenreTarget();
    if (pill) { centerPill(pill); focus(pill); }
  }

  function centerPill(pill) {
    if (!pill || !genreBar.contains(pill)) return;
    const target = pill.offsetLeft - Math.round((genreBar.clientWidth - pill.offsetWidth) / 2);
    const maxScroll = Math.max(0, genreBar.scrollWidth - genreBar.clientWidth);
    genreBar.scrollLeft = Math.max(0, Math.min(maxScroll, target));
  }

  function updateActivePillClasses() {
    const pills = toArray(genreBar.querySelectorAll('.genre-pill[data-genre]'));
    for (let i = 0; i < pills.length; i++) {
      const p = pills[i];
      p.classList.toggle('active', !searchQuery && p.getAttribute('data-genre') === activeGenre);
    }
    const searchPill = genreBar.querySelector('.genre-search span');
    if (searchPill) searchPill.textContent = searchQuery ? 'Buscar: "' + searchQuery + '"' : 'Buscar';
  }

  function openExploreMenu() {
    const items = [
      { label: '🆕 Últimos episodios estrenados', icon: 'live', action: () => app.openPoseidonBrowse('episodios', '🆕 Últimos episodios estrenados') },
      { label: '🎬 Todas las películas (800+ págs)', icon: 'movie', action: () => app.openPoseidonBrowse('peliculas', '🎬 Todas las películas') },
      { label: '🔥 Películas en tendencia semanal', icon: 'movie', action: () => app.openPoseidonBrowse('peliculas/tendencias/semana', '🔥 Películas en tendencia') },
      { label: '⭐ Estrenos recientes', icon: 'movie', action: () => app.openPoseidonBrowse('peliculas/estrenos', '⭐ Estrenos recientes') },
      { label: '📺 Todas las series', icon: 'series', action: () => app.openPoseidonBrowse('series', '📺 Todas las series') },
      { label: '📈 Series en tendencia semanal', icon: 'series', action: () => app.openPoseidonBrowse('series/tendencias/semana', '📈 Series en tendencia') },
      { label: '🎌 Anime y animación', icon: 'anime', action: () => app.openPoseidonBrowse('genero/animacion', '🎌 Anime y animación') }
    ];
    tmdbSections.forEach(entry => {
      items.push({ label: '🌐 ' + entry.title, icon: 'globe', action: () => app.openTmdbBrowse(entry.id, entry.title) });
    });
    app.menu.open({
      title: 'Explorar catálogos completos',
      subtitle: 'Navega páginas completas en vivo desde PoseidonHD y TMDB',
      items
    });
  }

  function normSearchQuery(value) {
    return String(value || '').trim().toLowerCase()
      .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
      .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
      .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n');
  }

  function getLocalSearchMatches(query) {
    const q = String(query || '').trim();
    const list = getPoseidonMoviesSync() || [];
    if (!q) return [];
    const ok = [];
    const blocked = [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (matchesSearchQuery(m.name, q) || matchesSearchQuery(m.overview || m.summary, q) || String(m.year || '') === q) {
        if (hasDirectPoseidonServer(m)) ok.push(m);
        else blocked.push(m);
      }
    }
    return ok.concat(blocked);
  }

  function countLocalMatches(query) {
    return getLocalSearchMatches(query).length;
  }

  function renderLiveModalResults() {
    const prevFocus = getFocused();
    const wasInLiveGrid = !!(prevFocus && liveGrid.contains(prevFocus));
    const prevCardKey = (wasInLiveGrid && prevFocus._item && prevFocus._item.key) || '';
    clear(liveGrid);
    liveRight.scrollTop = 0;
    const q = searchQuery ? searchQuery.trim() : '';
    let pool = [];
    if (!q) {
      pool = (getPoseidonMoviesSync() || []).filter(hasDirectPoseidonServer).slice(0, 8);
    } else {
      const seen = {};
      getLocalSearchMatches(q).concat(liveResults || []).forEach(item => {
        if (item && item.key && !seen[item.key]) {
          seen[item.key] = true;
          pool.push(item);
        }
      });
      pool = pool.slice(0, 12);
    }
    let matchedCard = null;
    pool.forEach((item, i) => {
      const card = itemCard(item);
      card._onEnter = () => {
        closeSearchModal();
        app.open(item, pool, i);
      };
      liveGrid.appendChild(card);
      if (prevCardKey && item.key === prevCardKey) matchedCard = card;
    });
    if (wasInLiveGrid && searchModal.classList.contains('open')) {
      const nextTarget = matchedCard || liveGrid.firstChild || searchInputVal;
      if (nextTarget) focus(nextTarget);
    }
    loadVisibleImages(liveRight);
  }

  function doLiveSearch(q, immediate) {
    clearTimeout(liveSearchTimer);
    liveResults = [];
    if (!q || q.trim().length < 2) return;
    liveSearchTimer = setTimeout(() => {
      const localHits = getLocalSearchMatches(q);
      Promise.all([
        searchPoseidonLive(q).catch(() => []),
        canUseRepelisPlus() ? searchRepelisLive(q, localHits).catch(() => []) : Promise.resolve([])
      ]).then(([results, repelisExtra]) => {
        if (!el.classList.contains('active')) return;
        if (!searchQuery || searchQuery.trim().toLowerCase() !== q.trim().toLowerCase()) return;
        const localKeys = {};
        const seenNames = {};
        (getPoseidonMoviesSync() || []).forEach(m => { localKeys[m.key] = true; });
        localHits.forEach(m => {
          const nk = normSearchQuery(m && (m.seriesName || m.name));
          if (nk) seenNames[nk] = true;
        });
        const merged = [];
        (results || []).forEach(m => {
          if (!m || !m.key || localKeys[m.key]) return;
          localKeys[m.key] = true;
          const nk = normSearchQuery(m.seriesName || m.name);
          if (nk) seenNames[nk] = true;
          merged.push(m);
        });
        (repelisExtra || []).forEach(m => {
          if (!m || !m.key || localKeys[m.key]) return;
          const nk = normSearchQuery(m.seriesName || m.name);
          if (nk && seenNames[nk]) return;
          localKeys[m.key] = true;
          if (nk) seenNames[nk] = true;
          merged.push(m);
        });
        liveResults = merged;
        if (searchModal.classList.contains('open')) {
          const n = countLocalMatches(searchQuery);
          searchStatus.textContent = liveResults.length
            ? (n + ' en catálogo + ' + liveResults.length + ' en vivo · ➡ elige o Ver todos')
            : (n + ' en catálogo para "' + searchQuery.trim() + '"');
          renderLiveModalResults();
          const curInModal = getFocused();
          if (liveResults.length && (!curInModal || (!liveGrid.contains(curInModal) && !searchLeft.contains(curInModal))) && document.activeElement !== searchInputVal && liveGrid.firstChild) {
            focus(liveGrid.firstChild);
          }
          return;
        }
        if (liveResults.length) {
          const cur = getFocused();
          const curInSearchRow = !!(cur && closest(cur, '[data-row="ps:search"]'));
          renderRowsOnly(true);
          if (!curInSearchRow || genreBar.contains(cur) || !rowsEl.contains(getFocused())) focusAfterSearch();
        }
      }).catch(() => {});
    }, immediate ? 0 : 350);
  }

  function setHero(item, row) {
    if (!item || item.key === heroKey) return;
    heroKey = item.key;
    const isMovie = isPosterItem(item);
    const art = isMovie ? (item.art || item.poster) : item.logo;
    el.classList.toggle('hero-movie', isMovie);
    heroBg.style.backgroundImage = art ? 'url("' + art.replace(/"/g, '%22') + '")' : 'none';
    if (art) { heroArt.src = art; heroArt.style.display = ''; } else { heroArt.removeAttribute('src'); heroArt.style.display = 'none'; }
    heroKicker.textContent = 'CARTELERA' + (row ? ' · ' + row.title.toUpperCase() : '');
    heroKicker.className = 'hero-kicker';
    heroTitle.textContent = item.name;
    clear(heroTags);
    itemTags(item).forEach(t => heroTags.appendChild(h('span', { class: 'tag', text: t })));
    const isContinue = !!(row && row.id === 'ps:continue');
    const p = isMovie && getProgress(item.key);
    if (isContinue && item.type === 'episode') {
      heroHint.textContent = (p && (p.readyNext || p.t < 10))
        ? '▶ OK para ver siguiente T' + item.season + ':E' + item.number + ' · ▼ en video o Atrás: episodios y temporadas'
        : '▶ OK para continuar T' + item.season + ':E' + item.number + (p ? ' en ' + formatTime(p.t) : '') + ' · ▼ en video o Atrás: episodios y temporadas';
    } else if (p) {
      heroHint.textContent = 'Te quedaste en ' + formatTime(p.t) + ' de ' + formatTime(p.d) + ' · OK para continuar';
    } else if (item.type === 'series') {
      heroHint.textContent = 'OK para elegir temporada y episodios';
    } else if (item.type === 'episode') {
      heroHint.textContent = 'T' + item.season + ':E' + item.number + ' · OK para abrir serie y ver';
    } else if (!hasDirectPoseidonServer(item)) {
      heroHint.textContent = '⚠ Sin servidor directo para TV · OK para comprobar enlaces en vivo';
    } else {
      const audioSummary = formatLanguagesSummary(item.languages);
      const q = String(item.quality || '').toUpperCase();
      const bits = [];
      if (q) bits.push('Calidad: ' + (q === 'CAM' ? 'En cámara (CAM)' : q));
      if (audioSummary) bits.push('Audio: ' + audioSummary);
      heroHint.textContent = bits.length ? bits.join(' · ') + ' · OK para ver detalles' : 'OK para ver detalles';
    }
  }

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
    const isContinue = row.id === 'ps:continue';
    track.className = track.className.replace(' pending', '');
    row.items.slice(0, ROW_LIMIT).forEach((item, i) => {
      const card = itemCard(item, { continueRow: isContinue });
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

  if (voiceSearchBtn) {
    voiceSearchBtn._onEnter = () => {
      app.voiceSearch();
    };
  }

  searchInputVal._onEnter = () => {
    if (document.activeElement === searchInputVal && searchInputVal.value.trim()) {
      if (app.hideKeyboard) app.hideKeyboard();
      searchInputVal.blur();
      const firstLiveCard = liveGrid.querySelector('.focusable');
      if (firstLiveCard) focus(firstLiveCard);
      else applySearchAndFocus();
      return;
    }
    searchInputVal.focus();
    if (app.showKeyboard) app.showKeyboard();
  };

  function updateTypingSearch(val) {
    searchQuery = val;
    if (searchQuery && searchQuery.trim()) {
      const n = countLocalMatches(searchQuery);
      searchStatus.textContent = n + ' en catálogo para "' + searchQuery.trim() + '" · buscando en vivo…';
    } else {
      searchStatus.textContent = 'Escribe para filtrar el catálogo de la Cartelera';
    }
    doLiveSearch(searchQuery);
    if (searchModal.classList.contains('open')) {
      renderLiveModalResults();
    } else {
      renderRowsOnly(false);
    }
  }

  function applySearchAndFocus() {
    if (app.hideKeyboard) app.hideKeyboard();
    closeSearchModal();
    updateActivePillClasses();
    renderRowsOnly(false);
    focusAfterSearch();
  }

  function onNativeInputChange() {
    if (searchInputVal.value === searchQuery) return;
    if (searchKeyboard) searchKeyboard.setValue(searchInputVal.value);
    updateTypingSearch(searchInputVal.value);
  }

  searchInputVal.addEventListener('input', onNativeInputChange);
  searchInputVal.addEventListener('compositionend', onNativeInputChange);

  searchInputVal.addEventListener('keydown', e => {
    if (e.keyCode === 13 && getFocused() === searchInputVal) {
      e.preventDefault();
      e.stopPropagation();
      applySearchAndFocus();
    }
  });

  const confirmBtn = searchActions.firstChild;
  if (confirmBtn) confirmBtn._onEnter = applySearchAndFocus;

  function openSearchModal() {
    clearTimeout(heroTimer);
    searchModal.classList.add('open');
    searchInputVal.value = searchQuery || '';
    if (!searchKeyboard) {
      searchKeyboard = createKeyboard('search', val => {
        searchInputVal.value = val;
        updateTypingSearch(val);
      });
      searchBox.appendChild(searchKeyboard.el);
    } else {
      searchKeyboard.setValue(searchQuery || '');
    }
    renderLiveModalResults();
    const firstKey = searchKeyboard.el.querySelector('.key.focusable');
    if (firstKey) focus(firstKey);
  }

  function closeSearchModal() {
    if (app.hideKeyboard) app.hideKeyboard();
    if (document.activeElement === searchInputVal) searchInputVal.blur();
    searchModal.classList.remove('open');
  }

  function buildGenrePills() {
    clear(genreBar);

    // Botón de búsqueda rápida
    const searchPill = h('div', { class: 'genre-pill genre-search focusable', tabindex: '-1' }, [
      icon('search'),
      h('span', { text: searchQuery ? 'Buscar: "' + searchQuery + '"' : 'Buscar' })
    ]);
    searchPill._onEnter = openSearchModal;
    genreBar.appendChild(searchPill);

    if (app.canVoice) {
      const voicePill = h('div', { class: 'genre-pill genre-voice focusable', tabindex: '-1' }, [
        icon('mic'),
        h('span', { text: 'Hablar' })
      ]);
      voicePill._onEnter = () => app.voiceSearch();
      genreBar.appendChild(voicePill);
    }

    CARTELERA_GENRES.forEach(g => {
      const isActive = (g.id === activeGenre && !searchQuery);
      const pill = h('div', {
        class: 'genre-pill focusable' + (isActive ? ' active' : ''),
        'data-genre': g.id,
        tabindex: '-1'
      }, [
        h('span', { text: g.label })
      ]);

      pill._onEnter = () => {
        clearTimeout(genrePreviewTimer);
        if (searchQuery || activeGenre !== g.id) {
          searchQuery = '';
          activeGenre = g.id;
          updateActivePillClasses();
          renderRowsOnly(false);
        }
        const firstCard = rowsEl.querySelector('.focusable');
        if (firstCard) focus(firstCard);
      };

      genreBar.appendChild(pill);
    });

    const explorePill = h('div', { class: 'genre-pill genre-explore focusable', tabindex: '-1' }, [
      icon('globe'),
      h('span', { text: 'Explorar todo' })
    ]);
    explorePill._onEnter = openExploreMenu;
    genreBar.appendChild(explorePill);
  }

  function renderRowsOnly(restoreRowFocus) {
    clearTimeout(heroTimer);
    const prev = restoreRowFocus ? screen.lastFocus : null;
    const prevRow = prev && !genreBar.contains(prev) && prev._row ? prev._row.id : null;
    const prevKey = prev && !genreBar.contains(prev) && prev._item ? prev._item.key : null;

    const rows = buildPoseidonRows(getPoseidonMoviesSync(), activeGenre, searchQuery, liveResults, {
      latestMovies: app.data.liveLatestMovies,
      trendingMovies: app.data.liveTrendingMovies,
      premierMovies: app.data.livePremierMovies,
      latestSeries: app.data.liveLatestSeries,
      repelisExclusives: app.data.liveRepelisExclusives,
      episodes: app.data.liveEpisodes,
      trendingSeries: app.data.liveTrendingSeries
    });
    clear(rowsEl);
    rowsEl.scrollTop = 0;
    rows.forEach(r => rowsEl.appendChild(renderRow(r)));
    el.classList.toggle('is-empty', !rows.length);
    if (!rows.length) {
      empty.textContent = searchQuery && searchQuery.trim()
        ? 'No se encontraron títulos para "' + searchQuery.trim() + '"'
        : 'No se encontraron títulos en esta categoría';
    }
    fillAround(rowsEl.firstChild);

    let keptCard = null;
    if (restoreRowFocus && prevRow) {
      const rowEl = rowsEl.querySelector('[data-row="' + prevRow + '"]');
      if (rowEl) {
        fillAround(rowEl);
        const cards = toArray(rowEl.querySelectorAll('.focusable'));
        keptCard = cards.filter(c => c._item && c._item.key === prevKey)[0] || cards[0] || null;
        if (keptCard) screen.lastFocus = keptCard;
      }
    }

    heroKey = null;
    let firstRow = null;
    let firstItem = null;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].items && rows[i].items.length) {
        firstRow = rows[i];
        firstItem = rows[i].items[0];
        break;
      }
    }
    setHero(keptCard ? keptCard._item : firstItem, keptCard && keptCard._row ? keptCard._row : firstRow);
    loadVisibleImages(el);
  }

  function render() {
    const curFocus = getFocused();
    const keepLiveFocus = !!(el.classList.contains('active') && curFocus && el.contains(curFocus) && !searchModal.contains(curFocus));
    const prev = screen.lastFocus;
    const prevInBar = !!(prev && genreBar.contains(prev));
    const prevGenre = prevInBar ? prev.getAttribute('data-genre') : null;
    const prevBarIdx = prevInBar ? toArray(genreBar.querySelectorAll('.genre-pill.focusable')).indexOf(prev) : -1;

    buildGenrePills();
    renderRowsOnly(true);

    if (prevInBar) {
      const pills = toArray(genreBar.querySelectorAll('.genre-pill.focusable'));
      screen.lastFocus = (prevGenre && genreBar.querySelector('[data-genre="' + prevGenre + '"]')) ||
        (prevBarIdx >= 0 ? pills[Math.min(prevBarIdx, pills.length - 1)] : null);
      if (screen.lastFocus) centerPill(screen.lastFocus);
    }

    if (keepLiveFocus) {
      const restore = screen.lastFocus || screen.firstFocus();
      if (restore) focus(restore);
    }
  }

  const screen = {
    name: 'poseidon',
    el,
    lastFocus: null,
    dirty: true,
    mount() {
      if (screen.dirty) {
        render();
        screen.dirty = false;
      }
      if (!tmdbSections.length) loadTmdbManifest().then(manifest => {
        if (!manifest) return;
        const available = TMDB_SECTIONS.filter(entry => manifest.sections[entry.id] && manifest.sections[entry.id].pages > 0);
        if (available.length && !tmdbSections.length) tmdbSections = available;
      });
    },
    refresh() {
      if (screen.dirty) {
        render();
        screen.dirty = false;
      }
    },
    firstFocus() {
      return rowsEl.querySelector('.focusable') || genreBar.querySelector('.genre-pill.active') || genreBar.querySelector('.focusable');
    },
    candidates(current, dir) {
      if (searchModal.classList.contains('open')) {
        if (liveGrid.contains(current)) {
          return toArray(liveGrid.querySelectorAll('.focusable'));
        }
        if (searchLeft.contains(current)) {
          if ((dir === 'left' || dir === 'right') && searchKeyboard && searchKeyboard.el.contains(current)) {
            return toArray(searchKeyboard.el.querySelectorAll('.focusable'));
          }
          return toArray(searchLeft.querySelectorAll('.focusable'));
        }
        return toArray(searchModal.querySelectorAll('.focusable'));
      }

      // Si el foco está en la barra de géneros
      if (genreBar.contains(current)) {
        if (dir === 'left' || dir === 'right') {
          return toArray(genreBar.querySelectorAll('.genre-pill.focusable'));
        }
        if (dir === 'down') {
          const gId = current.getAttribute('data-genre');
          if (gId && (gId !== activeGenre || searchQuery)) {
            clearTimeout(genrePreviewTimer);
            searchQuery = '';
            activeGenre = gId;
            updateActivePillClasses();
            renderRowsOnly(false);
          }
          let rowNode = rowsEl.firstChild;
          while (rowNode) {
            fillAround(rowNode);
            if (rowNode._last && rowNode.contains(rowNode._last)) return [rowNode._last];
            const rowCands = toArray(rowNode.querySelectorAll('.focusable'));
            if (rowCands.length) return rowCands;
            rowNode = rowNode.nextSibling;
          }
        }
        return [];
      }

      // Si el foco está en una fila de películas
      const rowEl = closest(current, '.row');
      if (!rowEl) return null;
      if (dir === 'left' || dir === 'right') {
        return toArray(rowEl.querySelectorAll('.focusable'));
      }

      if (dir === 'up') {
        let prev = rowEl.previousSibling;
        while (prev) {
          fillAround(prev);
          if (prev._last && prev.contains(prev._last)) return [prev._last];
          const prevCands = toArray(prev.querySelectorAll('.focusable'));
          if (prevCands.length) return prevCands;
          prev = prev.previousSibling;
        }
        // Si estamos en la primera fila con elementos y presionamos arriba -> ir a la barra de géneros (o Buscar)
        const targetPill = getUpGenreTarget();
        if (targetPill) {
          centerPill(targetPill);
          return [targetPill];
        }
        return toArray(genreBar.querySelectorAll('.genre-pill.focusable'));
      }

      if (dir === 'down') {
        let next = rowEl.nextSibling;
        while (next) {
          fillAround(next);
          if (next._last && next.contains(next._last)) return [next._last];
          const nextCands = toArray(next.querySelectorAll('.focusable'));
          if (nextCands.length) return nextCands;
          next = next.nextSibling;
        }
        return [];
      }

      return null;
    },
    onEdge(dir, current) {
      if (searchModal.classList.contains('open')) {
        if (dir === 'right' && !liveGrid.contains(current) && liveGrid.firstChild) {
          focus(liveGrid.firstChild);
          return true;
        }
        if (dir === 'left' && liveGrid.contains(current)) {
          const targetLeft = (searchKeyboard && searchKeyboard.el.querySelector('.focusable')) || searchInputVal;
          if (targetLeft) { focus(targetLeft); return true; }
        }
        if (dir === 'up' && liveGrid.contains(current)) {
          focus(searchInputVal);
          return true;
        }
        if (dir === 'left' && !liveGrid.contains(current)) {
          return true;
        }
        return false;
      }
      if (dir === 'up' && (rowsEl.contains(current) || !genreBar.contains(current))) {
        const targetPill = getUpGenreTarget();
        if (targetPill) {
          centerPill(targetPill);
          focus(targetPill);
          return true;
        }
      }
      return false;
    },
    onFocus(elFocused) {
      if (document.activeElement === searchInputVal && elFocused !== searchInputVal) searchInputVal.blur();
      if (searchModal.classList.contains('open')) {
        if (liveGrid.contains(elFocused)) loadVisibleImages(liveRight);
        return;
      }
      if (genreBar.contains(elFocused)) {
        clearTimeout(genrePreviewTimer);
        centerPill(elFocused);
        const gId = elFocused.getAttribute('data-genre');
        if (gId && (gId !== activeGenre || searchQuery)) {
          genrePreviewTimer = setTimeout(() => {
            if (!el.classList.contains('active')) return;
            searchQuery = '';
            activeGenre = gId;
            updateActivePillClasses();
            renderRowsOnly(false);
          }, 180);
        }
        return;
      }
      clearTimeout(genrePreviewTimer);

      const rowEl = closest(elFocused, '.row');
      if (rowEl) {
        rowEl._last = elFocused;
        fillAround(rowEl);
      }
      clearTimeout(imgTimer);
      imgTimer = setTimeout(() => { if (el.classList.contains('active')) loadVisibleImages(el); }, 120);
      if (!elFocused._item) return;
      clearTimeout(heroTimer);
      heroTimer = setTimeout(() => setHero(elFocused._item, elFocused._row), isLiteTV ? 180 : 140);
    },
    onAction(action) {
      if (searchModal.classList.contains('open')) {
        if (action === 'back') {
          if (searchQuery && searchQuery.trim()) {
            applySearchAndFocus();
            return true;
          }
          closeSearchModal();
          const searchPill = genreBar.querySelector('.genre-search');
          if (searchPill) focus(searchPill);
          return true;
        }
      } else if (action === 'back' && searchQuery) {
        clearTimeout(liveSearchTimer);
        searchQuery = '';
        liveResults = [];
        if (searchInputVal) searchInputVal.value = '';
        if (searchKeyboard) searchKeyboard.setValue('');
        updateActivePillClasses();
        renderRowsOnly(false);
        const firstCard = rowsEl.querySelector('.focusable');
        const activePill = genreBar.querySelector('.genre-pill.active') || genreBar.querySelector('.genre-pill.focusable');
        if (firstCard) focus(firstCard);
        else if (activePill) { centerPill(activePill); focus(activePill); }
        return true;
      }
      return false;
    },
    isSearching() {
      return searchModal.classList.contains('open');
    },
    setQuery(text, opts) {
      searchQuery = text;
      if (searchInputVal) searchInputVal.value = text;
      if (searchKeyboard) searchKeyboard.setValue(text);
      if (opts && opts.keepModal && searchModal.classList.contains('open')) {
        const n = countLocalMatches(searchQuery);
        searchStatus.textContent = '🎙️ "' + searchQuery.trim() + '" · ' + n + ' en catálogo, buscando en vivo…';
        renderLiveModalResults();
        doLiveSearch(searchQuery, true);
        if (liveGrid.firstChild) focus(liveGrid.firstChild);
        return;
      }
      closeSearchModal();
      updateActivePillClasses();
      doLiveSearch(searchQuery, true);
      renderRowsOnly(false);
      focusAfterSearch();
    },
    setVoiceStatus(listening, capturedText) {
      if (listening) {
        searchStatus.textContent = '🎙️ Escuchando… di el nombre de una película o serie';
        searchInputVal.placeholder = 'Escuchando tu voz…';
        return;
      }
      searchInputVal.placeholder = 'Escribe aquí o con el teclado en pantalla…';
      if (typeof capturedText === 'string' && capturedText.trim()) {
        searchInputVal.value = capturedText.trim();
        searchStatus.textContent = '🎙️ Capturado: "' + capturedText.trim() + '" · buscando…';
      }
    },
    onRawKey(e) {
      if (document.activeElement === searchInputVal) return false;
      if (searchModal.classList.contains('open') && searchKeyboard) {
        return handlePhysicalKey(e, searchKeyboard);
      }
      return false;
    },
    afterShow() {
      loadVisibleImages(el);
    },
    onHide() {
      clearTimeout(liveSearchTimer);
      clearTimeout(genrePreviewTimer);
      clearTimeout(heroTimer);
      clearTimeout(imgTimer);
      if (document.activeElement === searchInputVal) searchInputVal.blur();
    },
    focusKey(key) {
      toArray(rowsEl.childNodes).forEach(fillRow);
      const card = toArray(rowsEl.querySelectorAll('.focusable')).filter(c => c._item && c._item.key === key)[0];
      if (card) focus(card);
    }
  };

  return screen;
}
