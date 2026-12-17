import test from 'node:test';
import assert from 'node:assert/strict';

// localStorage mínimo para los módulos que guardan estado.
const mem = {};
globalThis.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };

const { parseXmltv, parseXmltvTime } = await import('../src/epg.js');
const { orderForTime, rankByHealth, recordPlayback, isDead, resolveTheme, greeting } = await import('../src/smart.js');
const { buildDominicanRows } = await import('../src/dominican.js');

const XML = `<tv>
  <channel id="Telemicro.dr"><display-name>DR - Telemicro</display-name></channel>
  <channel id="ColorVision.dr"><display-name>DR - Color Visión</display-name></channel>
  <programme start="20261026120000 +0000" stop="20261026130000 +0000" channel="Telemicro.dr"><title lang="es">Noticias Telemicro</title></programme>
  <programme start="20261026130000 +0000" stop="20261026140000 +0000" channel="Telemicro.dr"><title>El Show del Mediodía</title></programme>
  <programme start="20261025000000 +0000" stop="20261025010000 +0000" channel="Telemicro.dr"><title>Viejo</title></programme>
  <programme start="20261026123000 -0400" stop="20261026133000 -0400" channel="ColorVision.dr"><title>Esta Noche Mariasela &amp; amigos</title></programme>
</tv>`;

test('EPG: horas con zona horaria y solo programas vigentes', () => {
  assert.equal(parseXmltvTime('20261026123000', '-0400'), Date.UTC(2026, 9, 26, 16, 30));
  const g = parseXmltv(XML, Date.UTC(2026, 9, 26, 12, 30));
  assert.deepEqual(Object.keys(g).sort(), ['colorvision', 'telemicro']);
  assert.equal(g.telemicro.length, 2);
  assert.equal(g.colorvision[0][2], 'Esta Noche Mariasela & amigos');
});

test('Inicio según la hora: noticias en la mañana, películas de noche, deportes el fin de semana', () => {
  const rows = ['cat:music', 'mv:pluto', 'cat:news', 'cat:sports', 'country:do'].map(id => ({ id }));
  const morning = orderForTime(rows, new Date(2026, 9, 26, 8, 0)).map(r => r.id);
  assert.deepEqual(morning.slice(0, 2), ['country:do', 'cat:news']);
  const night = orderForTime(rows, new Date(2026, 9, 26, 21, 0)).map(r => r.id);
  assert.equal(night[0], 'mv:pluto');
  const saturday = orderForTime(rows, new Date(2026, 9, 31, 9, 0)).map(r => r.id);
  assert.equal(saturday[1], 'cat:sports');
  assert.equal(greeting(new Date(2026, 9, 26, 20, 0)), 'Buenas noches');
});

test('aprende qué canales funcionan', () => {
  const items = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  recordPlayback('c', true);
  ['b', 'b', 'b'].forEach(k => recordPlayback(k, false));
  assert.equal(isDead('b'), true);
  assert.equal(isDead('c'), false);
  assert.deepEqual(rankByHealth(items).map(i => i.key), ['c', 'a', 'b']);
  recordPlayback('b', true);
  assert.equal(isDead('b'), false);
});

test('tema automático: claro de día, oscuro de noche', () => {
  assert.equal(resolveTheme('auto', new Date(2026, 9, 26, 10, 0)), 'light');
  assert.equal(resolveTheme('auto', new Date(2026, 9, 26, 22, 0)), 'dark');
  assert.equal(resolveTheme('dark', new Date(2026, 9, 26, 10, 0)), 'dark');
});

test('apartado RD: los grandes en orden del dial y todos A-Z', () => {
  const ch = (name, cats) => ({ key: name, name, country: 'do', cats: cats || ['general'], quality: '', logo: '' });
  const rows = buildDominicanRows([ch('Color Visión'), ch('Telemicro'), ch('Teleantillas'), ch('Zona Visión'), ch('CDN', ['news'])]);
  assert.equal(rows[0].id, 'rd:big');
  assert.deepEqual(rows[0].items.map(c => c.name), ['Teleantillas', 'Telemicro', 'Color Visión', 'CDN']);
  assert.equal(rows[rows.length - 1].items[0].name, 'CDN');
});

test('EPG: coincidencias de nombre sin falsos positivos', async () => {
  const { useGuide, nowNext } = await import('../src/epg.js');
  const now = Date.now();
  const slot = t => [[now - 60000, now + 600000, t]];
  useGuide({ telemicro: slot('Alondra'), canal7: slot('Comisario Rex'), universaltv: slot('Chicago Fire'), htv: slot('HTV') });
  const ch = name => ({ key: name, name, country: 'do' });
  assert.equal(nowNext(ch('Telemicro Canal 5')).now.title, 'Alondra');
  assert.equal(nowNext(ch('Antena 7')).now.title, 'Comisario Rex');
  assert.equal(nowNext(ch('Canal 70')), null);
  assert.equal(nowNext(ch('Imagen Universal TV')), null);
  assert.equal(nowNext(ch('HTV Live')), null);
  assert.equal(nowNext({ key: 'x', name: 'Telemicro', country: 'mx' }), null);
});

