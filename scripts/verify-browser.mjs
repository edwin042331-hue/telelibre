// Verificación E2E real del bundle compilado (dist/index.html) en Chromium/Edge headless (file:// igual que Android TV).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

async function waitPort(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/json/list');
      const list = await r.json();
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('No se pudo conectar por CDP al navegador headless');
}

async function waitFor(evalJs, pred, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await evalJs();
    if (pred(val)) return val;
    await new Promise(r => setTimeout(r, intervalMs || 500));
  }
  return await evalJs();
}

async function main() {
  const distHtml = resolve('dist/index.html');
  if (!existsSync(distHtml)) {
    throw new Error('Falta dist/index.html. Ejecuta npm run build antes.');
  }
  const browser = findBrowser();
  if (!browser) {
    throw new Error('No se encontró Edge/Chrome instalado para verificar en navegador.');
  }

  const profileDir = mkdtempSync(join(tmpdir(), 'tl-e2e-'));
  const port = 9335;
  const proc = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-web-security',
    '--allow-file-access-from-files',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    pathToFileURL(distHtml).href
  ], { stdio: 'ignore' });

  const exceptions = [];
  let ws = null;
  try {
    const page = await waitPort(port);
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 1;
    const pending = new Map();
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        exceptions.push(JSON.stringify(msg.params.exceptionDetails));
      }
    };
    const send = (method, params = {}) => new Promise(res => {
      const cid = id++;
      pending.set(cid, res);
      ws.send(JSON.stringify({ id: cid, method, params }));
    });
    const evalJson = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      const raw = r.result && r.result.result && r.result.result.value;
      return raw ? JSON.parse(raw) : null;
    };

    await send('Runtime.enable');

    // 1. Esperar arranque de TeleLibre
    const boot = await waitFor(
      () => evalJson(`JSON.stringify({ active: !!(document.querySelector('.screen.active')), diag: JSON.parse(localStorage.getItem('telelibre:diag') || '[]') })`),
      v => v && v.active,
      15000
    );
    if (!boot || !boot.active) throw new Error('La app no arrancó en dist/index.html');
    console.log('PASS | Arranque bundle file:// | diag=' + (boot.diag || []).length);

    // 1a. Si aparece la pantalla de perfiles congelados (Edwin y Lumi), verificar y entrar en Edwin
    const profileCheck = await evalJson(`(function(){
      var scr = document.querySelector('.profiles-screen.active');
      if (!scr) return JSON.stringify({ shown: false });
      var names = Array.prototype.slice.call(scr.querySelectorAll('.profile:not(.add) .profile-name')).map(function(n){ return n.textContent; });
      var hasAdd = !!scr.querySelector('.profile.add');
      var edwin = scr.querySelector('.profile:not(.add)');
      if (edwin && edwin._onEnter) edwin._onEnter();
      return JSON.stringify({ shown: true, names: names, hasAdd: hasAdd });
    })()`);
    if (profileCheck && profileCheck.shown) {
      if (profileCheck.hasAdd) throw new Error('No debería mostrarse "Agregar perfil" con perfiles congelados');
      if (profileCheck.names.indexOf('Edwin') < 0 || profileCheck.names.indexOf('Lumi') < 0) {
        throw new Error('Faltan perfiles Edwin y Lumi: ' + JSON.stringify(profileCheck));
      }
      console.log('PASS | Perfiles congelados Edwin y Lumi | ' + JSON.stringify(profileCheck.names));
    }

    // 1b. Verificar fila Top 10 / Estrenos estilo Prime Video en Inicio
    const showcaseState = await waitFor(
      () => evalJson(`(function(){
        var row = document.querySelector('[data-row="home:showcase"]');
        var badges = row ? Array.prototype.slice.call(row.querySelectorAll('.promo-badge')).map(function(b){ return b.textContent; }) : [];
        return JSON.stringify({ exists: !!row, count: badges.length, badges: badges.slice(0, 6) });
      })()`),
      v => v && v.exists && v.count >= 3,
      8000
    );
    if (!showcaseState || !showcaseState.exists || showcaseState.count < 3) {
      throw new Error('No se renderizó la vitrina Top 10 / Estrenos en Inicio: ' + JSON.stringify(showcaseState));
    }
    console.log('PASS | Vitrina Inicio Top 10/Estrenos | badges=' + JSON.stringify(showcaseState.badges));

    // 2. Entrar a la Cartelera y deslizar por pestañas de género
    await send('Runtime.evaluate', { expression: `document.querySelector('[data-nav="poseidon"]')._onEnter()` });
    const poseidonReady = await waitFor(
      () => evalJson(`JSON.stringify({ cards: document.querySelectorAll('.poseidon-screen .card.movie').length, pills: document.querySelectorAll('.poseidon-screen .genre-pill').length })`),
      v => v && v.cards > 0 && v.pills >= 10,
      10000
    );
    if (!poseidonReady || !poseidonReady.cards) throw new Error('No cargaron tarjetas en la Cartelera');

    // 2b. Verificar cero solapamiento entre hero-hint y barra de géneros (incluso con título largo)
    const overlapCheck = await evalJson(`(function(){
      var scr = document.querySelector('.poseidon-screen');
      var title = scr.querySelector('.hero-title');
      var tags = scr.querySelector('.tags');
      var hint = scr.querySelector('.hero-hint');
      var bar = scr.querySelector('.genre-bar-wrap');
      var origTitle = title.textContent;
      var origTags = tags.innerHTML;
      title.textContent = 'Las nuevas desventuras de Cliff Booth y el regreso extendido';
      tags.innerHTML = '<span class="tag">2026</span><span class="tag">★ 7.9</span><span class="tag">CAM</span><span class="tag">2 h 15 min</span><span class="tag">Acción</span><span class="tag">Suspenso</span>';
      var hintRect = hint.getBoundingClientRect();
      var barRect = bar.getBoundingClientRect();
      var ok = hintRect.bottom <= barRect.top;
      title.textContent = origTitle;
      tags.innerHTML = origTags;
      return JSON.stringify({ ok: ok, hintBottom: Math.round(hintRect.bottom), barTop: Math.round(barRect.top) });
    })()`);
    if (!overlapCheck || !overlapCheck.ok) {
      throw new Error('Solapamiento detectado entre hero-hint y genre-bar-wrap: ' + JSON.stringify(overlapCheck));
    }
    console.log('PASS | Hero sin solapamiento sobre barra de géneros | hintBottom=' + overlapCheck.hintBottom + ' <= barTop=' + overlapCheck.barTop);

    // Simular deslizamiento en barra de géneros
    await send('Runtime.evaluate', {
      expression: `(function(){
        var pills = document.querySelectorAll('.poseidon-screen .genre-pill[data-genre]');
        if (pills[1]) { window.__telelibreKey('up'); window.__telelibreKey('right'); window.__telelibreKey('right'); pills[0]._onEnter(); }
      })()`
    });
    await new Promise(r => setTimeout(r, 800));
    console.log('PASS | Cartelera y barra de géneros | cards=' + poseidonReady.cards + ' pills=' + poseidonReady.pills);

    // 2c. Verificar búsqueda en vivo dentro del modal + Arriba/Atrás en la Cartelera
    await send('Runtime.evaluate', {
      expression: `(function(){
        var pill = document.querySelector('.poseidon-screen .genre-search');
        if (pill && pill._onEnter) pill._onEnter();
        var inp = document.querySelector('.cartelera-native-input');
        if (inp) {
          inp.value = 'breaking bad';
          inp.dispatchEvent(new Event('input'));
        }
      })()`
    });
    const liveModalCards = await waitFor(
      () => evalJson(`JSON.stringify({ open: !!document.querySelector('.cartelera-search-modal.open'), cards: document.querySelectorAll('.cartelera-live-grid .card').length })`),
      v => v && v.open && v.cards > 0,
      7000,
      300
    );
    if (!liveModalCards || !liveModalCards.open || !liveModalCards.cards) {
      throw new Error('No aparecieron tarjetas en vivo dentro del buscador sin pulsar Atrás: ' + JSON.stringify(liveModalCards));
    }
    const carteleraSearchUp = await evalJson(`(function(){
      document.querySelector('.cartelera-search-actions .btn.primary')._onEnter();
      var focusedBefore = document.querySelector('.focused');
      var inRow = !!(focusedBefore && focusedBefore.closest('.poseidon-screen .rows'));
      window.__telelibreKey('up');
      var after1 = document.querySelector('.focused');
      var reachedBar = !!(after1 && after1.closest('.genre-bar'));
      if (!reachedBar) {
        window.__telelibreKey('up');
        after1 = document.querySelector('.focused');
        reachedBar = !!(after1 && after1.closest('.genre-bar'));
      }
      var isSearchPill = !!(after1 && after1.classList.contains('genre-search'));
      window.__telelibreKey('back');
      var stayPoseidon = !!document.querySelector('.poseidon-screen.active');
      var searchTxt = (document.querySelector('.poseidon-screen .genre-search span') || {}).textContent || '';
      return JSON.stringify({
        ok: reachedBar && isSearchPill && stayPoseidon && searchTxt === 'Buscar',
        liveCards: ${liveModalCards.cards},
        inRow: inRow,
        isSearchPill: isSearchPill,
        stayPoseidon: stayPoseidon,
        searchTxt: searchTxt
      });
    })()`);
    if (!carteleraSearchUp || !carteleraSearchUp.ok) {
      throw new Error('Fallo navegación Arriba/Atrás tras búsqueda en la Cartelera: ' + JSON.stringify(carteleraSearchUp));
    }
    await new Promise(r => setTimeout(r, 400));
    console.log('PASS | Búsqueda en la Cartelera -> Arriba vuelve a Buscar y Atrás limpia búsqueda | ' + JSON.stringify(carteleraSearchUp));

    // 3. Abrir película real (asegurando una con año numérico y servidores directos) y reproducir
    const moviePick = await evalJson(`(function(){
      var cards = Array.prototype.slice.call(document.querySelectorAll('.poseidon-screen .card.movie'));
      var hasDirect = function(m) {
        if (!m || !m.servers) return false;
        return Object.keys(m.servers).some(function(k) {
          return Array.isArray(m.servers[k]) && m.servers[k].some(function(s) {
            return s && (s.type === 'vidhide' || s.type === 'vidara' || s.type === 'streamwish');
          });
        });
      };
      var card = cards.find(function(c){ return c._item && c._item.type === 'movie' && typeof c._item.year === 'number' && hasDirect(c._item); }) || cards.find(function(c){ return c._item && c._item.type === 'movie'; });
      if (!card) return JSON.stringify(null);
      var info = { name: card._item.name, year: card._item.year };
      card._onEnter();
      return JSON.stringify(info);
    })()`);
    if (!moviePick) throw new Error('No se encontró película en la Cartelera');

    const playBtn = await waitFor(
      () => evalJson(`JSON.stringify({ ok: !!document.querySelector('.detail-screen.active .btn.primary') })`),
      v => v && v.ok,
      6000
    );
    if (!playBtn || !playBtn.ok) throw new Error('No abrió la ficha de detalle de ' + moviePick.name);
    await send('Runtime.evaluate', { expression: `document.querySelector('.detail-screen .btn.primary')._onEnter()` });

    const moviePlayState = await waitFor(
      () => evalJson(`(function(){
        var p = document.querySelector('.player');
        var v = document.querySelector('video');
        var err = (document.querySelector('.player-error') || {}).textContent || '';
        return JSON.stringify({
          open: !!(p && p.classList.contains('open')),
          playing: !!(p && p.classList.contains('playing')),
          readyState: v ? v.readyState : 0,
          currentTime: v ? v.currentTime : 0,
          err: err,
          toast: (document.querySelector('.toast') || {}).textContent || ''
        });
      })()`),
      v => v && v.open && (v.readyState >= 2 || v.playing || v.currentTime > 0 || v.err),
      28000,
      500
    );
    if (!moviePlayState || !moviePlayState.open || moviePlayState.err || moviePlayState.readyState < 2) {
      throw new Error('Fallo reproduciendo película "' + moviePick.name + '": ' + JSON.stringify(moviePlayState));
    }
    console.log('PASS | Reproducción real película (' + moviePick.name + ', year=' + moviePick.year + ') | readyState=' + moviePlayState.readyState + ' playing=' + moviePlayState.playing);

    // Salir del reproductor y volver a la Cartelera
    await send('Runtime.evaluate', { expression: `window.__telelibreKey('stop');` });
    await new Promise(r => setTimeout(r, 400));
    await send('Runtime.evaluate', { expression: `window.__telelibreKey('back');` });
    await new Promise(r => setTimeout(r, 400));

    // 4. Probar ficha de Serie + cambio de temporada + reproducción real de episodio
    await send('Runtime.evaluate', {
      expression: `(function(){
        var p = document.querySelector('.poseidon-screen .genre-pill[data-genre="series"]');
        if (p && p._onEnter) p._onEnter();
      })()`
    });
    const seriesCardReady = await waitFor(
      () => evalJson(`JSON.stringify({ ok: !!document.querySelector('.poseidon-screen .card.movie') })`),
      v => v && v.ok,
      6000
    );
    if (!seriesCardReady || !seriesCardReady.ok) throw new Error('No apareció tarjeta de serie');
    const seriesName = await evalJson(`(function(){
      var cards = Array.prototype.slice.call(document.querySelectorAll('.poseidon-screen .card.movie'));
      var card = cards.find(function(c){ return c._item && c._item.type === 'series' && /rookie|dexter|monarch/i.test(c._item.name); }) || cards[0];
      card._onEnter();
      return JSON.stringify(card._item.name);
    })()`);

    const epReady = await waitFor(
      () => evalJson(`JSON.stringify({ eps: document.querySelectorAll('.show-screen.active .ep').length, seasons: document.querySelectorAll('.show-screen.active .season').length })`),
      v => v && v.eps > 0,
      10000
    );
    if (!epReady || !epReady.eps) throw new Error('No cargaron episodios de la serie ' + seriesName);
    await send('Runtime.evaluate', { expression: `document.querySelector('.show-screen .ep')._onEnter()` });

    const epPlayState = await waitFor(
      () => evalJson(`(function(){
        var p = document.querySelector('.player');
        var v = document.querySelector('video');
        var err = (document.querySelector('.player-error') || {}).textContent || '';
        return JSON.stringify({
          open: !!(p && p.classList.contains('open')),
          playing: !!(p && p.classList.contains('playing')),
          readyState: v ? v.readyState : 0,
          err: err
        });
      })()`),
      v => v && v.open && (v.readyState >= 2 || v.playing || v.err),
      20000,
      500
    );
    if (!epPlayState || !epPlayState.open || epPlayState.err || epPlayState.readyState < 2) {
      throw new Error('Fallo reproduciendo episodio de "' + seriesName + '": ' + JSON.stringify(epPlayState));
    }
    console.log('PASS | Reproducción real episodio (' + seriesName + ', ' + epReady.seasons + ' temps) | readyState=' + epPlayState.readyState + ' playing=' + epPlayState.playing);

    // 4b. Verificar cajón de episodios y temporadas dentro del reproductor (▼ -> Atrás mantiene video -> Stop regresa a ficha)
    await send('Runtime.evaluate', { expression: `window.__telelibreKey('down');` });
    const epDrawer = await waitFor(
      () => evalJson(`JSON.stringify({
        open: !!document.querySelector('.player.eplist-on'),
        tabs: document.querySelectorAll('.eplist .ep-tab').length,
        rows: document.querySelectorAll('.eplist .eprow').length
      })`),
      v => v && v.open && v.rows > 0,
      3000,
      150
    );
    if (!epDrawer || !epDrawer.open || !epDrawer.rows) {
      throw new Error('No abrió el selector de episodios/temporadas dentro del reproductor: ' + JSON.stringify(epDrawer));
    }
    await send('Runtime.evaluate', { expression: `window.__telelibreKey('back');` });
    await new Promise(r => setTimeout(r, 250));
    const afterDrawerBack = await evalJson(`JSON.stringify({
      drawerOpen: !!document.querySelector('.player.eplist-on'),
      playerOpen: !!document.querySelector('.player.open')
    })`);
    if (!afterDrawerBack || afterDrawerBack.drawerOpen || !afterDrawerBack.playerOpen) {
      throw new Error('Atrás en cajón de episodios cerró el reproductor: ' + JSON.stringify(afterDrawerBack));
    }
    console.log('PASS | Cajón rápido episodios/temporadas en video | tabs=' + epDrawer.tabs + ' rows=' + epDrawer.rows);

    // Salir del reproductor -> regresa a la ficha de serie; luego Buscar global -> Arriba regresa al campo de búsqueda
    await send('Runtime.evaluate', { expression: `window.__telelibreKey('stop');` });
    await new Promise(r => setTimeout(r, 300));
    const backToShow = await evalJson(`!!document.querySelector('.show-screen.active')`);
    if (!backToShow) throw new Error('Al salir del episodio no quedó activa la ficha de la serie');
    await send('Runtime.evaluate', { expression: `document.querySelector('[data-nav="search"]')._onEnter()` });
    await new Promise(r => setTimeout(r, 300));
    const globalSearchUp = await evalJson(`(function(){
      var q = document.querySelector('.search-screen .search-query');
      if (!q) return JSON.stringify({ ok: false, reason: 'no query input' });
      q.value = 'odisea';
      q.dispatchEvent(new Event('input'));
      return new Promise(function(resolve){
        setTimeout(function(){
          var firstRes = document.querySelector('.search-screen .results .focusable');
          if (!firstRes) { resolve(JSON.stringify({ ok: false, reason: 'no results' })); return; }
          firstRes.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          window.__telelibreKey('up');
          var focused = document.querySelector('.focused');
          for (var i = 0; i < 4 && focused && !focused.classList.contains('search-query'); i++) {
            window.__telelibreKey('up');
            focused = document.querySelector('.focused');
          }
          var upOk = !!(focused && focused.classList.contains('search-query'));
          firstRes.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          window.__telelibreKey('back');
          var afterBack = document.querySelector('.focused');
          var backOk = !!document.querySelector('.search-screen.active') && !!(afterBack && afterBack.classList.contains('search-query'));
          resolve(JSON.stringify({ ok: upOk && backOk, upOk: upOk, backOk: backOk }));
        }, 450);
      });
    })()`);
    if (!globalSearchUp || !globalSearchUp.ok) {
      throw new Error('Fallo navegación Arriba/Atrás en Buscar global: ' + JSON.stringify(globalSearchUp));
    }
    console.log('PASS | Búsqueda global -> Arriba y Atrás vuelven al buscador');

    const finalDiag = await evalJson(`localStorage.getItem('telelibre:diag') || '[]'`);
    if (exceptions.length || (finalDiag && finalDiag.length)) {
      throw new Error('Errores JS en runtime: exceptions=' + JSON.stringify(exceptions) + ' diag=' + JSON.stringify(finalDiag));
    }
    console.log('PASS | 0 excepciones JS y 0 errores en diag');
  } finally {
    if (ws) try { ws.close(); } catch {}
    proc.kill();
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error('FAIL | verify:browser |', err.message);
  process.exit(1);
});
