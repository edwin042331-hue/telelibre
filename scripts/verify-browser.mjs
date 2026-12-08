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
      () => evalJson(`JSON.stringify({ active: !!(document.querySelector('.screen.active')), diag: JSON.parse(localStorage.getItem('telelibre:diag:errors') || '[]') })`),
      v => v && v.active,
      15000
    );
    if (!boot || !boot.active) throw new Error('La app no arrancó en dist/index.html');
    console.log('PASS | Arranque bundle file:// | diag=' + (boot.diag || []).length);

    // 2. Entrar a Películas Edwin y deslizar por pestañas de género
    await send('Runtime.evaluate', { expression: `document.querySelector('[data-nav="poseidon"]')._onEnter()` });
    const poseidonReady = await waitFor(
      () => evalJson(`JSON.stringify({ cards: document.querySelectorAll('.poseidon-screen .card.movie').length, pills: document.querySelectorAll('.poseidon-screen .genre-pill').length })`),
      v => v && v.cards > 0 && v.pills >= 10,
      10000
    );
    if (!poseidonReady || !poseidonReady.cards) throw new Error('No cargaron tarjetas en Películas Edwin');

    // Simular deslizamiento en barra de géneros
    await send('Runtime.evaluate', {
      expression: `(function(){
        var pills = document.querySelectorAll('.poseidon-screen .genre-pill[data-genre]');
        if (pills[1]) { window.__telelibreKey('up'); window.__telelibreKey('right'); window.__telelibreKey('right'); pills[0]._onEnter(); }
      })()`
    });
    await new Promise(r => setTimeout(r, 800));
    console.log('PASS | Películas Edwin y barra de géneros | cards=' + poseidonReady.cards + ' pills=' + poseidonReady.pills);

    // 3. Abrir película real (asegurando una con año numérico y servidores) y reproducir
    const moviePick = await evalJson(`(function(){
      var cards = Array.prototype.slice.call(document.querySelectorAll('.poseidon-screen .card.movie'));
      var card = cards.find(function(c){ return c._item && c._item.type === 'movie' && typeof c._item.year === 'number' && c._item.servers && Object.keys(c._item.servers).length > 0; }) || cards.find(function(c){ return c._item && c._item.type === 'movie'; });
      if (!card) return JSON.stringify(null);
      var info = { name: card._item.name, year: card._item.year };
      card._onEnter();
      return JSON.stringify(info);
    })()`);
    if (!moviePick) throw new Error('No se encontró película en Películas Edwin');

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
      20000,
      500
    );
    if (!moviePlayState || !moviePlayState.open || moviePlayState.err || moviePlayState.readyState < 2) {
      throw new Error('Fallo reproduciendo película "' + moviePick.name + '": ' + JSON.stringify(moviePlayState));
    }
    console.log('PASS | Reproducción real película (' + moviePick.name + ', year=' + moviePick.year + ') | readyState=' + moviePlayState.readyState + ' playing=' + moviePlayState.playing);

    // Salir del reproductor y volver a Películas Edwin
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

    const finalDiag = await evalJson(`localStorage.getItem('telelibre:diag:errors') || '[]'`);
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