test('EPG de Pluto: por id del canal, con "Después"', async () => {
  const { usePlutoGuide, nowNext, plutoIdOf } = await import('../src/epg.js');
  const now = Date.now();
  const id = '646ccd3681844c000974d6f4';
  usePlutoGuide({ [id]: [[now - 60000, now + 600000, 'Noticias ADN'], [now + 600000, now + 1200000, 'Deportes']] });
  const ch = { key: 'id:' + id, name: 'ADN Noticias', country: 'mx' };
  assert.equal(plutoIdOf(ch), id);
  assert.equal(plutoIdOf({ key: 'id:telemicro.do' }), null);
  const np = nowNext(ch);
  assert.equal(np.now.title, 'Noticias ADN');
  assert.equal(np.next.title, 'Deportes');
  assert.equal(nowNext({ key: 'id:aaaaaaaaaaaaaaaaaaaaaaaa', name: 'Otro', country: 'us' }), null);
  // Canal de una sola serie: en vez de repetir el nombre, el episodio.
  const bb = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  usePlutoGuide({ [bb]: [[now - 60000, now + 600000, 'Blue Bloods', 'T3:E5 · Mentiras']] });
  assert.equal(nowNext({ key: 'id:' + bb, name: 'Blue Bloods', country: 'us' }).now.title, 'T3:E5 · Mentiras');
});

test('versiones, recordatorios, verificados y Sorpréndeme', async () => {
  const { isNewer, isUpdateAvailable, checkUpdate } = await import('../src/remote.js');
  assert.equal(isNewer('0.10.0', '0.9.3'), true);
  assert.equal(isNewer('0.4.0', '0.4.0'), false);
  assert.equal(isNewer('0.3.9', '0.4.0'), false);
  assert.equal(isUpdateAvailable({ version: '1.6.0', build: 50 }, '1.5.0', 72), true);
  assert.equal(isUpdateAvailable({ version: '1.6.0', build: 89 }, '1.6.0', 88), true);
  assert.equal(isUpdateAvailable({ version: '1.6.0', build: 88 }, '1.6.0', 88), false);

  globalThis.window = { location: { protocol: 'file:', hostname: '' } };
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ version: '1.6.0', build: 90 }) });
  try {
    assert.equal(await checkUpdate('1.6.0', 88), '1.6.0 (build 90)');
    assert.equal(await checkUpdate('1.6.0', 90), null);
  } finally {
    globalThis.fetch = oldFetch;
    delete globalThis.window;
  }

  const { toggleReminder, hasReminder, dueReminders } = await import('../src/reminders.js');
  const now = Date.now();
  const ch = { key: 'tm', name: 'Telemicro' };
  assert.equal(toggleReminder(ch, { title: 'Telenoticias', start: now + 30000 }), true);
  assert.equal(hasReminder('tm', now + 30000), true);
  assert.equal(toggleReminder(ch, { title: 'Más tarde', start: now + 3600000 }), true);
  const due = dueReminders(now);
  assert.deepEqual(due.map(r => r.title), ['Telenoticias']);
  assert.equal(hasReminder('tm', now + 30000), false);
  assert.equal(hasReminder('tm', now + 3600000), true);

  const { setVerified, isVerified, rankByHealth, surprise } = await import('../src/smart.js');
  const { shortKey } = await import('../src/catalog.js');
  setVerified([shortKey('ok')]);
  assert.equal(isVerified('ok'), true);
  assert.deepEqual(rankByHealth([{ key: 'nuevo' }, { key: 'ok' }]).map(i => i.key), ['ok', 'nuevo']);
  const chans = [{ key: 'ok', name: 'Noticias', lang: 'es', cats: ['news'] }, { key: 'x', name: 'Otro', lang: 'es', cats: ['news'] }];
  for (let i = 0; i < 20; i++) assert.equal(surprise(chans, [], new Date(2026, 9, 26, 9, 0)).key, 'ok');
});

