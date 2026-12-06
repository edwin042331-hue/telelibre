// Ficha de película: póster, datos, sinopsis y acciones (Reanudar / Desde el inicio / Mi lista).
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { focus, getFocused } from './focus.js';
import { itemTags, formatTime } from './format.js';
import { getProgress, isFavorite, toggleFavorite } from '../store.js';
import { resolveMovie } from '../vod.js';
import { hasPoseidonSource, getPoseidonMoviesSync, searchPoseidonLive } from '../poseidon.js';
import { fetchLiveServers } from '../resolvers.js';

export function createDetailScreen(app) {
  const bg = h('div', { class: 'detail-bg' });
  const poster = h('img', { class: 'detail-poster', alt: '' });
  const title = h('h1', { class: 'detail-title' });
  const tags = h('div', { class: 'tags' });
  const desc = h('p', { class: 'detail-desc' });
  const progressBar = h('div', { class: 'progress big' }, h('div', { class: 'progress-fill' }));
  const progressText = h('div', { class: 'detail-progress-text' });
  const actions = h('div', { class: 'actions' });
  const el = h('section', { class: 'screen detail-screen' }, [
    bg, h('div', { class: 'detail-shade' }),
    h('div', { class: 'detail-body' }, [poster, h('div', { class: 'detail-info' }, [title, tags, progressBar, progressText, actions, desc])])
  ]);

  let movie = null;
  let list = [];
  let index = 0;
  let resolved = null;
  let token = 0;
  let selectedLang = 'latino';
  let userPickedLang = false;
  let tmdbMatch = null;
  let tmdbState = 'idle';

  function getAvailableLangs() {
    if (!movie) return [];
    if (Array.isArray(movie.languages) && movie.languages.length > 0) return movie.languages;
    if (movie.servers && typeof movie.servers === 'object') return Object.keys(movie.servers);
    return [];
  }

  function formatLangLabel(lang) {
    if (lang === 'latino') return 'Audio: Latino';
    if (lang === 'castellano' || lang === 'spanish') return 'Audio: Castellano';
    if (lang === 'english') return 'Audio: Inglés';
    if (lang === 'subtitulado') return 'Audio: Subtitulado';
    return 'Audio: ' + lang.charAt(0).toUpperCase() + lang.slice(1);
  }

  function button(iconName, label, onEnter, primary) {
    const b = h('div', { class: 'btn focusable' + (primary ? ' primary' : '') }, [icon(iconName), h('span', { text: label })]);
    b._onEnter = onEnter;
    return b;
  }

  function renderTags() {
    clear(tags);
    itemTags(movie).forEach(t => tags.appendChild(h('span', { class: 'tag', text: t })));
  }

  function preserveFocusAndRender() {
    const cur = getFocused();
    let idx = -1;
    if (cur && actions.contains(cur)) {
      for (let i = 0; i < actions.children.length; i++) {
        if (actions.children[i] === cur) { idx = i; break; }
      }
    }
    renderActions();
    if (idx >= 0 && el.classList.contains('active') && actions.children.length) {
      focus(actions.children[Math.min(idx, actions.children.length - 1)]);
    }
  }

  function openTmdbMatch(found) {
    if (!found) return;
    if (found.type === 'series') app.replace('show', { series: found });
    else app.replace('detail', { item: found, list: [found], index: 0 });
  }

  function checkTmdbAvailability(selected, my) {
    const key = 'poseidon:' + (selected.type === 'series' ? 'serie:' : '') + selected.tmdbId;
    const local = getPoseidonMoviesSync().filter(item => item.key === key)[0];
    if (local) {
      tmdbMatch = local;
      tmdbState = 'found';
      renderActions();
      return;
    }
    tmdbState = 'checking';
    renderActions();
    searchPoseidonLive(selected.name).then(results => {
      const found = results.filter(item => item.key === key)[0];
      if (found || !selected.originalName || selected.originalName === selected.name) return found;
      return searchPoseidonLive(selected.originalName).then(extra => extra.filter(item => item.key === key)[0]);
    }).then(found => {
      if (my !== token || movie !== selected) return;
      tmdbMatch = found || null;
      tmdbState = found ? 'found' : 'missing';
      preserveFocusAndRender();
    }).catch(() => {
      if (my !== token || movie !== selected) return;
      tmdbMatch = null;
      tmdbState = 'error';
      preserveFocusAndRender();
    });
  }

  function renderActions() {
    clear(actions);
    const hasStream = movie.src !== 'tmdb' && (movie.src !== 'poseidon' || hasPoseidonSource(movie));
    const p = hasStream ? getProgress(movie.key) : null;

    if (movie.src === 'tmdb') {
      if (tmdbState === 'found' && tmdbMatch) {
        const label = tmdbMatch.type === 'series' ? 'Ver temporadas y episodios' : 'Ver ahora en Películas Edwin';
        actions.appendChild(button('play', label, () => openTmdbMatch(tmdbMatch), true));
      } else if (tmdbState === 'checking') {
        actions.appendChild(button('search', 'Comprobando disponibilidad en Edwin…', () => {
          app.toast('Buscando en Películas Edwin…');
        }, true));
      } else {
        actions.appendChild(button('search', 'Sin video en Edwin · Reintentar', () => {
          checkTmdbAvailability(movie, token);
        }, true));
      }
    } else if (!hasStream) {
      actions.appendChild(button('clock', 'Próximamente en Películas Edwin', () => {
        app.toast('Este título aún no tiene enlaces de video disponibles.');
      }, true));
    } else {
      const play = start => app.playMovie(movie, list, index, resolved, start, selectedLang);
      const main = p ? button('play', 'Reanudar ' + formatTime(p.t), () => play(p.t), true) : button('play', 'Ver ahora', () => play(0), true);
      actions.appendChild(main);
      if (p) actions.appendChild(button('restart', 'Desde el inicio', () => play(0)));
    }

    const langs = getAvailableLangs();
    if (langs.length > 1) {
      if (langs.indexOf(selectedLang) < 0) selectedLang = langs[0];
      actions.appendChild(button('globe', formatLangLabel(selectedLang), () => {
        userPickedLang = true;
        const nextIdx = (langs.indexOf(selectedLang) + 1) % langs.length;
        selectedLang = langs[nextIdx];
        app.toast('Audio: ' + formatLangLabel(selectedLang).replace('Audio: ', ''));
        renderActions();
        focus(actions.children[actions.children.length - 2] || actions.firstChild);
      }));
    }

    const fav = isFavorite(movie.key);
    actions.appendChild(button(fav ? 'check' : 'plus', fav ? 'En Mi lista' : 'Mi lista', () => {
      app.toast(toggleFavorite(movie) ? 'Agregada a Mi lista' : 'Quitada de Mi lista');
      app.markDirty();
      renderActions();
      focus(actions.lastChild);
    }));
    progressBar.style.display = p ? '' : 'none';
    progressText.textContent = p ? 'Quedan ' + formatTime(p.d - p.t) : '';
    if (p) progressBar.firstChild.style.width = Math.round(100 * p.t / p.d) + '%';
    screen.lastFocus = null;
  }

  function refreshPoseidonLive(selected, my) {
    if (!selected || !selected.slug) return;
    if (selected._liveCheckedAt && Date.now() - selected._liveCheckedAt < 10 * 60 * 1000) return;
    const langsNow = getAvailableLangs();
    const needsUpgrade = langsNow.length === 0 || (selected.quality || '').toUpperCase() === 'CAM' || langsNow.indexOf('latino') < 0;
    if (!needsUpgrade) return;
    fetchLiveServers(selected.slug, 5500).then(fresh => {
      if (my !== token || movie !== selected) return;
      selected._liveCheckedAt = Date.now();
      if (!fresh || typeof fresh !== 'object') return;
      const freshKeys = Object.keys(fresh).filter(k => Array.isArray(fresh[k]) && fresh[k].length > 0);
      if (!freshKeys.length) return;
      const merged = Object.assign({}, selected.servers || {});
      let hasHd = (selected.quality || '').toUpperCase() === 'HD';
      freshKeys.forEach(k => {
        merged[k] = fresh[k];
        if (fresh[k].some(s => String(s && s.quality || '').toUpperCase() === 'HD')) hasHd = true;
      });
      selected.servers = merged;
      const order = ['latino', 'castellano', 'spanish', 'english', 'subtitulado'];
      const mergedLangs = [];
      order.forEach(k => { if (Array.isArray(merged[k]) && merged[k].length > 0) mergedLangs.push(k); });
      Object.keys(merged).forEach(k => { if (mergedLangs.indexOf(k) < 0 && Array.isArray(merged[k]) && merged[k].length > 0) mergedLangs.push(k); });
      if (mergedLangs.length) selected.languages = mergedLangs;
      if (hasHd) selected.quality = 'HD';
      if (!userPickedLang && mergedLangs.indexOf('latino') >= 0) selectedLang = 'latino';
      renderTags();
      preserveFocusAndRender();
    }).catch(() => {});
  }

  const screen = {
    name: 'detail',
    el,
    lastFocus: null,
    mount(params) {
      movie = params.item;
      list = params.list || [movie];
      index = params.index || 0;
      resolved = null;
      userPickedLang = false;
      tmdbMatch = null;
      tmdbState = 'idle';
      const available = getAvailableLangs();
      selectedLang = available.indexOf('latino') >= 0 ? 'latino' : (available.length > 0 ? available[0] : 'latino');
      const my = ++token;
      bg.style.backgroundImage = 'url("' + (movie.art || movie.poster) + '")';
      poster.src = movie.poster;
      title.textContent = movie.name;
      renderTags();
      renderActions();
      // Poseidon: catálogo de estrenos HD con sinopsis precargada.
      if (movie.src === 'tmdb') {
        desc.textContent = movie.overview || 'Ficha informativa de TMDB. Comprobando disponibilidad en Películas Edwin…';
        checkTmdbAvailability(movie, my);
        return;
      }
      if (movie.src === 'poseidon') {
        resolved = null;
        desc.textContent = movie.overview || movie.summary || 'Abre esta película para consultar los servidores disponibles.';
        refreshPoseidonLive(movie, my);
        return;
      }
      // Película del catálogo de la API de Pluto: la URL se arma con la sesión al reproducir.
      if (movie.path) {
        resolved = null;
        desc.textContent = movie.summary || 'Película gratuita con anuncios, cortesía de Pluto TV.';
        return;
      }
      // Pluto (lista M3U) ya trae la URL de reproducción; Internet Archive necesita consultar la ficha.
      if (movie.direct) {
        resolved = { urls: movie.urls, subtitles: [], description: '', duration: 0 };
        desc.textContent = 'Película gratuita con anuncios, cortesía de Pluto TV.';
        return;
      }
      desc.textContent = 'Cargando sinopsis…';
      // La ficha completa (MP4, subtítulos, sinopsis) se pide al abrir, no en la carga inicial.
      resolveMovie(movie).then(r => {
        if (my !== token) return;
        resolved = r;
        desc.textContent = r.description ? r.description.slice(0, 600) + (r.description.length > 600 ? '…' : '') : '';
        if (!r.urls.length) desc.textContent = 'Esta película no tiene un video compatible en este momento.';
      }, () => {
        if (my === token) desc.textContent = '';
      });
    },
    // Al volver del reproductor se actualiza el botón "Reanudar".
    refresh() {
      if (movie) renderActions();
    },
    firstFocus() {
      return actions.firstChild;
    }
  };
  return screen;
}