test('series de Pluto: tarjeta resumida y "Continuar viendo" con un episodio por serie', async () => {
  const { toSeries } = await import('../src/pluto.js');
  const s = toSeries({
    _id: 'abc', name: 'El Capo', genre: 'Telenovela', summary: 'Narco…', seasonsNumbers: [1, 2, 3],
    covers: [{ aspectRatio: '347:500', url: 'https://images.pluto.tv/series/abc/poster.jpg?fill=blur&h=1000&q=75&w=694' }],
    featuredImage: { path: 'https://images.pluto.tv/series/abc/featured.jpg' }
  }, 'Series Latinas');
  assert.equal(s.key, 'pls:abc');
  assert.equal(s.seasons, 3);
  assert.match(s.poster, /w=300/);
  assert.match(s.poster, /h=432/);
  assert.equal(s.kids, false);
  assert.equal(toSeries({ _id: 'k', name: 'Paw', covers: [] }, 'Nick Jr.').kids, true);

  const store = await import('../src/store.js');
  const ep = (n, at) => ({ type: 'episode', key: 'ple:' + n, seriesKey: 'pls:abc', seriesName: 'El Capo', season: 1, number: n, title: 'Ep ' + n });
  store.saveProgress(ep(1), 600, 3000);
  store.saveProgress(ep(2), 120, 3000);
  store.saveProgress({ type: 'movie', key: 'm1', name: 'Peli' }, 300, 5000);
  const cw = store.continueWatching();
  assert.equal(cw.filter(i => i.type === 'episode').length, 1);
  assert.equal(store.lastEpisodeOf('pls:abc').item.key, 'ple:2');
  store.saveProgress(ep(2), 2950, 3000);
  assert.equal(store.isWatched('ple:2'), true);
  assert.equal(store.lastEpisodeOf('pls:abc'), null, 'No debe volver a mostrar episodios viejos tras completar uno posterior');
  store.advanceSeriesProgress(ep(2), ep(3));
  const afterNext = store.lastEpisodeOf('pls:abc');
  assert.ok(afterNext);
  assert.equal(afterNext.item.key, 'ple:3');
  assert.equal(afterNext.readyNext, true);
  assert.equal(store.continueWatching().filter(i => i.seriesKey === 'pls:abc')[0].key, 'ple:3');
  store.clearProgress('ple:3');
  store.clearProgress('m1');
});

test('películas de la API de Pluto: año, género y fila "Estrenos" primero', async () => {
  const { toPlutoMovie } = await import('../src/pluto.js');
  const { buildMovieRows } = await import('../src/vod.js');
  const mk = (id, date, genre) => toPlutoMovie({ _id: id, name: 'P' + id, genre, duration: 5400000, clip: { originalReleaseDate: date },
    stitched: { path: '/stitch/hls/episode/' + id + '/master.m3u8' }, covers: [] });
  const a = mk('a', '2026-01-20T00:00:00Z', 'Romance');
  assert.equal(a.year, '2026');
  assert.deepEqual(a.genres, ['romance']);
  assert.equal(a.key, 'pluto:a');
  assert.equal(a.runtime, 5400);
  const list = [mk('b', '2019-05-01T00:00:00Z', 'Drama'), a, mk('c', '2025-12-19T00:00:00Z', 'Romance'), mk('d', '2021-01-01T00:00:00Z', 'Comedy')];
  const rows = buildMovieRows(list);
  assert.equal(rows[0].id, 'mv:new');
  assert.deepEqual(rows[0].items.map(m => m.name), ['Pa', 'Pc', 'Pd', 'Pb']);
});

test('caché de series v3: compacta y sin perder lo que se muestra', async () => {
  const { toSeries, toPlutoMovie } = await import('../src/pluto.js');
  const s = toSeries({ _id: 's1', name: 'El Capo', genre: 'Telenovela', summary: 'x'.repeat(500), seasonsNumbers: [1, 2],
    covers: [{ aspectRatio: '347:500', url: 'https://images.pluto.tv/series/s1/poster_1.jpg?fill=blur&h=1000&w=694' }],
    featuredImage: { path: 'https://images.pluto.tv/series/s1/featuredImage_1.jpg?fill=blur&w=1600&h=900' } }, 'Series Latinas');
  // La imagen de fondo ya no lleva dos "?" en la URL.
  assert.equal((s.art.match(/\?/g) || []).length, 1);
  assert.match(s.poster, /^https:\/\/images\.pluto\.tv\/series\/s1\/poster_1\.jpg\?/);
  const m = toPlutoMovie({ _id: 'm1', name: 'Amor', genre: 'Romance', duration: 6000000, clip: { originalReleaseDate: '2026-01-20T00:00:00Z' },
    stitched: { path: '/stitch/hls/episode/m1/master.m3u8' }, covers: [{ aspectRatio: '347:500', url: 'https://images.pluto.tv/episodes/m1/poster.jpg?w=694&h=1000' }] });
  assert.equal((m.poster.match(/\?/g) || []).length, 1);
  assert.equal(m.year, '2026');
});

test('orden de filas de series: Series Latinas y novelas antes que "Cine Latino"', async () => {
  const { rowOrder } = await import('../src/pluto.js');
  const names = ['Cine Latino', 'Series Drama', 'Series Latinas', 'Anime Shōnen', 'Telenovelas', 'Cine Terror', 'Documentales'];
  const sorted = names.map((n, i) => [n, rowOrder(n, i)]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
  assert.deepEqual(sorted, ['Series Latinas', 'Telenovelas', 'Series Drama', 'Anime Shōnen', 'Documentales', 'Cine Latino', 'Cine Terror']);
});

test('progreso guarda desde 10s con idioma elegido y se borra con clearProgress', async () => {
  const store = await import('../src/store.js');
  assert.equal(store.state.settings.qualityMode, 'auto');
  store.saveProgress({ type: 'movie', key: 'mv:short', name: 'Corta' }, 5, 3600);
  assert.equal(store.getProgress('mv:short'), null);
  store.saveProgress({ type: 'movie', key: 'mv:ten', name: 'Peli 10s', _actualLang: 'latino' }, 15, 3600);
  const p = store.getProgress('mv:ten');
  assert.ok(p);
  assert.equal(p.t, 15);
  assert.equal(p.lang, 'latino');
  store.saveProgress({ type: 'episode', key: 'ep:pref', seriesKey: 'ser:1', seriesName: 'Mi Serie', season: 2, number: 4, title: 'Cap 4', _preferredLang: 'english' }, 42, 2400);
  assert.equal(store.getProgress('ep:pref').lang, 'english');
  store.clearProgress('mv:ten');
  assert.equal(store.getProgress('mv:ten'), null);
  store.clearProgress('ep:pref');
});

test('streaming adaptativo: buildHlsConfig ajusta buffers y bitrate según TV liviana y modo de red', async () => {
  const { buildHlsConfig, capLevelForSaver } = await import('../src/player-attempts.js');
  const liteAuto = buildHlsConfig({ mode: 'movie', qualityMode: 'auto', isLiteTV: true });
  const androidHd = buildHlsConfig({ mode: 'movie', qualityMode: 'hd', isLiteTV: false });
  const saver = buildHlsConfig({ mode: 'live', qualityMode: 'saver', isLiteTV: true });

  assert.equal(liteAuto.maxBufferLength, 20);
  assert.equal(liteAuto.maxBufferSize, 16 * 1000 * 1000);
  // El techo de calidad lo maneja la app (createQualityGovernor): hls.js, por su cuenta, vacía lo descargado al toparlo.
  assert.equal(liteAuto.capLevelOnFPSDrop, false);
  assert.equal(liteAuto.capLevelToPlayerSize, false);
  assert.equal(liteAuto.abrEwmaDefaultEstimate, 800000);
  assert.equal(liteAuto.testBandwidth, false);
  assert.equal(liteAuto.abrBandWidthFactor, 0.72);
  assert.equal(liteAuto.abrBandWidthUpFactor, 0.55);
  // Internet lento no es servidor caído: un trozo que sigue bajando no se corta a los 16 s.
  assert.ok(liteAuto.fragLoadPolicy.default.maxLoadTimeMs >= 60000);
  assert.ok(liteAuto.fragLoadPolicy.default.maxTimeToFirstByteMs <= 15000);
  assert.equal(liteAuto.fragLoadingTimeOut, undefined);
  assert.equal(liteAuto.abrMaxWithRealBitrate, true);
  assert.equal(liteAuto.maxStarvationDelay, 4);
  assert.equal(liteAuto.nudgeMaxRetry, 5);

  assert.equal(androidHd.maxBufferLength, 45);
  assert.equal(androidHd.abrEwmaDefaultEstimate, 2500000);
  assert.equal(androidHd.capLevelToPlayerSize, false);

  assert.equal(saver.startLevel, 0);
  assert.equal(saver.abrEwmaDefaultEstimate, 350000);
  assert.equal(saver.maxBufferLength, 16);
  assert.equal(saver.liveSyncDurationCount, 3);

  // Retomar baja directo el trozo donde quedó; en vivo no aplica.
  assert.equal(buildHlsConfig({ mode: 'movie', startAt: 600 }).startPosition, 600);
  assert.equal('startPosition' in buildHlsConfig({ mode: 'live', startAt: 600 }), false);
  assert.equal('startPosition' in buildHlsConfig({ mode: 'movie', startAt: 0 }), false);
  // Con la velocidad medida la última vez arranca en la calidad que aguanta (con margen y sin disparates).
  assert.equal(buildHlsConfig({ mode: 'movie', bandwidth: 4000000 }).abrEwmaDefaultEstimate, 3200000);
  assert.equal(buildHlsConfig({ mode: 'movie', bandwidth: 90000000 }).abrEwmaDefaultEstimate, 6000000);
  assert.equal(buildHlsConfig({ mode: 'movie', bandwidth: 1000 }).abrEwmaDefaultEstimate, 350000);

  assert.equal(capLevelForSaver([{ height: 360 }, { height: 480 }, { height: 720 }, { height: 1080 }]), 1);
  assert.equal(capLevelForSaver([{ height: 720 }, { height: 1080 }]), 0);
  assert.equal(capLevelForSaver([{ bitrate: 500000 }, { bitrate: 1500000 }]), 0);
  assert.equal(capLevelForSaver([{ height: 1080 }]), -1);

  const { attemptsFor } = await import('../src/player-attempts.js');
  const u1 = 'https://cdn1.example.com/hls/a/master.m3u8';
  const u2 = 'https://cdn2.example.com/hls/b/master.m3u8';
  assert.deepEqual(attemptsFor([u1, u2], { isTV: true, preferHls: true }), [
    { url: u1, engine: 'hls' },
    { url: u2, engine: 'hls' },
    { url: u1, engine: 'native' },
    { url: u2, engine: 'native' }
  ]);
});

test('OTA Samsung/LG: valida ruta, descarga segura, huella SHA-256 y limpieza', async () => {
  const { createHash } = await import('node:crypto');
  const { validateOtaEntry, downloadAndStageOta, clearOtaUpdate } = await import('../src/remote.js');

  assert.equal(validateOtaEntry('assets/index-legacy-AbC123_-.js'), true);
  assert.equal(validateOtaEntry('https://evil.com/x.js'), false);
  assert.equal(validateOtaEntry('../index.js'), false);
  assert.equal(validateOtaEntry('assets/index.html'), false);
  assert.equal(validateOtaEntry(''), false);

  const bigJs = 'System.register([],function(){return{execute:function(){}}});//' + 'x'.repeat(60000);
  const sha = createHash('sha256').update(bigJs, 'utf8').digest('hex');

  globalThis.window = { location: { protocol: 'file:', hostname: '' } };
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = async u => {
      if (String(u).includes('version.json')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version: '1.11.0', build: 200, entry: 'assets/index-legacy-AbC123_-.js', entrySha256: sha }) };
      }
      if (String(u).includes('assets/index-legacy-AbC123_-.js')) {
        return { ok: true, status: 200, text: async () => bigJs };
      }
      throw new Error('Unexpected fetch: ' + u);
    };

    clearOtaUpdate();
    const res = await downloadAndStageOta('1.10.0', 100);
    assert.equal(res.version, '1.11.0');
    assert.equal(res.entry, 'assets/index-legacy-AbC123_-.js');
    const staged = JSON.parse(globalThis.localStorage.getItem('telelibre:ota'));
    assert.equal(staged.version, '1.11.0');
    assert.equal(staged.build, 200);
    assert.equal(staged.entry, 'assets/index-legacy-AbC123_-.js');
    assert.equal(staged.sha256, sha);
    assert.equal(globalThis.localStorage.getItem('telelibre:ota:justUpdated'), '1');
    assert.equal(globalThis.localStorage.getItem('telelibre:ota:fails'), '0');

    clearOtaUpdate();
    assert.equal(globalThis.localStorage.getItem('telelibre:ota'), null);
    assert.equal(globalThis.localStorage.getItem('telelibre:ota:justUpdated'), null);
    assert.equal(globalThis.localStorage.getItem('telelibre:ota:fails'), null);

    // Rechaza HTML 404 disfrazado
    globalThis.fetch = async u => {
      if (String(u).includes('version.json')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version: '1.11.0', build: 200, entry: 'assets/index-legacy-AbC123_-.js' }) };
      }
      return { ok: true, status: 200, text: async () => '<!doctype html>' + ' '.repeat(60000) };
    };
    await assert.rejects(() => downloadAndStageOta('1.10.0', 100), /incompleto o inválido/i);
    assert.equal(globalThis.localStorage.getItem('telelibre:ota'), null);

    // Rechaza SHA-256 distinto
    globalThis.fetch = async u => {
      if (String(u).includes('version.json')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version: '1.11.0', build: 200, entry: 'assets/index-legacy-AbC123_-.js', entrySha256: '0'.repeat(64) }) };
      }
      return { ok: true, status: 200, text: async () => bigJs };
    };
    await assert.rejects(() => downloadAndStageOta('1.10.0', 100), /integridad/i);
    assert.equal(globalThis.localStorage.getItem('telelibre:ota'), null);
  } finally {
    clearOtaUpdate();
    globalThis.fetch = oldFetch;
    delete globalThis.window;
  }
});

test('Vitrina Top 10 / Estrenos / Series: filtra títulos sin enlaces directos y alterna insignias sin mutar', async () => {
  const { buildShowcaseItems } = await import('../src/smart.js');
  const blockedMovie = {
    key: 'poseidon:blocked',
    type: 'movie',
    src: 'poseidon',
    name: 'Solo Protegidos',
    quality: 'HD',
    poster: 'https://image.tmdb.org/t/p/w342/blocked.jpg',
    servers: { latino: [{ type: 'voe', url: 'https://voe.sx/e/abc', cyberlocker: 'voesx' }] }
  };
  const topMovies = [
    { key: 'poseidon:1', type: 'movie', src: 'poseidon', name: 'Top 1', quality: 'HD', languages: ['latino'], featuredRank: 1, poster: 'p1.jpg', servers: { latino: [{ type: 'vidhide', code: 'a1' }] } },
    { key: 'poseidon:2', type: 'movie', src: 'poseidon', name: 'Top 2', quality: 'HD', languages: ['latino'], featuredRank: 2, poster: 'p2.jpg', servers: { latino: [{ type: 'vidara', code: 'a2' }] } },
    { key: 'poseidon:3', type: 'movie', src: 'poseidon', name: 'Estreno 1', year: 2026, quality: 'HD', languages: ['latino'], poster: 'p3.jpg', servers: { latino: [{ type: 'streamwish', code: 'a3' }] } },
    blockedMovie
  ];
  const liveFeed = {
    trendingMovies: [topMovies[0], topMovies[1]],
    premierMovies: [topMovies[2], { key: 'poseidon:live4', type: 'movie', src: 'poseidon', name: 'Estreno Vivo', slug: 'movies/4/vivo', poster: 'p4.jpg', servers: {} }],
    trendingSeries: [{ key: 'poseidon:serie:10', type: 'series', src: 'poseidon', name: 'Serie Top', poster: 's1.jpg' }],
    latestSeries: [{ key: 'poseidon:serie:11', type: 'series', src: 'poseidon', name: 'Serie Nueva', poster: 's2.jpg' }]
  };
  const res = buildShowcaseItems(topMovies, liveFeed, []);
  assert.ok(res.items.length >= 5 && res.items.length <= 10);
  assert.ok(!res.items.some(x => x.key === 'poseidon:blocked'), 'No debe promocionar títulos con 0 enlaces directos');
  const badgeVals = Object.values(res.badges);
  assert.ok(badgeVals.includes('TOP 10'));
  assert.ok(badgeVals.includes('PELÍCULA NUEVA'));
  assert.ok(badgeVals.includes('SERIE NUEVA'));
  assert.equal('promoBadge' in topMovies[0], false, 'No debe mutar objetos originales');
});

test('recommendations y surprise excluyen películas sin enlaces reproducibles directos', async () => {
  const { recommendations, surprise } = await import('../src/smart.js');
  const mkOk = (id, name) => ({
    key: 'poseidon:' + id,
    type: 'movie',
    src: 'poseidon',
    name,
    lang: 'es',
    genres: ['accion'],
    poster: 'https://img.example/' + id + '.jpg',
    servers: { latino: [{ type: 'vidhide', code: 'ok_' + id }] }
  });
  const blocked = {
    key: 'poseidon:blocked',
    type: 'movie',
    src: 'poseidon',
    name: 'No reproducible',
    lang: 'es',
    genres: ['accion'],
    poster: 'https://img.example/blocked.jpg',
    servers: { latino: [{ type: 'voe', url: 'https://voe.sx/e/onlyprotected', cyberlocker: 'voesx' }] }
  };
  const liked = { type: 'movie', key: 'poseidon:liked', name: 'Base', genres: ['accion'] };
  const pool = [blocked, mkOk('1', 'Accion 1'), mkOk('2', 'Accion 2'), mkOk('3', 'Accion 3')];
  const rows = recommendations([], pool, [], [liked], []);
  assert.ok(rows.length >= 1);
  assert.equal(rows[0].id, 'smart:movies');
  assert.ok(!rows[0].items.some(m => m.key === 'poseidon:blocked'));
  assert.equal(rows[0].items.length, 3);

  let pickedMovie = null;
  for (let i = 0; i < 40; i++) {
    const res = surprise([], [blocked, mkOk('onlyok', 'Reproducible')], new Date(2026, 9, 26, 22, 0));
    if (res) {
      assert.notEqual(res.key, 'poseidon:blocked');
      pickedMovie = res;
    }
  }
  assert.ok(pickedMovie);
});

test('parseVoiceCommand entiende comandos naturales en español sin romper títulos', async () => {
  const { parseVoiceCommand } = await import('../src/smart.js');
  assert.deepEqual(parseVoiceCommand('ponme a Dexter'), { raw: 'ponme a Dexter', query: 'Dexter', autoplay: true, preferType: '' });
  assert.deepEqual(parseVoiceCommand('ponme la serie Monarch'), { raw: 'ponme la serie Monarch', query: 'Monarch', autoplay: true, preferType: 'series' });
  assert.deepEqual(parseVoiceCommand('quiero ver la película La Odisea'), { raw: 'quiero ver la película La Odisea', query: 'La Odisea', autoplay: true, preferType: 'movie' });
  assert.deepEqual(parseVoiceCommand('ponme La Odisea'), { raw: 'ponme La Odisea', query: 'La Odisea', autoplay: true, preferType: '' });
  assert.deepEqual(parseVoiceCommand('búscame El rey Mono 2 en la Cartelera'), { raw: 'búscame El rey Mono 2 en la Cartelera', query: 'El rey Mono 2', autoplay: false, preferType: '' });
  assert.deepEqual(parseVoiceCommand('pon el canal Telemicro por favor'), { raw: 'pon el canal Telemicro por favor', query: 'Telemicro', autoplay: true, preferType: 'live' });
  assert.deepEqual(parseVoiceCommand('Dexter'), { raw: 'Dexter', query: 'Dexter', autoplay: false, preferType: '' });
  assert.deepEqual(parseVoiceCommand('pon la serie nueve once'), { raw: 'pon la serie nueve once', query: '911', autoplay: true, preferType: 'series' });
  assert.deepEqual(parseVoiceCommand('busca Yellowjackets en repelis'), { raw: 'busca Yellowjackets en repelis', query: 'Yellowjackets', autoplay: false, preferType: '' });
});

test('computeSkipPrompt muestra Omitir intro y Siguiente episodio en los tramos correctos', async () => {
  const { computeSkipPrompt } = await import('../src/player-attempts.js');
  // Película (no episodio): nunca muestra omitir intro
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: false, currentTime: 30, duration: 5400, introDismissed: false, introShownSec: 0, hasNext: true, nextDismissed: false }), null);
  // Episodio antes de 5s o muy corto (< 8 min): null
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 3, duration: 2400, introDismissed: false, introShownSec: 0, hasNext: true, nextDismissed: false }), null);
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 20, duration: 300, introDismissed: false, introShownSec: 0, hasNext: true, nextDismissed: false }), null);

  // Intro entre 5s y 210s antes de agotarse 14s de exposición
  const intro = computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 25, duration: 2700, introDismissed: false, introShownSec: 4, hasNext: true, nextDismissed: false });
  assert.deepEqual(intro, { kind: 'intro', jumpSec: 85 });

  // Tras 14s en pantalla o descartado manual, desaparece
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 40, duration: 2700, introDismissed: false, introShownSec: 15, hasNext: true, nextDismissed: false }), null);
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 40, duration: 2700, introDismissed: true, introShownSec: 0, hasNext: true, nextDismissed: false }), null);

  // Créditos en los últimos 95s (episodio >= 10 min) cuando hay siguiente episodio
  const credits = computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 2630, duration: 2700, introDismissed: true, introShownSec: 0, hasNext: true, nextDismissed: false });
  assert.deepEqual(credits, { kind: 'credits', remainingSec: 70 });

  // Episodio corto (8-10 min -> ventana de 45s) y descarte manual o sin siguiente episodio
  const shortCredits = computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 510, duration: 540, introDismissed: true, introShownSec: 0, hasNext: true, nextDismissed: false });
  assert.deepEqual(shortCredits, { kind: 'credits', remainingSec: 30 });
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 2630, duration: 2700, introDismissed: true, introShownSec: 0, hasNext: true, nextDismissed: true }), null);
  assert.equal(computeSkipPrompt({ mode: 'movie', isEpisode: true, currentTime: 2630, duration: 2700, introDismissed: true, introShownSec: 0, hasNext: false, nextDismissed: false }), null);
});

test('v1.17.7: sha256Fallback coincide con Node crypto y OTA sin crypto.subtle valida SHA-256 y desaloja cachés', async () => {
  const { createHash } = await import('node:crypto');
  const { sha256Fallback, downloadAndStageOta, clearOtaUpdate } = await import('../src/remote.js');

  for (const sample of ['', 'abc', 'TeleLibre v1.17.7 · ñ á é í ó ú 🎬🔥', 'x'.repeat(2500)]) {
    const expected = createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(sha256Fallback(sample), expected);
  }

  const bigJs = 'System.register([],function(){return{execute:function(){}}});//' + 'y'.repeat(55000);
  const sha = createHash('sha256').update(bigJs, 'utf8').digest('hex');

  const oldFetch = globalThis.fetch;
  const oldStorage = globalThis.localStorage;
  const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const otaMem = new Map();
  const quotaMax = 1600;
  const usedChars = () => [...otaMem].reduce((n, [k, v]) => n + k.length + v.length, 0);
  globalThis.localStorage = {
    get length() { return otaMem.size; },
    key: i => [...otaMem.keys()][i],
    getItem: k => (otaMem.has(k) ? otaMem.get(k) : null),
    setItem(k, v) {
      const s = String(v);
      const prev = otaMem.has(k) ? k.length + otaMem.get(k).length : 0;
      if (usedChars() - prev + k.length + s.length > quotaMax) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      otaMem.set(k, s);
    },
    removeItem: k => { otaMem.delete(k); }
  };
  globalThis.localStorage.setItem('telelibre:cache:big', 'c'.repeat(1500));
  globalThis.window = { location: { protocol: 'file:', hostname: '' } };
  if (cryptoDesc && cryptoDesc.configurable) {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  }

  try {
    globalThis.fetch = async u => {
      if (String(u).includes('version.json')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version: '1.17.8', build: 250, entry: 'assets/index-legacy-Ota177.js', entrySha256: sha }) };
      }
      if (String(u).includes('assets/index-legacy-Ota177.js')) {
        return { ok: true, status: 200, text: async () => bigJs };
      }
      throw new Error('Unexpected fetch: ' + u);
    };

    const res = await downloadAndStageOta('1.17.7', 200);
    assert.equal(res.version, '1.17.8');
    assert.equal(otaMem.has('telelibre:cache:big'), false, 'Debe desalojar caché para hacer espacio a telelibre:ota');
    assert.equal(JSON.parse(otaMem.get('telelibre:ota')).sha256, sha);

    // Con payload alterado debe rechazar incluso sin crypto.subtle
    clearOtaUpdate();
    globalThis.fetch = async u => {
      if (String(u).includes('version.json')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version: '1.17.8', build: 250, entry: 'assets/index-legacy-Ota177.js', entrySha256: sha }) };
      }
      return { ok: true, status: 200, text: async () => bigJs + '/*tamper*/' };
    };
    await assert.rejects(() => downloadAndStageOta('1.17.7', 200), /integridad/i);
  } finally {
    clearOtaUpdate();
    if (cryptoDesc && cryptoDesc.configurable) {
      Object.defineProperty(globalThis, 'crypto', cryptoDesc);
    }
    globalThis.localStorage = oldStorage;
    globalThis.fetch = oldFetch;
    delete globalThis.window;
  }
});

test('v1.17.8: handlePhysicalKey preserva mayúsculas en url, checkUpdate lanza sin red e isOnline valida HTTP 204/2xx', async () => {
  const oldFetch = globalThis.fetch;
  const oldXhr = globalThis.XMLHttpRequest;
  const oldDoc = globalThis.document;

  const mkNode = () => {
    const node = {
      children: [],
      attributes: {},
      className: '',
      textContent: '',
      setAttribute(k, v) { this.attributes[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter(x => x !== c); },
      get firstChild() { return this.children[0] || null; },
      get lastChild() { return this.children[this.children.length - 1] || null; }
    };
    return node;
  };
  globalThis.document = {
    createElement: () => mkNode(),
    createTextNode: t => ({ textContent: String(t) })
  };

  try {
    const { createKeyboard, handlePhysicalKey } = await import('../src/ui/keyboard.js');
    let urlOut = '';
    const urlKb = createKeyboard('url', v => { urlOut = v; });
    assert.equal(urlKb.preserveCase, true);
    handlePhysicalKey({ key: 'A', keyCode: 65 }, urlKb);
    handlePhysicalKey({ key: 'b', keyCode: 66 }, urlKb);
    handlePhysicalKey({ key: 'C', keyCode: 67 }, urlKb);
    assert.equal(urlOut, 'AbC', 'Teclado de URL debe preservar mayúsculas');

    let searchOut = '';
    const searchKb = createKeyboard('search', v => { searchOut = v; });
    assert.equal(searchKb.preserveCase, false);
    handlePhysicalKey({ key: 'A', keyCode: 65 }, searchKb);
    handlePhysicalKey({ key: 'b', keyCode: 66 }, searchKb);
    handlePhysicalKey({ key: 'C', keyCode: 67 }, searchKb);
    assert.equal(searchOut, 'abc', 'Teclado de búsqueda mantiene minúsculas');

    // checkUpdate con throwOnError rechaza ante caída de red (para no mentir "Ya tienes la última versión")
    const { checkUpdate } = await import('../src/remote.js');
    const { isOnline } = await import('../src/net.js');
    globalThis.fetch = async () => { throw new Error('sin internet'); };
    assert.equal(await checkUpdate('1.17.7', 100), null);
    await assert.rejects(() => checkUpdate('1.17.7', 100, { throwOnError: true }), /sin internet/i);

    // isOnline debe rechazar portales cautivos (HTTP 200 en generate_204) y códigos 5xx
    let mode = 'captive';
    let aborted = 0;
    globalThis.XMLHttpRequest = class {
      open(m, u) { this._url = u; }
      abort() { aborted++; if (this.onabort) this.onabort(); }
      send() {
        setTimeout(() => {
          if (this._url.includes('generate_204')) {
            this.status = mode === 'captive' ? 200 : 204;
            if (this.onload) this.onload();
          } else if (mode === 'captive') {
            this.status = 502;
            if (this.onload) this.onload();
          } else {
            // Queda colgado hasta abortar al ganar generate_204
          }
        }, 5);
      }
    };
    assert.equal(await isOnline(1000), false, 'Portal cautivo 200 en generate_204 no es online real');

    mode = 'real';
    assert.equal(await isOnline(1000), true, 'HTTP 204 en generate_204 debe confirmar conexión');
    assert.ok(aborted >= 1, 'Debe abortar la petición hermana al confirmar online');
  } finally {
    if (oldDoc === undefined) delete globalThis.document;
    else globalThis.document = oldDoc;
    if (oldXhr === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = oldXhr;
    globalThis.fetch = oldFetch;
  }
});
