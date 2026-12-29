import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INITIAL_POSEIDON_MOVIES, buildPoseidonRows, formatPoseidonMovie, hasPoseidonSource, hasDirectPoseidonServer, loadPoseidonBrowsePage, loadPoseidonLatestEpisodes, refreshPoseidonSeriesSeasons, parsePoseidonHomeMovies, syncPoseidonCatalogItem, autoUpgradeCamFromLiveFeed, matchesSearchQuery, getPoseidonCatalogStatus } from '../src/poseidon.js';
import { resolveDood, resolvePoseidon, resolvePoseidonUrls, resolveVidara, resolveVidHide, resolveStreamWish, resolveRepelisPlus, resolveCuevanaS3, canUseCuevanaS3, extractVimeosForm, parseVimeosPlaybackResponse, parseCuevanaEmbedLangs, pickBestCuevanaPost, resolveSingleDescriptor, searchRepelisLive, inspectRepelisTitle, loadRepelisLiveFeed, refreshPoseidonUrls, unpackDeanEdwards, fetchLiveServers, probePoseidonLanguages, probePoseidonHealth, isVidHideHost, extractVidHideCode, findSlugLive, isResolvableServer, deriveQualityFromServers, deriveQualityForLang, hasPendingCamUpgrade, isCamQualityTag, isHdQualityTag, resetResolverHealth, reportStreamStall, isHostCooled, extractBalancedJsonObject, decodeNuploadPage, normalizeRepelisSlug, extractRepelisGatewayUrl, encryptEarnSharing, decryptEarnSharing } from '../src/resolvers.js';
import { inspectMediaStatus, healPoseidonItem } from '../src/engine.js';
import { itemTags } from '../src/ui/format.js';
import { attemptsFor, PROVIDER_ATTEMPT_ORDER } from '../src/player-attempts.js';
import { normalizeGenres, parseStreamTarget, needsCatalogRefresh, mergeCatalogEntry, sortRefreshCandidates, hasDirectCatalogServer } from '../scripts/upgrade-poseidon-catalog.mjs';
import { buildMovieRows } from '../src/vod.js';
import { state } from '../src/store.js';
import * as store from '../src/store.js';
import { recordTrace, recentTrace, clearTrace } from '../src/diag.js';

test('Poseidon: catálogo inicial contiene estrenos válidos y metadatos correctos', () => {
  assert.ok(INITIAL_POSEIDON_MOVIES.length >= 8, 'Debe tener al menos 8 estrenos iniciales');
  INITIAL_POSEIDON_MOVIES.forEach(m => {
    assert.ok(m.key.startsWith('poseidon:'), `Key inválida: ${m.key}`);
    assert.equal(m.type, 'movie');
    assert.equal(m.src, 'poseidon');
    assert.ok(m.name && m.name.length > 2, `Nombre inválido en ${m.key}`);
    assert.ok(m.poster && m.poster.startsWith('https://'), `Poster inválido en ${m.key}`);
    assert.ok(m.art && m.art.startsWith('https://'), `Art inválido en ${m.key}`);
    assert.ok(Array.isArray(m.regions), `Regions debe ser un arreglo en ${m.key}`);
    assert.equal(typeof m.subs, 'boolean', `Subs debe ser booleano en ${m.key}`);
    assert.ok(m.year >= 1900 && m.year <= 2030, `Año inválido en ${m.key}`);
    assert.ok(Array.isArray(m.genres) && m.genres.length > 0, `Géneros vacíos en ${m.key}`);
    assert.ok(
      m.stream.startsWith('vidara:') || m.stream.startsWith('vidhide:') || m.stream.startsWith('streamwish:') || m.stream.startsWith('dood:') || m.stream.startsWith('http'),
      `Stream inválido en ${m.key}: ${m.stream}`
    );
  });
});

test('Poseidon: buildMovieRows integra películas de Poseidon sin lanzar excepciones por regions', () => {
  assert.doesNotThrow(() => {
    const rows = buildMovieRows(INITIAL_POSEIDON_MOVIES);
    assert.ok(Array.isArray(rows));
  }, 'buildMovieRows no debe fallar al recibir películas de Poseidon');
});

test('Poseidon: formatPoseidonMovie asigna valores por defecto seguros ante objetos incompletos', () => {
  const incomplete = { key: 'poseidon:test', name: 'Test Movie' };
  const formatted = formatPoseidonMovie(incomplete);
  assert.equal(formatted.type, 'movie');
  assert.equal(formatted.src, 'poseidon');
  assert.equal(formatted.lang, 'es');
  assert.ok(Array.isArray(formatted.regions));
  assert.ok(Array.isArray(formatted.genres));
  assert.equal(formatted.subs, false);
});

test('Cartelera: exploración pagina sin cargar temporadas ni inventar calidad', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(url);
    const series = url.includes('/series/');
    const item = {
      TMDbId: series ? '42' : '17',
      titles: { name: series ? 'Serie animada' : 'Película animada' },
      url: { slug: series ? 'series/42/serie-animada' : 'movies/17/pelicula-animada' },
      images: { poster: 'https://image.tmdb.org/t/p/original/poster.jpg' },
      rate: { average: 8.34 },
      runtime: 112,
      genres: [{ name: 'Animación' }],
      seasons: [{ number: 1, episodes: [{ number: 1 }] }]
    };
    const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: { pages: 3, movies: [item] } } }) + '</script>';
    return { ok: true, text: async () => html };
  };
  try {
    const movies = await loadPoseidonBrowsePage('genero/animacion', 2);
    const shows = await loadPoseidonBrowsePage('series/tendencias/semana', 1);
    const trendingMovies = await loadPoseidonBrowsePage('peliculas/tendencias/semana', 1);
    assert.equal(requested[0], 'https://www.poseidonhd2.co/genero/animacion/page/2');
    assert.equal(movies.totalPages, 3);
    assert.equal(movies.items[0].type, 'movie');
    assert.equal(shows.items[0].type, 'series');
    assert.equal(shows.items[0].poster, 'https://image.tmdb.org/t/p/w342/poster.jpg');
    assert.equal(shows.items[0].quality, undefined);
    assert.equal(shows.items[0].seasons, undefined);
    assert.equal(movies.items[0].rating, 8.3);
    assert.equal(movies.items[0].runtime, 6720, 'La duración remota en minutos se convierte a segundos');
    assert.equal(trendingMovies.items[0].type, 'movie');
    await assert.rejects(loadPoseidonBrowsePage('../admin', 1));
    await assert.rejects(loadPoseidonBrowsePage('series', -1));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Poseidon: buildPoseidonRows agrupa por estrenos y géneros sin romper', () => {
  const rows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.ok(rows.length >= 3, 'Debe generar al menos 3 filas temáticas');
  assert.equal(rows[0].id, 'ps:tendencias');
  assert.ok(rows.some(r => r.id === 'ps:estrenos'), 'Debe incluir fila de todos los estrenos');

  // Filas deben tener IDs únicos
  const ids = new Set(rows.map(r => r.id));
  assert.equal(ids.size, rows.length, 'Los IDs de filas deben ser únicos');
});

test('Poseidon: interruptor en Ajustes desactiva las filas si está en false', () => {
  state.settings.sources.poseidon = false;
  const rowsDisabled = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.equal(rowsDisabled.length, 0, 'No debe devolver filas si está desactivado');

  state.settings.sources.poseidon = true;
  const rowsEnabled = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.ok(rowsEnabled.length > 0, 'Debe devolver filas cuando está activado');
});

test('Poseidon: resolveDood genera URL con 10 dígitos aleatorios y timestamp', async () => {
  const cdnBase = 'https://dp602xo.cloudatacdn.com/u5kj7aot/cjqqf1vjsv~?token=234sb3ryt10m';
  const resolved = await resolveDood(cdnBase);

  assert.ok(resolved.startsWith('https://dp602xo.cloudatacdn.com/u5kj7aot/cjqqf1vjsv~'));
  assert.ok(resolved.includes('token=234sb3ryt10m'));
  assert.ok(resolved.includes('&expiry='));

  // Verificar que los 10 dígitos se hayan intercalado
  const regex = /cjqqf1vjsv~(\d{10})\?token=/;
  assert.ok(regex.test(resolved), 'Debe contener exactamente 10 dígitos antes del query token');
});

test('Poseidon: resolvePoseidon enruta URLs directas HTTP de inmediato', async () => {
  const direct = 'https://cdn.example.com/hls/master.m3u8';
  const res = await resolvePoseidon({ stream: direct });
  assert.equal(res, direct);
});

test('Poseidon: resolvePoseidon soporta multi-idioma y cascada de servidores', async () => {
  const movieMulti = {
    key: 'poseidon:test_multi',
    servers: {
      latino: [
        { type: 'invalido', url: '' }, // Debe fallar y pasar al siguiente
        { type: 'direct', url: 'https://cdn.example.com/latino.mp4' }
      ],
      castellano: [
        { type: 'direct', url: 'https://cdn.example.com/castellano.mp4' }
      ],
      english: [
        { type: 'direct', url: 'https://cdn.example.com/english.mp4' }
      ]
    }
  };

  const resLatino = await resolvePoseidon(movieMulti, 'latino');
  assert.equal(resLatino, 'https://cdn.example.com/latino.mp4');

  const resCastellano = await resolvePoseidon(movieMulti, 'castellano');
  assert.equal(resCastellano, 'https://cdn.example.com/castellano.mp4');

  const resEnglish = await resolvePoseidon(movieMulti, 'english');
  assert.equal(resEnglish, 'https://cdn.example.com/english.mp4');
});

test('Poseidon: buildPoseidonRows crea filas dedicadas para 2026, Series y Sagas', () => {
  const sampleData = [
    { key: 'poseidon:1', name: 'El sorprendente Hombre Araña', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:2', name: 'Spider-Man Sin Camino a Casa', year: 2021, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:3', name: 'Estreno Futurista', year: 2026, quality: 'CAM', type: 'movie', genres: ['scifi'] },
    { key: 'poseidon:4', name: 'VisionQuest', year: 2026, quality: 'HD', type: 'series', genres: ['series'], seasons: [] }
  ];

  const rows = buildPoseidonRows(sampleData);
  const rowIds = rows.map(r => r.id);

  assert.ok(rowIds.includes('ps:estrenos'), 'Debe incluir fila de todos los estrenos');
  assert.ok(rowIds.includes('ps:y2026'), 'Debe incluir fila de 2026');
  assert.ok(rowIds.includes('ps:series'), 'Debe incluir fila de series');
  assert.ok(rowIds.includes('ps:sagas'), 'Debe incluir fila de sagas y superhéroes');
});

test('Poseidon: unpackDeanEdwards desempaqueta correctamente scripts empaquetados', () => {
  const packed = "eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c]);return p;}('1 0=\"2\";',3,3,'stream|var|https'.split('|'),0,{}))";
  const unpacked = unpackDeanEdwards(packed);
  assert.equal(unpacked, 'var stream="https";');
  assert.equal(unpackDeanEdwards("}('x',1,1,'x'.split('|')"), null, 'Una base inválida no debe colgar la TV');
});

test('Cartelera: el respaldo de reproducción conserva primero el mismo idioma', async () => {
  const urls = await resolvePoseidonUrls({ servers: {
    latino: ['https://cdn.example/latino-1.mp4', 'https://cdn.example/latino-2.mp4'],
    english: ['https://cdn.example/english.mp4']
  } }, 'latino');
  assert.deepEqual(urls, ['https://cdn.example/latino-1.mp4', 'https://cdn.example/latino-2.mp4']);
  const soloLatino = await resolvePoseidonUrls({ servers: {
    latino: ['https://cdn.example/latino.mp4'],
    english: ['https://cdn.example/english.mp4']
  } }, 'latino');
  assert.deepEqual(soloLatino, ['https://cdn.example/latino.mp4'], 'No debe cambiar a inglés al fallar el video latino');
});

test('Cartelera: filtrado por género y búsqueda de texto dentro del módulo', () => {
  const sampleData = [
    { key: 'poseidon:1', name: 'El sorprendente Hombre Araña', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:2', name: 'Spider-Man Sin Camino a Casa', year: 2021, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:3', name: 'Estreno Futurista', year: 2026, quality: 'CAM', type: 'movie', genres: ['scifi'] },
    { key: 'poseidon:4', name: 'Terror en la Noche', year: 2026, quality: 'HD', type: 'movie', genres: ['terror'] }
  ];

  // Filtro por acción
  const rowsAccion = buildPoseidonRows(sampleData, 'accion');
  assert.ok(rowsAccion.length > 0, 'Debe devolver filas para acción');
  assert.ok(rowsAccion.some(r => r.id === 'ps:acc_all'), 'Debe incluir fila completa de acción');

  // Filtro por año 2026
  const rows2026 = buildPoseidonRows(sampleData, '2026');
  assert.ok(rows2026.some(r => r.id === 'ps:y2026_all'), 'Debe incluir fila completa de 2026');

  // Búsqueda dentro del módulo
  const rowsSearch = buildPoseidonRows(sampleData, 'all', 'Futurista');
  assert.equal(rowsSearch[0].id, 'ps:search');
  assert.equal(rowsSearch[0].items.length, 1);
  assert.equal(rowsSearch[0].items[0].name, 'Estreno Futurista');
});

test('Cartelera: una película hallada en vivo se puede abrir y buscar sin acentos', () => {
  const live = { key: 'poseidon:live', name: 'La última odisea', type: 'movie', slug: 'movies/7/la-ultima-odisea', servers: {} };
  assert.equal(hasPoseidonSource(live), true);
  assert.equal(hasPoseidonSource({ key: 'poseidon:empty', servers: {} }), false);
  assert.deepEqual(buildPoseidonRows([live], 'all', 'ultima')[0].items, [live]);
});

test('Cartelera: recuperación en vivo acepta películas y episodios y conserva los cinco lockers', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  const types = ['voesx', 'doodstream', 'streamwish', 'vidhide', 'vidara'];
  const embeds = ['https://voe.sx/e/abc', 'https://doodstream.com/e/abc', 'https://streamwish.to/e/abc', 'https://vidhidepro.com/v/abc', 'https://vidara.to/e/abc'];
  const videos = { latino: [{ cyberlocker: 'desconocido', result: 'https://invalid.example/player.php?h=x' }].concat(
    types.map((cyberlocker, i) => ({ cyberlocker, result: 'https://player.poseidonhd2.co/player.php?h=x' + i, quality: 'HD' }))
  ) };
  globalThis.fetch = async url => {
    requested.push(String(url));
    if (String(url).indexOf('player.php') >= 0) {
      const i = Number(String(url).split('h=x')[1]);
      return { ok: true, text: async () => 'var url = "' + embeds[i] + '";' };
    }
    const pageProps = String(url).indexOf('/episodio/') >= 0 ? { thisEpisode: { videos } } : { thisMovie: { videos } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    const movie = await fetchLiveServers('/pelicula/7/prueba');
    const episode = await fetchLiveServers('series/7/prueba/seasons/1/episodes/2');
    assert.equal(movie.latino.length, 5);
    assert.equal(episode.latino.length, 5);
    assert.ok(movie.latino.some(s => s.type === 'vidara'));
    assert.ok(requested.includes('https://www.poseidonhd2.co/pelicula/7/prueba'));
    assert.ok(requested.includes('https://www.poseidonhd2.co/serie/7/prueba/temporada/1/episodio/2'));
    assert.ok(!requested.some(url => url.indexOf('invalid.example') >= 0));
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: un VidHide vencido se reemplaza por un HLS latino obtenido en vivo', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  const playerUrl = 'https://player.poseidonhd2.co/player.php?h=fresh';
  const freshUrl = 'https://cdn.example/fresh.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    requested.push(String(url));
    if (String(url).indexOf('/v/dead') >= 0) return { ok: true, text: async () => 'File is no longer available' };
    if (String(url).indexOf('/v/fresh') >= 0) return { ok: true, text: async () => packed };
    if (String(url) === freshUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (String(url) === playerUrl) return { ok: true, text: async () => 'var url = "https://vidhidepro.com/v/fresh";' };
    const pageProps = { thisMovie: { videos: { latino: [{ cyberlocker: 'vidhide', result: playerUrl, quality: 'HD' }] } } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    const movie = { slug: 'movies/7/prueba', servers: { latino: [{ type: 'vidhide', code: 'dead' }] } };
    assert.deepEqual(await resolvePoseidonUrls(movie, 'latino'), [freshUrl]);
    assert.equal(movie.servers.latino[0].code, 'fresh');
    assert.equal(requested.filter(url => url.indexOf('/pelicula/7/prueba') >= 0).length, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: un fallo durante la reproducción renueva el HLS aunque el código VidHide no cambie', async () => {
  const oldFetch = globalThis.fetch;
  const code = 'samecode123';
  const playerUrl = 'https://player.poseidonhd2.co/player.php?h=renew';
  let stream = 'https://cdn.example/expired.m3u8';
  globalThis.fetch = async url => {
    if (String(url).indexOf('/v/' + code) >= 0) {
      const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + stream + "'.split('|')))";
      return { ok: true, text: async () => packed };
    }
    if (String(url) === stream) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (String(url) === playerUrl) return { ok: true, text: async () => 'var url = "https://vidhidepro.com/v/' + code + '";' };
    const pageProps = { thisMovie: { videos: { latino: [{ cyberlocker: 'vidhide', result: playerUrl, quality: 'HD' }] } } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    assert.equal(await resolveVidHide(code), stream);
    stream = 'https://cdn.example/renewed.m3u8';
    const item = { slug: 'movies/7/prueba', servers: { latino: [{ type: 'vidhide', code }] } };
    assert.deepEqual(await refreshPoseidonUrls(item, 'latino'), [stream]);
    assert.equal(item.servers.latino[0].code, code);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: una actualización de enlaces se aplica aunque no cambie el número de títulos', async () => {
  const oldFetch = globalThis.fetch;
  const catalog = [{ key: 'poseidon:1', name: 'Uno', type: 'movie' }, { key: 'poseidon:2', name: 'Dos', type: 'movie' }];
  let remote = JSON.stringify(catalog);
  globalThis.fetch = async url => ({ ok: true, text: async () => String(url).indexOf('poseidon.json') === 2 ? JSON.stringify(catalog, null, 2) : remote });
  try {
    const mod = await import('../src/poseidon.js?catalog-refresh-regression');
    await mod.loadPoseidonCatalog();
    let updates = 0;
    await mod.refreshPoseidonRemote(() => { updates++; });
    assert.equal(updates, 0, 'La misma información con otro formato no debe repintar la TV');
    remote = JSON.stringify([{ key: 'poseidon:1', name: 'Uno actualizado', type: 'movie' }, catalog[1]]);
    await mod.refreshPoseidonRemote(() => { updates++; });
    assert.equal(updates, 1);
    assert.equal(mod.getPoseidonMoviesSync()[0].name, 'Uno actualizado');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: el catálogo conserva las cinco series de Dexter y La Odisea latina', () => {
  const catalog = JSON.parse(readFileSync(new URL('../public/poseidon.json', import.meta.url), 'utf8'));
  const expected = new Map([
    ['Dexter', [8, 96]], ['Dexter: New Blood', [1, 10]],
    ['Dexter: Pecado Original', [1, 10]], ['Dexter: Resurrección', [2, 13]],
    ['El laboratorio de Dexter', [2, 93]]
  ]);
  for (const [name, [seasonCount, episodeCount]] of expected) {
    const series = catalog.find(item => item.name === name && item.type === 'series');
    assert.ok(series, name + ' debe estar en el catálogo');
    assert.equal(series.seasons.length, seasonCount, name + ': temporadas');
    assert.equal(series.seasons.reduce((n, s) => n + s.episodes.length, 0), episodeCount, name + ': episodios');
  }
  const odyssey = catalog.find(item => item.key === 'poseidon:1368337');
  assert.equal(odyssey.servers.latino[0].code, 'rqkzgx2yzq23');
});

test('Resolvers: espejos VidHide (filelions/dhtpre) tienen prioridad 0 y recuperan slug faltante por TMDbId', async () => {
  assert.equal(isVidHideHost('https://filelions.to/v/fz9d2ysr8bma'), true);
  assert.equal(isVidHideHost('https://dhtpre.com/e/xyz987'), true);
  assert.equal(extractVidHideCode('https://filelions.to/v/fz9d2ysr8bma'), 'fz9d2ysr8bma');
  assert.equal(extractVidHideCode('https://dhtpre.com/e/xyz987'), 'xyz987');

  const oldFetch = globalThis.fetch;
  const freshUrl = 'https://cdn.example/monarch-latino.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/search?q=')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { movies: [{ TMDbId: '999001', titles: { name: 'Película Sin Slug' }, url: { slug: 'movies/999001/pelicula-sin-slug' } }] } }
        }) + '</script>'
      };
    }
    if (u.includes('/pelicula/999001/pelicula-sin-slug')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [
              { cyberlocker: 'vidara', result: 'https://player.poseidonhd2.co/player.php?h=va1', quality: 'HD' },
              { cyberlocker: 'vidhide', result: 'https://player.poseidonhd2.co/player.php?h=vh1', quality: 'HD' }
            ]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=va1')) return { ok: true, text: async () => 'var url = "https://vidara.to/e/abcVA";' };
    if (u.includes('vidara.to/api/stream')) return { ok: false, status: 404, json: async () => ({}) };
    if (u.endsWith('h=vh1')) return { ok: true, text: async () => 'var url = "https://filelions.to/v/fz9d2ysr8bma";' };
    if (u.includes('/v/fz9d2ysr8bma')) return { ok: true, text: async () => packed };
    if (u === freshUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected URL: ' + u);
  };
  try {
    const movie = {
      key: 'poseidon:999001',
      name: 'Película Sin Slug',
      type: 'movie',
      servers: { latino: [{ type: 'dood', url: 'https://doodstream.com/e/protected' }] }
    };
    assert.equal(await findSlugLive({ key: 'poseidon:999001', name: 'Película Sin Slug', type: 'movie' }), 'movies/999001/pelicula-sin-slug');
    const urls = await resolvePoseidonUrls(movie, 'latino');
    assert.deepEqual(urls, [freshUrl]);
    assert.equal(movie.slug, 'movies/999001/pelicula-sin-slug');
    assert.equal(movie.servers.latino.some(s => s.code === 'fz9d2ysr8bma'), true);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: cuando Vidara y VidHide responden en HD, prioriza Vidara y deja VidHide de respaldo', async () => {
  const oldFetch = globalThis.fetch;
  const vidaraMaster = 'https://s10-s501740.s1q2105.com/hls/prio-ok/master.m3u8';
  const vidhideMaster = 'https://cdn.acek-cdn.com/hls2/prio-vh/master.m3u8';
  const packedVh = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + vidhideMaster + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidara.to/api/stream')) {
      return { ok: true, status: 200, json: async () => ({ streaming_url: vidaraMaster }) };
    }
    if (u.includes('vidhidepre.com/v/priovh999')) {
      return { ok: true, status: 200, text: async () => packedVh };
    }
    if (u === vidaraMaster || u === vidhideMaster) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nindex.m3u8' };
    }
    throw new Error('Unexpected URL: ' + u);
  };
  try {
    const movie = {
      key: 'poseidon:999777',
      name: 'Prueba Prioridad Vidara',
      type: 'movie',
      servers: {
        latino: [
          { type: 'vidhide', code: 'priovh999', quality: 'HD' },
          { type: 'vidara', code: 'priova999', quality: 'HD' }
        ]
      }
    };
    const urls = await resolvePoseidonUrls(movie, 'latino', { hedgeMs: 0 });
    assert.equal(urls[0], vidaraMaster);
    assert.equal(urls[1], vidhideMaster);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: formatPoseidonMovie optimiza pósteres TMDB y buildPoseidonRows respeta featuredRank', () => {
  const formatted = formatPoseidonMovie({
    key: 'poseidon:77',
    name: 'Test Poster',
    poster: 'https://image.tmdb.org/t/p/original/abc123.jpg',
    art: 'https://image.tmdb.org/t/p/original/back123.jpg'
  });
  assert.equal(formatted.poster, 'https://image.tmdb.org/t/p/w342/abc123.jpg');
  assert.equal(formatted.img, 'https://image.tmdb.org/t/p/w342/abc123.jpg');
  assert.equal(formatted.art, 'https://image.tmdb.org/t/p/w780/back123.jpg');

  const catalog = [
    { key: 'poseidon:10', name: 'Tercera', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'], featuredRank: 3 },
    { key: 'poseidon:11', name: 'Primera', year: 2026, quality: 'HD', type: 'movie', genres: ['drama'], featuredRank: 1 },
    { key: 'poseidon:12', name: 'Segunda', year: 2026, quality: 'HD', type: 'movie', genres: ['comedia'], featuredRank: 2 },
    { key: 'poseidon:13', name: 'Normal', year: 2026, quality: 'HD', type: 'movie', genres: ['terror'] }
  ];
  const rows = buildPoseidonRows(catalog);
  assert.equal(rows[0].id, 'ps:tendencias');
  assert.deepEqual(rows[0].items.map(x => x.name), ['Primera', 'Segunda', 'Tercera']);
});

test('Player: attemptsFor prioriza hls.js para Vidara/s1q2105 y Poseidon en TV, y nativo para IPTV normal', () => {
  const vidaraAttempts = attemptsFor(['https://s8-s251300.s1q2105.com/hls/abc/master.m3u8?token=xyz'], { isTV: true });
  assert.equal(vidaraAttempts[0].engine, 'hls');
  assert.equal(vidaraAttempts[1].engine, 'native');

  const poseidonHls = attemptsFor(['https://cdn.acek-cdn.com/hls2/01/master.m3u8'], { isTV: true, preferHls: true });
  assert.equal(poseidonHls[0].engine, 'hls');

  const iptvLive = attemptsFor(['https://tv.example.com/live/canal5.m3u8'], { isTV: true });
  assert.equal(iptvLive[0].engine, 'native');
  assert.equal(iptvLive[1].engine, 'hls');

  const mp4 = attemptsFor(['https://archive.org/download/demo/movie.mp4'], { isTV: true, preferHls: true });
  assert.deepEqual(mp4, [{ url: 'https://archive.org/download/demo/movie.mp4', engine: 'native' }]);
});

test('Upgrade script: géneros reales, espejos filelions, needsCatalogRefresh y fusión sin degradación', () => {
  assert.deepEqual(normalizeGenres([{ name: 'Animación' }, { name: 'Comedia' }]), ['animacion', 'comedia']);
  assert.equal(parseStreamTarget('https://filelions.to/v/fz9d2ysr8bma', 'HD').type, 'vidhide');
  assert.equal(parseStreamTarget('https://filelions.to/v/fz9d2ysr8bma', 'HD').code, 'fz9d2ysr8bma');

  assert.equal(needsCatalogRefresh({ type: 'series', key: 'poseidon:serie:1' }), false);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:1', slug: '', languages: ['latino'], quality: 'HD', servers: { latino: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:2', slug: 'movies/2/x', languages: ['english'], quality: 'HD', servers: { english: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:3', slug: 'movies/3/x', languages: ['latino'], quality: 'CAM', servers: { latino: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:4', slug: 'movies/4/x', languages: ['latino'], quality: 'HD', rating: 7.4, runtime: 5400, genres: ['comedia'], servers: { latino: [{ type: 'vidhide', url: 'https://vidhidepre.com/v/abc' }] } }), false);

  const existing = {
    key: 'poseidon:50',
    type: 'movie',
    name: 'Ejemplo',
    slug: 'movies/50/ejemplo',
    quality: 'HD',
    genres: ['animacion', 'familia'],
    languages: ['latino'],
    servers: { latino: [{ type: 'vidhide', code: 'lat123', url: 'https://vidhidepro.com/v/lat123', quality: 'HD' }] },
    poster: 'https://image.tmdb.org/t/p/original/p.jpg'
  };
  const incoming = {
    key: 'poseidon:50',
    type: 'movie',
    name: 'Ejemplo',
    quality: 'CAM',
    genres: ['accion'],
    runtime: 6300,
    languages: ['english'],
    servers: { english: [{ type: 'vidara', code: 'eng123', url: 'https://vidara.to/e/eng123', quality: 'CAM' }] }
  };
  const merged = mergeCatalogEntry(existing, incoming);
  assert.equal(merged.quality, 'HD', 'Nunca debe degradar HD a CAM');
  assert.deepEqual(merged.genres, ['animacion', 'familia'], 'No debe pisar géneros reales con placeholder accion');
  assert.ok(merged.languages.includes('latino') && merged.languages.includes('english'), 'Debe conservar latino y agregar english');
  assert.equal(merged.servers.latino[0].url, 'https://vidhidepre.com/v/lat123', 'Debe migrar vidhidepro.com a vidhidepre.com');
  assert.equal(merged.poster, 'https://image.tmdb.org/t/p/w342/p.jpg');
});

test('Resolvers: resolveStreamWish desempaqueta cdnwish/hlswish sin eval y rechaza si expiró', async () => {
  const oldFetch = globalThis.fetch;
  const hlsUrl = 'https://cdn.example/streamwish/master.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + hlsUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/swok1')) return { ok: true, text: async () => packed };
    if (u === hlsUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (u.includes('swdead1')) return { ok: true, text: async () => 'File is no longer available' };
    return { ok: true, text: async () => '<!doctype html><html><body>Loading</body></html>' };
  };
  try {
    assert.equal(await resolveStreamWish('https://streamwish.to/e/swok1'), hlsUrl);
    await assert.rejects(resolveStreamWish('swdead1'), /no disponible|expirado/i);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: prioriza HD sobre CAM aunque CAM sea VidHide, reconstruye slug de episodio e identifica servidores resolubles', async () => {
  const hdUrls = await resolvePoseidonUrls({
    servers: {
      latino: [
        { type: 'vidhide', code: 'cam1', quality: 'CAM' },
        { type: 'direct', url: 'https://cdn.example/hd-video.m3u8', quality: 'HD' }
      ]
    }
  }, 'latino');
  assert.equal(hdUrls[0], 'https://cdn.example/hd-video.m3u8');

  assert.equal(isResolvableServer({ type: 'vidhide', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'vidara', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'streamwish', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'dood', url: 'https://doodstream.com/e/abc' }), false);
  assert.equal(isResolvableServer({ type: 'voe', url: 'https://voe.sx/e/abc' }), false);

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
      props: { pageProps: { movies: [{ TMDbId: '202411', titles: { name: 'Monarch' }, url: { slug: 'series/202411/monarch-legado-de-monstruos' } }] } }
    }) + '</script>'
  });
  try {
    const ep = { type: 'episode', seriesKey: 'poseidon:serie:202411', seriesName: 'Monarch', season: 2, number: 5 };
    const slug = await findSlugLive(ep);
    assert.equal(slug, 'series/202411/monarch-legado-de-monstruos/seasons/2/episodes/5');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Catálogo: contiene Monarch (2T / 20 eps con slug) y Hope en HD con Latino primero', () => {
  const catalog = JSON.parse(readFileSync(new URL('../public/poseidon.json', import.meta.url), 'utf8'));
  const monarch = catalog.find(x => x.key === 'poseidon:serie:202411' && x.type === 'series');
  assert.ok(monarch, 'Monarch: Legado de monstruos debe estar en el catálogo');
  assert.equal(monarch.seasons.length, 2, 'Monarch debe tener 2 temporadas');
  const monarchEps = monarch.seasons.reduce((n, s) => n + s.episodes.length, 0);
  assert.equal(monarchEps, 20, 'Monarch debe tener 20 episodios');
  assert.ok(monarch.seasons.every(s => s.episodes.every(e => !!e.slug)), 'Todos los episodios de Monarch deben tener slug');

  const hope = catalog.find(x => x.key === 'poseidon:1058424');
  assert.ok(hope, 'Hope debe estar en el catálogo');
  assert.equal(hope.quality, 'HD');
  assert.equal(hope.languages[0], 'latino');
  assert.notEqual(hope.servers.english[0].quality, 'CAM');
});

test('Resolvers: hls4 se promueve cuando hls2 da 502 y se incluye como failover; subtitulado resuelve english', async () => {
  const oldFetch = globalThis.fetch;
  const hls2Dead = 'https://cdn-dead.example/hls2/master.m3u8';
  const hls2Alive = 'https://cdn-ok.example/hls2/master.m3u8';
  const hls4Path = '/stream/token123/master.m3u8';
  const packedDead = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + hls2Dead + "|hls4|" + hls4Path + "'.split('|')))";
  const packedAlive = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + hls2Alive + "|hls4|" + hls4Path + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh502')) return { ok: true, text: async () => packedDead };
    if (u.includes('cdnwish.com/e/swok200')) return { ok: true, text: async () => packedAlive };
    if (u === hls2Dead) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u === hls2Alive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (u.endsWith('/stream/token123/master.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nseg0.ts\n#EXTINF:10,\nseg1.ts' };
    if (u.includes('/stream/token123/seg')) return { ok: true, status: 206, text: async () => '' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const promoted = await resolveVidHide('vh502');
    assert.equal(promoted, 'https://vidhidepre.com' + hls4Path);

    const urlsFailover = await resolvePoseidonUrls({
      servers: {
        english: [{ type: 'streamwish', code: 'swok200', quality: 'HD' }]
      }
    }, 'subtitulado');
    assert.equal(urlsFailover[0], hls2Alive);
    assert.equal(urlsFailover[1], 'https://cdnwish.com' + hls4Path);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: loadPoseidonLatestEpisodes parsea episodios en vivo y refreshPoseidonSeriesSeasons fusiona sin borrar servidores', async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/episodios')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { pages: 5, episodes: [{
            TMDbId: '7001',
            title: 'The Rookie 8x3',
            number: 3,
            image: 'https://image.tmdb.org/t/p/original/ep3.jpg',
            releaseDate: '2026-12-05T00:00:00.000Z',
            url: { slug: 'series/79744/the-rookie/seasons/8/episodes/3' }
          }] } }
        }) + '</script>'
      };
    }
    return {
      ok: true,
      text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
        props: { pageProps: { thisSerie: {
          TMDbId: '79744',
          titles: { name: 'The Rookie' },
          images: { poster: 'https://image.tmdb.org/t/p/original/p.jpg' },
          seasons: [
            { number: 1, episodes: [
              { number: 1, title: 'Ep 1', TMDbId: '101', url: { slug: 'series/79744/the-rookie/seasons/1/episodes/1' } },
              { number: 2, title: 'Ep 2 Nuevo', TMDbId: '102', url: { slug: 'series/79744/the-rookie/seasons/1/episodes/2' } }
            ] },
            { number: 2, episodes: [
              { number: 1, title: 'T2 Ep 1', TMDbId: '201', url: { slug: 'series/79744/the-rookie/seasons/2/episodes/1' } }
            ] }
          ]
        } } }
      }) + '</script>'
    };
  };
  try {
    const page = await loadPoseidonLatestEpisodes(1);
    assert.equal(page.totalPages, 5);
    assert.equal(page.items[0].type, 'episode');
    assert.equal(page.items[0].seriesName, 'The Rookie');
    assert.equal(page.items[0].season, 8);
    assert.equal(page.items[0].number, 3);
    assert.equal(page.items[0].poster, 'https://image.tmdb.org/t/p/w342/ep3.jpg');

    const localSeries = {
      key: 'poseidon:serie:79744',
      name: 'The Rookie',
      slug: 'series/79744/the-rookie',
      seasons: [{
        number: 1,
        episodes: [{ number: 1, key: 'poseidon:ep:101', servers: { latino: [{ type: 'vidhide', code: 'keepme' }] }, stream: 'vidhide:keepme' }]
      }]
    };
    const res = await refreshPoseidonSeriesSeasons(localSeries);
    assert.equal(res.addedCount, 2);
    assert.equal(res.seasons.length, 2);
    assert.equal(res.seasons[0].episodes[0].servers.latino[0].code, 'keepme');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Audio fiel: probePoseidonLanguages detecta idiomas sin player.php y resolvePoseidonUrls registra _actualLang/_actualQuality', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(String(url));
    return {
      ok: true,
      text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
        props: { pageProps: { thisEpisode: { videos: {
          latino: [],
          spanish: [],
          english: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=onlyeng' }]
        } } } }
      }) + '</script>'
    };
  };
  try {
    const probed = await probePoseidonLanguages('series/79744/the-rookie/seasons/7/episodes/1');
    assert.deepEqual(probed, { languages: ['english'], quality: 'HD', hasHd: true });
    assert.ok(!requested.some(u => u.includes('player.php')), 'La sonda no debe invocar player.php');
  } finally {
    globalThis.fetch = oldFetch;
  }

  const ep = {
    key: 'poseidon:ep:rookie7x1',
    type: 'episode',
    servers: {
      english: [{ type: 'direct', url: 'https://cdn.example/rookie-7x1-eng.m3u8', quality: 'HD' }]
    }
  };
  const urls = await resolvePoseidonUrls(ep, 'latino');
  assert.deepEqual(urls, ['https://cdn.example/rookie-7x1-eng.m3u8']);
  assert.equal(ep._actualLang, 'english');
  assert.equal(ep._actualQuality, 'HD');
});

test('Poseidon: parsePoseidonHomeMovies, filas en vivo (Últimas/Tendencias/Estrenos) y auto-upgrade CAM -> HD', () => {
  const sampleMovie = (id, name) => ({
    TMDbId: String(id),
    titles: { name },
    url: { slug: 'movies/' + id + '/film-' + id },
    images: { poster: 'https://image.tmdb.org/t/p/original/p' + id + '.jpg', backdrop: 'https://image.tmdb.org/t/p/original/b' + id + '.jpg' },
    releaseDate: '2026-12-01T00:00:00.000Z',
    genres: [{ name: 'Acción' }]
  });
  const html = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: {
      tabLastMovies: [sampleMovie(101, 'Última 1'), sampleMovie(102, 'Última 2'), sampleMovie(103, 'Última 3')],
      tabTopMovies: [sampleMovie(201, 'Trend 1'), sampleMovie(202, 'Trend 2'), sampleMovie(203, 'Trend 3')],
      tabLastReleasedMovies: [sampleMovie(301, 'Estreno 1'), sampleMovie(302, 'Estreno 2'), sampleMovie(303, 'Estreno 3')]
    } }
  }) + '</script>';
  const parsed = parsePoseidonHomeMovies(html);
  assert.equal(parsed.latestMovies.length, 3);
  assert.equal(parsed.trendingMovies.length, 3);
  assert.equal(parsed.premierMovies.length, 3);
  assert.equal(parsed.latestMovies[0].poster, 'https://image.tmdb.org/t/p/w342/p101.jpg');
  assert.equal(parsed.latestMovies[0].art, 'https://image.tmdb.org/t/p/w780/b101.jpg');

  const rowsLive = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'all', '', [], parsed);
  assert.equal(rowsLive[0].id, 'ps:live_latest');
  assert.equal(rowsLive[1].id, 'ps:live_trending');
  assert.equal(rowsLive[2].id, 'ps:live_estrenos');
  assert.equal(rowsLive[0].browseSection, 'peliculas');
  assert.equal(rowsLive[2].browseSection, 'peliculas/estrenos');

  const camItem = {
    key: 'poseidon:camtest',
    type: 'movie',
    quality: 'CAM',
    languages: ['english'],
    servers: {
      latino: [
        { type: 'dood', code: 'oldcam', quality: 'CAM' },
        { type: 'vidhide', code: 'freshhd', quality: 'HD' }
      ]
    }
  };
  const syncRes = syncPoseidonCatalogItem(camItem);
  assert.equal(syncRes.upgradedToHd, true);
  assert.equal(camItem.quality, 'HD');
  assert.equal(camItem.servers.latino.length, 1);
  assert.equal(camItem.servers.latino[0].code, 'freshhd');

  camItem.servers.english = [{ type: 'dood', code: 'engcam', quality: 'CAM' }];
  const noDowngrade = syncPoseidonCatalogItem(camItem);
  assert.equal(noDowngrade.upgradedToHd, false);
  assert.equal(camItem.quality, 'HD', 'HD no debe degradarse nunca a CAM');
});

test('Resolvers: VidHide 502 con hls3 sin hls4 se descarta y failover salta a StreamWish', async () => {
  const oldFetch = globalThis.fetch;
  const deadHls2 = 'https://dramiyos-dead.example/hls2/master.m3u8';
  const deadHls3 = 'https://dead-hls3.example/hls3/master.txt';
  const swAlive = 'https://cdn-centaurus.example/hls2/master.m3u8';
  const packedDead = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + deadHls2 + "|hls3|" + deadHls3 + "'.split('|')))";
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swAlive + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidhidepre.com/v/deadvh502')) return { ok: true, text: async () => packedDead };
    if (u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.includes('cdnwish.com/e/alive502sw')) return { ok: true, text: async () => packedSw };
    if (u === swAlive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const ep = {
      key: 'poseidon:ep:monarch17',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidhide', code: 'deadvh502', quality: 'HD' },
          { type: 'streamwish', code: 'alive502sw', quality: 'HD' }
        ]
      }
    };
    const urls = await resolvePoseidonUrls(ep, 'latino');
    assert.deepEqual(urls, [swAlive]);
    assert.equal(ep._actualLang, 'latino');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: pestañas latest, trending, estrenos y latestSeries en buildPoseidonRows', () => {
  const sampleFeed = {
    latestMovies: [{ key: 'poseidon:m1', type: 'movie', name: 'M1' }, { key: 'poseidon:m2', type: 'movie', name: 'M2' }, { key: 'poseidon:m3', type: 'movie', name: 'M3' }],
    trendingMovies: [{ key: 'poseidon:t1', type: 'movie', name: 'T1' }, { key: 'poseidon:t2', type: 'movie', name: 'T2' }, { key: 'poseidon:t3', type: 'movie', name: 'T3' }],
    premierMovies: [{ key: 'poseidon:p1', type: 'movie', name: 'P1' }, { key: 'poseidon:p2', type: 'movie', name: 'P2' }, { key: 'poseidon:p3', type: 'movie', name: 'P3' }],
    latestSeries: [{ key: 'poseidon:serie:1', type: 'series', name: 'S1' }, { key: 'poseidon:serie:2', type: 'series', name: 'S2' }, { key: 'poseidon:serie:3', type: 'series', name: 'S3' }],
    episodes: [{ key: 'poseidon:ep:1', type: 'episode', name: 'E1' }, { key: 'poseidon:ep:2', type: 'episode', name: 'E2' }, { key: 'poseidon:ep:3', type: 'episode', name: 'E3' }],
    trendingSeries: [{ key: 'poseidon:serie:4', type: 'series', name: 'TS1' }, { key: 'poseidon:serie:5', type: 'series', name: 'TS2' }, { key: 'poseidon:serie:6', type: 'series', name: 'TS3' }]
  };

  const latestRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'latest', '', [], sampleFeed);
  assert.deepEqual(latestRows.map(r => r.id), ['ps:tab_latest_movies', 'ps:tab_latest_eps', 'ps:tab_latest_series']);

  const trendingRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'trending', '', [], sampleFeed);
  assert.deepEqual(trendingRows.map(r => r.id), ['ps:tab_trending_movies', 'ps:tab_trending_series', 'ps:tab_trending_featured']);

  const estrenosRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'estrenos', '', [], sampleFeed);
  assert.equal(estrenosRows[0].id, 'ps:tab_estrenos_live');
  assert.equal(estrenosRows[1].id, 'ps:y2026_all');

  const seriesRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'series', '', [], sampleFeed);
  assert.ok(seriesRows.some(r => r.id === 'ps:latest_series'));
});

test('Motor inteligente: probePoseidonHealth, inspectMediaStatus y healPoseidonItem explican y curan CAM/subtitulada', async () => {
  const camDiag = inspectMediaStatus({
    key: 'poseidon:cam1',
    type: 'movie',
    src: 'poseidon',
    quality: 'CAM',
    languages: ['latino'],
    _liveCheckedAt: Date.now(),
    servers: { latino: [{ type: 'vidhide', code: 'x1', quality: 'CAM' }] }
  });
  assert.equal(camDiag.tone, 'info');
  assert.match(camDiag.headline, /CAM/i);
  assert.match(camDiag.reason, /HD/i);

  const subOnlyDiag = inspectMediaStatus({
    key: 'poseidon:ep:rookie7x1',
    type: 'episode',
    src: 'poseidon',
    quality: 'HD',
    languages: ['english'],
    servers: { english: [{ type: 'vidhide', code: 'r1', quality: 'HD' }] }
  });
  assert.equal(subOnlyDiag.tone, 'info');
  assert.match(subOnlyDiag.headline, /Subtitulado/i);
  assert.match(subOnlyDiag.reason, /Latino/i);

  const blockedDiag = inspectMediaStatus({
    key: 'poseidon:ep:blocked1',
    type: 'episode',
    src: 'poseidon',
    quality: 'HD',
    languages: ['latino'],
    servers: {
      latino: [
        { type: 'voe', url: 'https://voe.sx/e/abc', cyberlocker: 'voesx' },
        { type: 'dood', url: 'https://doodstream.com/e/xyz', cyberlocker: 'doodstream' }
      ]
    }
  });
  assert.equal(blockedDiag.tone, 'warn');
  assert.equal(blockedDiag.directCount, 0);
  assert.match(blockedDiag.headline, /Sin servidor directo/i);
  assert.match(blockedDiag.reason, /voesx|doodstream/i);

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.endsWith('/pelicula/999/pelicula-cam')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [
              { cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=lat_hd' },
              { cyberlocker: 'netu', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=netu1' }
            ]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=lat_hd')) return { ok: true, text: async () => 'var url = "https://vidhidepre.com/v/hdlat999";' };
    if (u.endsWith('h=netu1')) return { ok: true, text: async () => 'var url = "https://waaw.to/e/netu1";' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const health = await probePoseidonHealth('movies/999/pelicula-cam');
    assert.equal(health.hasHd, true);
    assert.equal(health.directCount, 1);
    assert.deepEqual(health.blockedLockers, ['netu']);

    const camMovie = {
      key: 'poseidon:999',
      type: 'movie',
      src: 'poseidon',
      name: 'Película Curada',
      slug: 'movies/999/pelicula-cam',
      quality: 'CAM',
      languages: ['english'],
      servers: { english: [{ type: 'dood', url: 'https://doodstream.com/e/oldcam', quality: 'CAM' }] }
    };
    const healed = await healPoseidonItem(camMovie);
    assert.equal(healed.upgradedToHd, true);
    assert.equal(healed.upgradedToLatino, true);
    assert.equal(camMovie.quality, 'HD');
    assert.equal(healed.status.tone, 'ok');
    assert.match(healed.status.headline, /Actualizada a HD/i);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: Vidara con nodo 521/caído no se cachea y salta automáticamente a StreamWish', async () => {
  const oldFetch = globalThis.fetch;
  const deadVidaraStream = 'https://streamix.so/hls2/dead521/master.m3u8?token=bad';
  const swAlive = 'https://cdn-alive.example/hls2/master.m3u8';
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swAlive + "'.split('|')))";
  let vidaraCalls = 0;

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidara.to/api/stream')) {
      vidaraCalls++;
      return { ok: true, status: 200, json: async () => ({ streaming_url: deadVidaraStream }) };
    }
    if (u === deadVidaraStream) return { ok: false, status: 521, text: async () => 'Origin Down' };
    if (u.includes('cdnwish.com/e/swfallback521')) return { ok: true, status: 200, text: async () => packedSw };
    if (u === swAlive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const movie = {
      key: 'poseidon:521test',
      type: 'movie',
      servers: {
        latino: [
          { type: 'vidara', code: 'vidara521dead', quality: 'HD' },
          { type: 'streamwish', code: 'swfallback521', quality: 'HD' }
        ]
      }
    };
    const urls = await resolvePoseidonUrls(movie, 'latino');
    assert.deepEqual(urls, [swAlive]);
    assert.equal(movie._actualLang, 'latino');
    assert.equal(vidaraCalls, 1);
    await assert.rejects(resolveVidara('vidara521dead'));
    assert.equal(vidaraCalls, 2, 'Un nodo Vidara con error 521 no debe quedar en caché');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('UI format: itemTags devuelve siempre strings incluso con año numérico', () => {
  const movieTags = itemTags({
    type: 'movie',
    src: 'poseidon',
    year: 2026,
    rating: 7.5,
    quality: 'HD',
    runtime: 5400,
    genres: ['accion'],
    languages: ['latino', 'english']
  });
  const seriesTags = itemTags({
    type: 'series',
    src: 'poseidon',
    year: 2025,
    rating: 8.1,
    seasons: 3
  });
  const epTags = itemTags({
    type: 'episode',
    src: 'poseidon',
    season: 7,
    number: 1,
    title: 'Pilot',
    quality: 'HD',
    runtime: 2600,
    _actualLang: 'english'
  });
  [movieTags, seriesTags, epTags].forEach(arr => {
    assert.ok(arr.length > 0);
    arr.forEach(t => {
      assert.equal(typeof t, 'string', 'Cada etiqueta debe ser string');
      assert.doesNotThrow(() => t.indexOf('Latino'));
    });
  });
});

test('Fidelidad v1.11.0: corrige falsos HD a CAM cuando todos los servidores son CAM y respeta cascada estricta de idioma', async () => {
  const falseHdMovie = {
    key: 'poseidon:1457866',
    name: 'Cliff Booth Test',
    type: 'movie',
    quality: 'HD',
    servers: {
      english: [
        { type: 'vidara', code: 'camOnly1', quality: 'CAM' },
        { type: 'streamwish', code: 'camOnly2', quality: 'CAM' }
      ]
    }
  };
  assert.equal(deriveQualityFromServers(falseHdMovie.servers, 'HD'), 'CAM');
  const formatted = formatPoseidonMovie(falseHdMovie);
  assert.equal(formatted.quality, 'CAM', 'Debe corregir falso HD a CAM al formatear');

  const syncFixed = syncPoseidonCatalogItem(Object.assign({}, falseHdMovie));
  assert.equal(syncFixed.upgradedToHd, false);
  assert.equal(syncFixed.changed, true);

  const mergedCam = mergeCatalogEntry(
    { key: 'poseidon:cam_only', type: 'movie', name: 'Cam Only', quality: 'HD', servers: { latino: [{ type: 'vidara', code: 'c1', quality: 'CAM' }] } },
    { key: 'poseidon:cam_only', type: 'movie', name: 'Cam Only', quality: 'CAM', servers: { english: [{ type: 'vidara', code: 'c2', quality: 'CAM' }] } }
  );
  assert.equal(mergedCam.quality, 'CAM', 'No debe mantener HD falso si todos los servidores combinados son CAM');

  // Cascada estricta: Latino -> Castellano -> Inglés (incluso si 'english' aparece primero en Object.keys)
  const movieWrongOrder = {
    key: 'poseidon:lang_order',
    type: 'movie',
    servers: {
      english: [{ type: 'direct', url: 'https://cdn.example/english.mp4', quality: 'HD' }],
      latino: [{ type: 'voe', url: 'https://voe.sx/e/blocked', quality: 'HD' }],
      castellano: [{ type: 'direct', url: 'https://cdn.example/castellano.mp4', quality: 'HD' }]
    }
  };
  const resolved = await resolvePoseidonUrls(movieWrongOrder, 'latino');
  assert.equal(resolved[0], 'https://cdn.example/castellano.mp4', 'Debe probar Castellano antes que Inglés aunque english esté primero en keys');
  assert.equal(movieWrongOrder._actualLang, 'castellano');

  // Si hay live refresh disponible para recuperar Latino antes de bajar de idioma, debe priorizar el Latino vivo
  const oldFetch = globalThis.fetch;
  const freshLatUrl = 'https://cdn.example/latino-recovered.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshLatUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/deadlat')) return { ok: true, text: async () => 'File was deleted' };
    if (u.includes('/pelicula/888/retry-lat')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=latlive1' }]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=latlive1')) return { ok: true, text: async () => 'var url = "https://vidhidepre.com/v/freshlat888";' };
    if (u.includes('/v/freshlat888')) return { ok: true, text: async () => packed };
    if (u === freshLatUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const retryMovie = {
      key: 'poseidon:888',
      type: 'movie',
      slug: 'movies/888/retry-lat',
      servers: {
        english: [{ type: 'direct', url: 'https://cdn.example/eng-fallback.mp4', quality: 'HD' }],
        latino: [{ type: 'vidhide', code: 'deadlat', quality: 'HD' }]
      }
    };
    const urls = await resolvePoseidonUrls(retryMovie, 'latino');
    assert.deepEqual(urls, [freshLatUrl]);
    assert.equal(retryMovie._actualLang, 'latino');
  } finally {
    globalThis.fetch = oldFetch;
  }

  // Búsqueda sin coincidencias locales + resultados en vivo fusiona en ps:search sin dejar fila vacía
  const liveRows = buildPoseidonRows([], 'all', 'breaking bad', [{ key: 'poseidon:serie:1396', type: 'series', name: 'Breaking Bad' }]);
  assert.equal(liveRows[0].id, 'ps:search');
  assert.equal(liveRows[0].items.length, 1);
  assert.equal(liveRows[0].items[0].name, 'Breaking Bad');
});

test('Fidelidad v1.12.0: hasDirectPoseidonServer distingue enlaces directos y ordena películas reproducibles primero', () => {
  const playable = {
    key: 'poseidon:ok1',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD',
    year: 2026,
    quality: 'HD',
    featuredRank: 1,
    servers: { latino: [{ type: 'vidhide', code: 'ok1', quality: 'HD' }] }
  };
  const ok2 = {
    key: 'poseidon:ok2',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD 2',
    year: 2026,
    quality: 'HD',
    featuredRank: 2,
    servers: { latino: [{ type: 'vidara', code: 'ok2', quality: 'HD' }] }
  };
  const ok3 = {
    key: 'poseidon:ok3',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD 3',
    year: 2026,
    quality: 'HD',
    featuredRank: 3,
    servers: { latino: [{ type: 'streamwish', code: 'ok3', quality: 'HD' }] }
  };
  const blocked = {
    key: 'poseidon:blk1',
    type: 'movie',
    src: 'poseidon',
    name: 'Solo Protegidos',
    year: 2026,
    quality: 'HD',
    featuredRank: 4,
    servers: { latino: [{ type: 'voe', url: 'https://voe.sx/e/onlyweb', cyberlocker: 'voesx' }] }
  };
  const liveNoServers = { key: 'poseidon:live1', type: 'movie', src: 'poseidon', name: 'En vivo', slug: 'movies/99/live', servers: {} };

  assert.equal(hasDirectPoseidonServer(playable), true);
  assert.equal(hasDirectPoseidonServer(blocked), false);
  assert.equal(hasDirectPoseidonServer(liveNoServers), true);

  const rows = buildPoseidonRows([blocked, playable, ok2, ok3], 'all');
  const featured = rows.find(r => r.id === 'ps:tendencias');
  assert.ok(featured);
  assert.equal(featured.items.some(x => x.key === 'poseidon:blk1'), false, 'Tendencias no debe destacar títulos sin enlace directo');

  const hdRow = rows.find(r => r.id === 'ps:hd');
  assert.ok(hdRow);
  assert.equal(hdRow.items.some(x => x.key === 'poseidon:blk1'), false, 'Solo HD no debe mostrar títulos sin enlace directo');

  const estrenos = rows.find(r => r.id === 'ps:estrenos');
  assert.equal(estrenos.items[estrenos.items.length - 1].key, 'poseidon:blk1', 'Las películas sin enlace directo deben quedar al final');

  // Pestañas de género y búsqueda también priorizan reproducibles y excluyen bloqueadas de filas HD 1080p
  const tabPool = [
    Object.assign({}, blocked, { genres: ['accion'] }),
    Object.assign({}, playable, { genres: ['accion'] }),
    Object.assign({}, ok2, { genres: ['accion'] })
  ];
  const rowsAccion = buildPoseidonRows(tabPool, 'accion');
  const accAll = rowsAccion.find(r => r.id === 'ps:acc_all');
  const accHd = rowsAccion.find(r => r.id === 'ps:acc_hd');
  assert.equal(accAll.items[accAll.items.length - 1].key, 'poseidon:blk1');
  assert.equal(accHd.items.some(x => x.key === 'poseidon:blk1'), false);

  const rowsEstrenos = buildPoseidonRows(tabPool, 'estrenos');
  const y26All = rowsEstrenos.find(r => r.id === 'ps:y2026_all');
  const y26Hd = rowsEstrenos.find(r => r.id === 'ps:y2026_hd');
  assert.equal(y26All.items[y26All.items.length - 1].key, 'poseidon:blk1');
  assert.equal(y26Hd.items.some(x => x.key === 'poseidon:blk1'), false);

  const searchTab = buildPoseidonRows(tabPool, 'all', 'Directa').concat(buildPoseidonRows(tabPool, 'all', 'Protegidos'));
  assert.equal(searchTab[0].items.length, 2);
  const mixedSearch = buildPoseidonRows([
    Object.assign({}, blocked, { name: 'Prueba Protegida' }),
    Object.assign({}, playable, { name: 'Prueba Directa' })
  ], 'all', 'Prueba');
  assert.equal(mixedSearch[0].id, 'ps:search');
  assert.equal(mixedSearch[0].items[0].key, 'poseidon:ok1');
  assert.equal(mixedSearch[0].items[1].key, 'poseidon:blk1');
});

test('Resolvers: hedged fallback acelera arranque ante VidHide lento sin degradar HD->CAM y enfría host caído', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();

  const swFastUrl = 'https://cdn.example/sw-fast-a.m3u8';
  const vhSlowUrl = 'https://cdn.example/vh-slow-a.m3u8';
  const vhHdUrl = 'https://cdn.example/vh-hd-b.m3u8';
  const swCamUrl = 'https://cdn.example/sw-cam-b.m3u8';
  const deadHost1 = 'https://dead-hls2-node.example/hls2/c1/master.m3u8';
  const deadHost2 = 'https://dead-hls2-node.example/hls2/c2/master.m3u8';
  const hls4Cool1 = '/stream/cool1/master.m3u8';
  const hls4Cool2 = '/stream/cool2/master.m3u8';
  const pack = (k, v, k2, v2) => k2
    ? "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'" + k + "|" + v + "|" + k2 + "|" + v2 + "'.split('|')))"
    : "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'" + k + "|" + v + "'.split('|')))";

  let deadHostFetches = 0;
  const pendingTimers = [];
  const delay = ms => new Promise(resolve => {
    const id = setTimeout(resolve, ms);
    pendingTimers.push(() => { clearTimeout(id); resolve(); });
  });

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh_slow_a')) {
      await delay(750);
      return { ok: true, status: 200, text: async () => pack('hls2', vhSlowUrl) };
    }
    if (u.includes('cdnwish.com/e/sw_fast_a')) {
      await delay(5);
      return { ok: true, status: 200, text: async () => pack('hls2', swFastUrl) };
    }
    if (u.includes('/v/vh_hd_b')) {
      await delay(65);
      return { ok: true, status: 200, text: async () => pack('hls2', vhHdUrl) };
    }
    if (u.includes('cdnwish.com/e/sw_cam_b')) {
      await delay(5);
      return { ok: true, status: 200, text: async () => pack('hls2', swCamUrl) };
    }
    if (u === swFastUrl || u === vhSlowUrl || u === vhHdUrl || u === swCamUrl) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }
    if (u.includes('/v/vh_cool_1')) {
      return { ok: true, status: 200, text: async () => pack('hls2', deadHost1, 'hls4', hls4Cool1) };
    }
    if (u.includes('/v/vh_cool_2')) {
      return { ok: true, status: 200, text: async () => pack('hls2', deadHost2, 'hls4', hls4Cool2) };
    }
    if (u === deadHost1 || u === deadHost2) {
      deadHostFetches++;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    if (u.endsWith('/stream/cool1/master.m3u8') || u.endsWith('/stream/cool2/master.m3u8')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nseg0.ts' };
    }
    if (u.includes('/stream/cool1/seg') || u.includes('/stream/cool2/seg')) {
      return { ok: true, status: 206, text: async () => '' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // Caso A: VidHide HD lento vs StreamWish HD rápido -> hedged fallback evita esperar 180ms
    const itemA = {
      key: 'poseidon:hedge_a',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_slow_a', quality: 'HD' },
          { type: 'streamwish', code: 'sw_fast_a', quality: 'HD' }
        ]
      }
    };
    const t0 = Date.now();
    const urlsA = await resolvePoseidonUrls(itemA, 'latino', { hedgeMs: 25 });
    const elapsedA = Date.now() - t0;
    assert.equal(urlsA[0], swFastUrl);
    assert.equal(itemA._actualLang, 'latino');
    assert.ok(elapsedA < 520, 'Debe resolver rápido sin esperar 750ms (tardó ' + elapsedA + 'ms)');

    // Caso B: VidHide HD vs StreamWish CAM -> NO compite CAM contra HD
    const itemB = {
      key: 'poseidon:hedge_b',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_hd_b', quality: 'HD' },
          { type: 'streamwish', code: 'sw_cam_b', quality: 'CAM' }
        ]
      }
    };
    const urlsB = await resolvePoseidonUrls(itemB, 'latino', { hedgeMs: 25 });
    assert.equal(urlsB[0], vhHdUrl, 'HD debe esperar al HD y nunca degradarse a CAM por carrera');
    assert.equal(itemB._actualQuality, 'HD');

    // Caso C: host hls2 con TimeoutError se enfría y promueve hls4 al instante en el siguiente código
    resetResolverHealth();
    const cooled1 = await resolveVidHide('vh_cool_1');
    assert.equal(cooled1, 'https://vidhidepre.com' + hls4Cool1);
    assert.equal(deadHostFetches, 1);

    const cooled2 = await resolveVidHide('vh_cool_2');
    assert.equal(cooled2, 'https://vidhidepre.com' + hls4Cool2);
    assert.equal(deadHostFetches, 1, 'No debe volver a consultar el host hls2 en cooldown');
  } finally {
    pendingTimers.forEach(fn => fn());
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: matchesSearchQuery y buildPoseidonRows unifican "911" con "9-1-1" y resultados en vivo sin fila (0)', () => {
  assert.equal(matchesSearchQuery('9-1-1', '911'), true);
  assert.equal(matchesSearchQuery('9-1-1: Lone Star', '911'), true);
  assert.equal(matchesSearchQuery('911: Llamada Infernal', '911'), true);
  assert.equal(matchesSearchQuery('La Odisea', '911'), false);

  const s1 = { key: 'poseidon:serie:75219', name: '9-1-1', type: 'series', slug: 'series/75219/9-1-1', quality: 'HD' };
  const s2 = { key: 'poseidon:serie:89393', name: '9-1-1: Lone Star', type: 'series', slug: 'series/89393/9-1-1-lone-star', quality: 'HD' };
  const m1 = { key: 'poseidon:movie:911', name: '911: Llamada Infernal', type: 'movie', slug: 'movies/911/llamada', servers: { latino: [{ type: 'vidhide', code: 'abc911' }] } };

  const rows = buildPoseidonRows([], 'all', '911', [s2, m1, s1]);
  assert.equal(rows[0].id, 'ps:search');
  assert.equal(rows.some(r => r.id === 'ps:search_live'), false, 'No debe separar en una segunda fila con (0) arriba');
  assert.equal(rows[0].items.length, 3);
  assert.equal(rows[0].items[0].name, '9-1-1');
});

test('Resolvers: reportStreamStall enfría host y proveedor para saltar a otro servidor disponible', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const swUrl = 'https://cdn.example/sw-fresh-fallback.m3u8';
  const vhUrl = 'https://cdn.example/vh-stalled.m3u8';
  const pack = url => "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + url + "'.split('|')))";
  const requested = [];

  globalThis.fetch = async url => {
    const u = String(url);
    requested.push(u);
    if (u.includes('cdnwish.com/e/sw_fresh')) return { ok: true, status: 200, text: async () => pack(swUrl) };
    if (u.includes('/v/vh_stalled')) return { ok: true, status: 200, text: async () => pack(vhUrl) };
    if (u === swUrl || u === vhUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    reportStreamStall('https://vidhidepre.com/hls2/stalled/master.m3u8');
    const urls = await resolvePoseidonUrls({
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_stalled', quality: 'HD' },
          { type: 'streamwish', code: 'sw_fresh', quality: 'HD' }
        ]
      }
    }, 'latino', { hedgeMs: 0 });
    assert.equal(urls[0], swUrl);
    assert.ok(requested[0].includes('cdnwish.com/e/sw_fresh'));
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: hedged fallback conserva el segundo proveedor y prioriza hls2 directo sobre /stream/', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const proxyHls4 = 'https://vidhidepre.com/stream/fast-proxy/master.m3u8';
  const deadHls2 = 'https://dead-hls2.example/hls2/dead/master.m3u8';
  const directSw = 'https://cdn-centaurus.example/hls2/01/alive/master.m3u8';
  const packedVh = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + deadHls2 + "|hls4|" + proxyHls4 + "'.split('|')))";
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + directSw + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidhidepre.com/v/vh_proxy_slow')) {
      return { ok: true, status: 200, text: async () => packedVh };
    }
    if (u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.includes('cdnwish.com/e/sw_direct_slow')) {
      await new Promise(r => setTimeout(r, 45));
      return { ok: true, status: 200, text: async () => packedSw };
    }
    if (u === directSw) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (u === proxyHls4) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nseg0.ts' };
    if (u === 'https://vidhidepre.com/stream/fast-proxy/seg0.ts') return { ok: true, status: 206, text: async () => '' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const urls = await resolvePoseidonUrls({
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_proxy_slow', quality: 'HD' },
          { type: 'streamwish', code: 'sw_direct_slow', quality: 'HD' }
        ]
      }
    }, 'latino', { hedgeMs: 10 });
    assert.equal(urls[0], directSw, 'hls2 directo debe subir al puesto [0] delante de /stream/');
    assert.ok(urls.indexOf(proxyHls4) >= 1, 'El proxy /stream/ debe conservarse como respaldo en [1]');
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('RepelisPlus: parser jaljz, decodificador nupload tolerante a alias/offset y normalización de slug', () => {
  const html = '<html><script>var other=1; var jaljz = {"type":2,"pos":{"1":{"1":{"0":{"id":"Español","pos":{"0":{"key":"k1","name":"nuuuppp"}}}}}}}; var x = "{ignored}";</script></html>';
  const jaljz = extractBalancedJsonObject(html, 'var jaljz');
  assert.equal(jaljz.type, 2);
  assert.equal(jaljz.pos['1']['1']['0'].pos['0'].key, 'k1');

  // Alias de variable distinto + offset dinámico de 7 dígitos + script _0x... previo + coma final
  const offset = 7002848;
  const targetBase = 'https://sb3.ibra.lat/';
  const encodedArr = targetBase.split('').map(ch => {
    const num = ch.charCodeAt(0) + offset;
    return '"' + Buffer.from('abc' + num + 'xyz').toString('base64') + '"';
  });
  const nuHtml = [
    '<script>var _0xabc=["0x1"];</script>',
    '<script>var aliasBaseArr = [' + encodedArr.join(',') + ',];</script>',
    '<script>var out=""; HdaZRkJFcN.forEach(function Oym(value){ out += String.fromCharCode(parseInt(atob(value).replace(/\\D/g,"")) - ' + offset + '); }); var sesz="TOKEN52CHARS_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";</script>'
  ].join('\n');
  const dec = decodeNuploadPage(nuHtml);
  assert.ok(dec);
  assert.equal(dec.base, targetBase);
  assert.equal(dec.sesz, 'TOKEN52CHARS_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  assert.equal(dec.masterUrl, targetBase + '?s=TOKEN52CHARS_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');

  assert.equal(normalizeRepelisSlug('series/75219/9-1-1/seasons/2/episodes/5'), '9-1-1');
  assert.equal(normalizeRepelisSlug('movies/1058424/hope'), 'hope');
  assert.equal(normalizeRepelisSlug({ name: 'M3GAN 2.0' }), 'm3gan-2-0');
});

test('RepelisPlus: película, serie con reintento watchfun, anti-DMCA, naruto vacío, caché 30m y descriptor', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();

  const mkNuploadHtml = (base, sesz, offset) => {
    const arr = base.split('').map(ch => '"' + Buffer.from('z' + (ch.charCodeAt(0) + offset) + 'q').toString('base64') + '"').join(',');
    return '<script>var L=[' + arr + ']; var a=""; L.forEach(function Oym(value){ a+=String.fromCharCode(parseInt(atob(value).replace(/\\D/g,""))-' + offset + '); }); var sesz="' + sesz + '";</script>';
  };

  let wfFlakyCalls = 0;
  let pageHits = 0;
  const masterUrls = [];

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const hdrs = (init && init.headers) || {};
    if (u === 'https://repelisplus.my/ver/m3gan-2-0/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = ' + JSON.stringify({
          title: 'M3GAN 2.0',
          type: '1',
          '0': { id: 'Latino', pos: { '0': { key: 'k_megan_lat', name: 'nupload' }, '1': { key: 'k_aw', name: 'aw' } } },
          '1': { id: 'Español', pos: { '0': { key: 'k_megan_es', name: 'nupload' } } },
          '2': { id: 'Subtitulado', pos: { '0': { key: 'k_megan_sub', name: 'nupload' } } }
        }) + ';</script>'
      };
    }
    if (u === 'https://repelisplus.my/ver/yellowjackets/') {
      pageHits++;
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = ' + JSON.stringify({
          type: 2,
          pos: {
            '1': {
              '1': {
                '0': { id: 'Español', pos: { '0': { key: 'k_yj_es', name: 'nuuuppp' } } },
                '1': { id: 'Subtitulado', pos: { '0': { key: 'k_yj_sub', name: 'nuuuppp' } } }
              }
            }
          }
        }) + ';</script>'
      };
    }
    if (u === 'https://repelisplus.my/ver/naruto/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = {"type":2,"pos":{"1":{"1":{}}}};</script>'
      };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=')) {
      assert.equal(hdrs.Referer, 'https://repelisplus.my/');
      const key = decodeURIComponent(u.split('key=')[1]);
      if (key === 'k_yj_es') {
        wfFlakyCalls++;
        if (wfFlakyCalls === 1) return { ok: true, status: 200, text: async () => '<iframe src="https://other.invalid/bad"></iframe>' };
      }
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_' + key + '"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/tok_')) {
      assert.equal(hdrs.Referer, 'https://watchhh.top/');
      const key = u.split('tok_')[1];
      const sesz = 'SESZ_' + key + '_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
      return { ok: true, status: 200, text: async () => mkNuploadHtml('https://sb4.ibra.lat/', sesz, 8123456) };
    }
    if (u.startsWith('https://sb4.ibra.lat/?s=')) {
      masterUrls.push(u);
      if (hdrs.Referer !== 'https://nupload.my/') {
        return { ok: true, status: 200, text: async () => '<html><body><h1>File deleted by DMCA request</h1></body></html>' };
      }
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10.0,\nhttps://sb4.ibra.lat/filess/0/abc/video0.ts?m=1&e=9999999999' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const megan = await resolveRepelisPlus('m3gan-2-0', { lang: 'latino' });
    assert.ok(megan.startsWith('https://sb4.ibra.lat/?s=SESZ_k_megan_lat'));

    const meganEs = await resolveRepelisPlus({ type: 'repelisplus', slug: 'm3gan-2-0', lang: 'Español' });
    assert.ok(meganEs.startsWith('https://sb4.ibra.lat/?s=SESZ_k_megan_es'));

    // Serie con fallo transitorio en watchfun (reintento automático) + mapeo Subtitulado -> english
    const yjItem = { type: 'episode', slug: 'yellowjackets', season: 1, number: 1 };
    const yjEs = await resolveRepelisPlus(yjItem, { lang: 'castellano' });
    assert.ok(yjEs.startsWith('https://sb4.ibra.lat/?s=SESZ_k_yj_es'));
    assert.equal(wfFlakyCalls, 2);
    assert.equal(yjItem._actualLang, 'castellano');
    assert.equal(yjItem._sourceProvider, 'repelisplus');

    // Caché de 30 min evita re-consultar cuando no se pasa bypassCache
    const prevHits = masterUrls.length;
    const yjCached = await resolveRepelisPlus(yjItem, { lang: 'castellano' });
    assert.equal(yjCached, yjEs);
    assert.equal(masterUrls.length, prevHits);

    // bypassCache fuerza nueva resolución
    await resolveRepelisPlus(yjItem, { lang: 'castellano', bypassCache: true });
    assert.equal(masterUrls.length, prevHits + 1);

    // Descriptor en resolveSingleDescriptor + isResolvableServer
    assert.equal(isResolvableServer({ type: 'repelisplus', slug: 'yellowjackets' }), true);
    assert.equal(isResolvableServer('repelisplus:m3gan-2-0'), true);
    const viaDesc = await resolveSingleDescriptor({ type: 'repelisplus', slug: 'yellowjackets', season: 1, episode: 1, lang: 'subtitulado' });
    assert.ok(viaDesc.startsWith('https://sb4.ibra.lat/?s=SESZ_k_yj_sub'));
    assert.equal(pageHits, 1, 'La página jaljz de yellowjackets debe quedar cacheada 30 min');

    // Naruto: rechazo limpio sin romper
    await assert.rejects(resolveRepelisPlus('naruto', { season: 1, episode: 1 }), /sin enlaces nupload/i);
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: resolveStreamWish usa embedwish como espejo y resolvePoseidonUrls detalla la causa real al caer', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const swUrl = 'https://cdn-centaurus.example/hls2/embedwish-ok/master.m3u8';
  const packedOk = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swUrl + "'.split('|')))";
  const packed502 = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|https://node502.example/master.m3u8|hls3|https://dead3.example/m.txt'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/sw_embed_fallback')) return { ok: true, status: 200, text: async () => '<html>Loading SPA</html>' };
    if (u.includes('embedwish.com/e/sw_embed_fallback')) return { ok: true, status: 200, text: async () => packedOk };
    if (u === swUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };

    if (u.includes('/v/vh_gone_diag')) return { ok: true, status: 200, text: async () => 'File is no longer available' };
    if (u.includes('cdnwish.com/e/sw_dead_diag')) return { ok: true, status: 200, text: async () => packed502 };
    if (u.includes('node502.example')) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const got = await resolveStreamWish('sw_embed_fallback');
    assert.equal(got, swUrl);

    const ep = {
      key: 'poseidon:ep:911_2x5',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_gone_diag', quality: 'HD' },
          { type: 'streamwish', code: 'sw_dead_diag', quality: 'HD' }
        ]
      }
    };
    await assert.rejects(() => resolvePoseidonUrls(ep, 'latino', { hedgeMs: 0 }));
    assert.match(ep._lastError, /VidHide: archivo eliminado o expirado/);
    assert.match(ep._lastError, /StreamWish: nodo caído/);
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Fallback Poseidon -> RepelisPlus: 9-1-1 T2:E5 caído, Poseidon sano no consulta Repelis y refresh ante 403/stall', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();

  const mkNuploadHtml = (base, sesz, offset) => {
    const arr = base.split('').map(ch => '"' + Buffer.from('a' + (ch.charCodeAt(0) + offset) + 'b').toString('base64') + '"').join(',');
    return '<script>var R=[' + arr + ']; var s=""; R.forEach(function Oym(value){ s+=String.fromCharCode(parseInt(atob(value).replace(/\\D/g,""))-' + offset + '); }); var sesz="' + sesz + '";</script>';
  };

  let repelisHits = 0;
  let tokenSeq = 0;
  let swE4Seq = 0;

  globalThis.fetch = async url => {
    const u = String(url);
    // Poseidon T2:E5: VidHide borrado y StreamWish muerto
    if (u.includes('/v/vh_e5_dead')) return { ok: true, status: 200, text: async () => 'File is no longer available' };
    if (u.includes('cdnwish.com/e/sw_e5_dead')) return { ok: true, status: 200, text: async () => 'File was deleted' };
    if (u.includes('/serie/75219/9-1-1/temporada/2/episodio/5')) {
      return {
        ok: true,
        status: 200,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisEpisode: { videos: { latino: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=e5dead' }] } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=e5dead')) return { ok: true, status: 200, text: async () => 'var url = "https://vidhidepre.com/v/vh_e5_dead";' };

    // Poseidon T2:E4: StreamWish al inicio vivo pero luego sufre stall en TV y regenera token en mismo host
    if (u.includes('/v/vh_e4_dead')) return { ok: true, status: 200, text: async () => 'File is no longer available' };
    if (u.includes('cdnwish.com/e/sw_e4_flaky')) {
      const pack = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|https://cdn-flaky.example/e4/master.m3u8?t=" + (++swE4Seq) + "'.split('|')))";
      return { ok: true, status: 200, text: async () => pack };
    }
    if (u.includes('/serie/75219/9-1-1/temporada/2/episodio/4')) {
      return {
        ok: true,
        status: 200,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisEpisode: { videos: { latino: [{ cyberlocker: 'streamwish', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=e4sw' }] } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=e4sw')) return { ok: true, status: 200, text: async () => 'var url = "https://streamwish.to/e/sw_e4_flaky";' };

    // Poseidon sano (no debe tocar RepelisPlus)
    if (u.includes('/v/vh_healthy')) {
      const pack = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|https://cdn.example/healthy/master.m3u8'.split('|')))";
      return { ok: true, status: 200, text: async () => pack };
    }
    if (u === 'https://cdn.example/healthy/master.m3u8') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }

    // RepelisPlus para 9-1-1
    if (u === 'https://repelisplus.my/ver/9-1-1/') {
      repelisHits++;
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = ' + JSON.stringify({
          type: 2,
          pos: {
            '2': {
              '4': { '0': { id: 'Latino', pos: { '0': { key: 'k_911_2x4', name: 'nuuuppp' } } } },
              '5': { '0': { id: 'Latino', pos: { '0': { key: 'k_911_2x5', name: 'nuuuppp' } } } }
            }
          }
        }) + ';</script>'
      };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=')) {
      const key = decodeURIComponent(u.split('key=')[1]);
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/' + key + '_' + (++tokenSeq) + '"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/')) {
      const tok = u.split('/watch/')[1];
      return { ok: true, status: 200, text: async () => mkNuploadHtml('https://sb2.ibra.lat/', 'SESZ_' + tok + '_123456789012345678901234567890', 6543210) };
    }
    if (u.startsWith('https://sb2.ibra.lat/?s=')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nhttps://sb2.ibra.lat/filess/0/a/video0.ts?m=x&e=9999999999' };
    }

    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // 1. Poseidon sano -> cero peticiones a RepelisPlus
    const okItem = { key: 'poseidon:ok', servers: { latino: [{ type: 'vidhide', code: 'vh_healthy', quality: 'HD' }] } };
    const okUrls = await resolvePoseidonUrls(okItem, 'latino');
    assert.equal(okUrls[0], 'https://cdn.example/healthy/master.m3u8');
    assert.equal(repelisHits, 0);

    // 2. 9-1-1 T2:E5 caído en Poseidon -> cae automáticamente a RepelisPlus Latino
    const ep5 = {
      type: 'episode',
      src: 'poseidon',
      seriesName: '9-1-1',
      season: 2,
      number: 5,
      slug: 'series/75219/9-1-1/seasons/2/episodes/5',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_e5_dead', quality: 'HD' },
          { type: 'streamwish', code: 'sw_e5_dead', quality: 'HD' }
        ]
      }
    };
    const ep5Urls = await resolvePoseidonUrls(ep5, 'latino');
    assert.ok(ep5Urls[0].startsWith('https://sb2.ibra.lat/?s=SESZ_k_911_2x5_'));
    assert.equal(ep5._sourceProvider, 'repelisplus');
    assert.equal(ep5._actualLang, 'latino');

    // 3. Expiración 403 durante reproducción en RepelisPlus -> refreshPoseidonUrls regenera el master
    const refreshed5 = await refreshPoseidonUrls(ep5, 'latino');
    assert.ok(refreshed5[0].startsWith('https://sb2.ibra.lat/?s=SESZ_k_911_2x5_'));
    assert.notEqual(refreshed5[0], ep5Urls[0]);

    // 4. 9-1-1 T2:E4 con StreamWish fallando en reproducción (stall) -> refreshPoseidonUrls salta a RepelisPlus
    const ep4 = {
      type: 'episode',
      src: 'poseidon',
      seriesName: '9-1-1',
      season: 2,
      number: 4,
      slug: 'series/75219/9-1-1/seasons/2/episodes/4',
      _urls: ['https://cdn-flaky.example/e4/master.m3u8'],
      servers: {
        latino: [{ type: 'streamwish', code: 'sw_e4_flaky', quality: 'HD' }]
      }
    };
    reportStreamStall('https://cdn-flaky.example/e4/master.m3u8');
    const ep4Refreshed = await refreshPoseidonUrls(ep4, 'latino');
    assert.ok(ep4Refreshed[0].startsWith('https://sb2.ibra.lat/?s=SESZ_k_911_2x4_'));

    // 5. player-attempts fuerza hls.js para URLs de RepelisPlus en TV y expone orden poseidon -> repelisplus
    assert.deepEqual(PROVIDER_ATTEMPT_ORDER, ['poseidon', 'cuevanas3', 'repelisplus']);
    const tvAttempts = attemptsFor(['https://sb2.ibra.lat/?s=abc123def456'], { isTV: true });
    assert.equal(tvAttempts[0].engine, 'hls');
    assert.equal(tvAttempts[1].engine, 'native');

    // 6. Regresión real 9-1-1 T2:E4: si StreamWish devuelve 200 #EXTM3U al master en un host enfriado tras stall (sin hls4),
    // probeHlsMaster NO debe borrar el cooldown ni devolver cdn-flaky; debe saltar a RepelisPlus.
    resetResolverHealth();
    let masterProbeCount = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://cdn-flaky.example/e4/master.m3u8')) {
        masterProbeCount++;
        return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nseg.m3u8' };
      }
      if (u.includes('cdnwish.com/e/sw_e4_probe')) {
        const pack = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|https://cdn-flaky.example/e4/master.m3u8?t=99|hls3|https://dead.example/hls3/master.txt'.split('|')))";
        return { ok: true, status: 200, text: async () => pack };
      }
      if (u.includes('/serie/75219/9-1-1/temporada/2/episodio/4')) {
        return {
          ok: true,
          status: 200,
          text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
            props: { pageProps: { thisEpisode: { videos: { latino: [{ cyberlocker: 'streamwish', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=e4probe' }] } } } }
          }) + '</script>'
        };
      }
      if (u.endsWith('h=e4probe')) return { ok: true, status: 200, text: async () => 'var url = "https://streamwish.to/e/sw_e4_probe";' };
      return prevFetch(url, init);
    };
    try {
      reportStreamStall('https://cdn-flaky.example/e4/master.m3u8?t=1');
      const ep4Probe = {
        type: 'episode',
        src: 'poseidon',
        seriesName: '9-1-1',
        season: 2,
        number: 4,
        slug: 'series/75219/9-1-1/seasons/2/episodes/4',
        _urls: ['https://cdn-flaky.example/e4/master.m3u8?t=1'],
        servers: { latino: [{ type: 'streamwish', code: 'sw_e4_probe', quality: 'HD' }] }
      };
      const rescued = await refreshPoseidonUrls(ep4Probe, 'latino');
      assert.equal(masterProbeCount, 0, 'No debe sondear master del host enfriado cuando no hay hls4');
      assert.ok(rescued[0].startsWith('https://sb2.ibra.lat/?s=SESZ_k_911_2x4_'));
      assert.equal(ep4Probe._sourceProvider, 'repelisplus');
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('RepelisPlus: mapeo estricto (sin falsos positivos ni mezcla película/serie), searchRepelisLive e inspectRepelisTitle honestos', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();

  const mkNuploadHtml = (base, sesz, offset) => {
    const arr = base.split('').map(ch => '"' + Buffer.from('x' + (ch.charCodeAt(0) + offset) + 'y').toString('base64') + '"').join(',');
    return '<script>var K=[' + arr + ']; var s=""; K.forEach(function Oym(value){ s+=String.fromCharCode(parseInt(atob(value).replace(/\\D/g,""))-' + offset + '); }); var sesz="' + sesz + '";</script>';
  };

  globalThis.fetch = async url => {
    const u = String(url);
    if (u === 'https://repelisplus.my/ver/titulo-inexistente/') {
      return { ok: false, status: 404, text: async () => 'Not Found' };
    }
    if (u === 'https://repelisplus.my/?s=Titulo%20Inexistente' || u === 'https://repelisplus.my/?s=titulo%20inexistente') {
      return {
        ok: true,
        status: 200,
        text: async () => '<a href="https://repelisplus.my/ver/otra-peli-nada-que-ver/"><img src="https://cnddim.xyz/p.jpg"><h4>Otra Película</h4></a>'
      };
    }
    if (u === 'https://repelisplus.my/ver/fargo/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = ' + JSON.stringify({
          title: 'Fargo (Película)',
          type: '1',
          '0': { id: 'Latino', pos: { '0': { key: 'k_fargo_movie', name: 'nupload' } } }
        }) + ';</script>'
      };
    }
    if (u === 'https://repelisplus.my/?s=Fargo') {
      return {
        ok: true,
        status: 200,
        text: async () => [
          '<a href="https://repelisplus.my/ver/fargo/"><h4>Fargo</h4></a>',
          '<a href="https://repelisplus.my/ver/fargo-serie-tv/"><h4>Fargo</h4></a>'
        ].join('')
      };
    }
    if (u === 'https://repelisplus.my/ver/fargo-serie-tv/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz = ' + JSON.stringify({
          title: 'Fargo',
          type: 2,
          pos: { '2': { '5': { '0': { id: 'Latino', pos: { '0': { key: 'k_fargo_s2e5', name: 'nuuuppp' } } } } } }
        }) + ';</script>'
      };
    }
    if (u === 'https://repelisplus.my/?s=ranma') {
      return {
        ok: true,
        status: 200,
        text: async () => [
          '<div class="ksaj"><a href="https://repelisplus.my/ver/ranma-1-2-2/"><img src="https://cnddim.xyz/ranma.jpg"><h4>Ranma 1/2</h4></a></div>',
          '<div class="ksaj"><a href="https://repelisplus.my/ver/la-odisea/"><img src="https://cnddim.xyz/odisea.jpg"><h4>La Odisea</h4></a></div>',
          '<div class="ksaj"><a href="https://repelisplus.my/ver/naruto/"><img src="https://cnddim.xyz/naruto.jpg"><h4>Naruto</h4></a></div>'
        ].join('')
      };
    }
    if (u === 'https://repelisplus.my/?s=yellowjackets') {
      return { ok: true, status: 200, text: async () => '<html><body>Sin tarjetas</body></html>' };
    }
    if (u === 'https://repelisplus.my/ver/yellowjackets/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<meta property="og:image" content="https://cnddim.xyz/yj-art.jpg"><meta name="description" content="RepelisPlus, Ver Yellowjackets en repelis plus HD, pelisplus, Audio Latino, Castellaño y Subtitulado Supervivencia en el bosque."><script>var jaljz = ' + JSON.stringify({
          title: 'Yellowjackets',
          type: 2,
          uroa: '//cnddim.xyz/sys/series/v2/',
          pos: {
            '1': {
              '1': {
                title: 'Episodio 1',
                image: 'ep1.jpg',
                '0': { id: 'Español', pos: { '0': { key: 'k_yj1_es', name: 'nuuuppp' } } },
                '1': { id: 'Subtitulado', pos: { '0': { key: 'k_yj1_sub', name: 'nuuuppp' } } }
              }
            }
          }
        }) + ';</script>'
      };
    }
    if (u === 'https://repelisplus.my/ver/m3gan-2-0/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<meta property="og:image" content="https://cnddim.xyz/megan.jpg"><script>var jaljz = ' + JSON.stringify({
          title: 'M3GAN 2.0',
          type: '1',
          '2': { id: 'Subtitulado', pos: { '0': { key: 'k_m_sub', name: 'nupload' } } },
          '0': { id: 'Latino', pos: { '0': { key: 'k_m_lat', name: 'nupload' } } },
          '1': { id: 'Español', pos: { '0': { key: 'k_m_es', name: 'nupload' } } }
        }) + ';</script>'
      };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=')) {
      const key = decodeURIComponent(u.split('key=')[1]);
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/' + key + '"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/')) {
      const tok = u.split('/watch/')[1];
      return { ok: true, status: 200, text: async () => mkNuploadHtml('https://sb3.ibra.lat/', 'SESZ_' + tok + '_123456789012345678901234567890', 7123456) };
    }
    if (u.startsWith('https://sb3.ibra.lat/?s=')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nhttps://sb3.ibra.lat/filess/0/a/video0.ts?m=1&e=9999999999' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // 1. Hueco #1: título inexistente no cae a un resultado irrelevante
    await assert.rejects(resolveRepelisPlus({ name: 'Titulo Inexistente', slug: 'titulo-inexistente' }), /no encontrado/i);

    // 2. Hueco #2: episodio T2:E5 de Fargo no reproduce la película /ver/fargo/ sino busca y usa la serie /ver/fargo-serie-tv/
    const fargoEp = { type: 'episode', seriesName: 'Fargo', slug: 'series/60622/fargo/seasons/2/episodes/5', season: 2, number: 5 };
    const fargoUrl = await resolveRepelisPlus(fargoEp, { lang: 'latino' });
    assert.ok(fargoUrl.includes('k_fargo_s2e5'));
    assert.equal(fargoEp._repelisSlug, 'fargo-serie-tv');
    assert.equal(fargoEp._actualQuality, '', 'No debe inventar etiqueta HD cuando el proveedor no la declara');

    // 3. searchRepelisLive deduplica lo que ya tiene Poseidon y excluye naruto
    const ranmaCards = await searchRepelisLive('ranma', [{ name: 'La Odisea' }]);
    assert.equal(ranmaCards.length, 1);
    assert.equal(ranmaCards[0].name, 'Ranma 1/2');
    assert.equal(ranmaCards[0].quality, '');
    assert.deepEqual(ranmaCards[0].languages, []);
    assert.equal(ranmaCards[0].repelisOnly, true);

    // Fallback directo /ver/yellowjackets/ cuando ?s= no devuelve tarjetas
    const yjCards = await searchRepelisLive('yellowjackets', []);
    assert.equal(yjCards.length, 1);
    assert.equal(yjCards[0].type, 'series');
    assert.equal(yjCards[0].repelisSlug, 'yellowjackets');

    // 4. inspectRepelisTitle hidrata Yellowjackets con temporadas, miniaturas uroa e idiomas reales en orden estricto
    const yjHydrated = await inspectRepelisTitle(yjCards[0]);
    assert.equal(yjHydrated.type, 'series');
    assert.equal(yjHydrated.seasons.length, 1);
    assert.deepEqual(yjHydrated.languages, ['castellano', 'english']);
    assert.equal(yjHydrated.quality, '');
    assert.equal(yjHydrated.overview, 'Supervivencia en el bosque.');
    const ep1 = yjHydrated.seasons[0].episodes[0];
    assert.equal(ep1.poster, 'https://cnddim.xyz/sys/series/v2/ep1.jpg');
    assert.deepEqual(ep1.languages, ['castellano', 'english']);
    assert.equal(ep1.servers.castellano[0].type, 'repelisplus');

    // 5. inspectRepelisTitle hidrata película type="1" con orden estricto latino -> castellano -> english
    const meganHydrated = await inspectRepelisTitle({ key: 'repelis:m3gan-2-0', type: 'movie', src: 'poseidon', repelisOnly: true, repelisSlug: 'm3gan-2-0', name: 'M3GAN 2.0' });
    assert.equal(meganHydrated.type, 'movie');
    assert.deepEqual(meganHydrated.languages, ['latino', 'castellano', 'english']);
    assert.equal(meganHydrated.quality, '');

    // 6. resolvePoseidonUrls y refreshPoseidonUrls sobre título repelisOnly marcan _sourceProvider y nunca tocan poseidonhd2.co
    const meganUrls = await resolvePoseidonUrls(meganHydrated, 'latino');
    assert.ok(meganUrls[0].includes('k_m_lat'));
    assert.equal(meganHydrated._sourceProvider, 'repelisplus');
    assert.equal(meganHydrated._actualQuality, '');
    const meganRefreshed = await refreshPoseidonUrls(meganHydrated, 'latino');
    assert.ok(meganRefreshed[0].includes('k_m_lat'));

    // 7. Ficha repelisOnly sincronizada desde otra TV (servers:{}, slug:'', languages:[]) resuelve directo y puebla idiomas
    const syncedMovie = {
      key: 'repelis:m3gan-2-0',
      type: 'movie',
      src: 'poseidon',
      slug: '',
      repelisOnly: true,
      repelisSlug: 'm3gan-2-0',
      name: 'M3GAN 2.0',
      servers: {},
      languages: []
    };
    const syncedUrls = await resolvePoseidonUrls(syncedMovie, 'latino');
    assert.ok(syncedUrls[0].includes('k_m_lat'));
    assert.deepEqual(syncedMovie.languages, ['latino', 'castellano', 'english']);
    assert.equal(syncedMovie._sourceProvider, 'repelisplus');

    // 8. En TVs sin proxy de cabeceras (forceRepelis:false), inspectRepelisTitle y resolvePoseidonUrls no disparan fetches inútiles
    const prevFetch = globalThis.fetch;
    let callsWhenDisabled = 0;
    globalThis.fetch = async () => { callsWhenDisabled++; throw new Error('Should not fetch when disabled'); };
    try {
      const intact = await inspectRepelisTitle({ repelisSlug: 'm3gan-2-0', name: 'M3GAN 2.0' }, 3000, { forceRepelis: false });
      assert.equal(intact.name, 'M3GAN 2.0');
      assert.equal(callsWhenDisabled, 0);
      await assert.rejects(
        resolvePoseidonUrls(Object.assign({}, syncedMovie, { languages: [] }), 'latino', { forceRepelis: false }),
        /Ningún servidor respondió/
      );
      assert.equal(callsWhenDisabled, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('servidores rápidos primero: hedging ágil elige el locker más veloz y mantiene Poseidon antes que Repelis', async () => {
  resetResolverHealth();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (init && init.method === 'HEAD') return { ok: true, status: 200, text: async () => '' };
    if (u.includes('vidhidepre.com/v/slowvh') || u.includes('callistanise.com') || u.includes('filelions.to')) {
      await new Promise(r => setTimeout(r, 120));
      return { ok: true, status: 200, text: async () => '<html>No packed</html>' };
    }
    if (u.includes('vidara.to/api/stream')) {
      return { ok: true, status: 200, json: async () => ({ streaming_url: 'https://cdn-fast.example/vidara.m3u8' }), text: async () => JSON.stringify({ streaming_url: 'https://cdn-fast.example/vidara.m3u8' }) };
    }
    if (u === 'https://cdn-fast.example/vidara.m3u8') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nhttps://cdn-fast.example/seg.ts' };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  try {
    const urls = await resolvePoseidonUrls({
      key: 'poseidon:speed-test',
      type: 'movie',
      name: 'Speed Test',
      servers: {
        latino: [
          { type: 'vidhide', code: 'slowvh', quality: 'HD' },
          { type: 'vidara', code: 'fastvid', quality: 'HD' },
          { type: 'repelisplus', repelisSlug: 'speed-test', quality: 'HD' }
        ]
      }
    }, 'latino', { hedgeMs: 25, forceRepelis: true });
    assert.equal(urls[0], 'https://cdn-fast.example/vidara.m3u8');
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('estrenos RepelisPlus: agrega exclusivos a Últimas películas/series, descarta 404/Naruto y respeta Poseidon', async () => {
  resetResolverHealth();
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async url => {
    calls++;
    const u = String(url);
    if (u === 'https://repelisplus.my/') {
      return {
        ok: true,
        status: 200,
        text: async () => [
          '<a href="https://repelisplus.my/ver/la-odisea/"><img data-src="https://cnddim.xyz/odisea.jpg"><h4>La Odisea</h4></a>',
          '<a href="https://repelisplus.my/ver/sin-imagen/"><img data-src="https://imgs.repelisplus.hair/404x.jpg"><h4>Sin Imagen</h4></a>',
          '<a href="https://repelisplus.my/ver/m3gan-2-0/"><img data-src="https://cnddim.xyz/megan2.jpg"><h4>M3GAN 2.0</h4></a>'
        ].join('')
      };
    }
    if (u === 'https://repelisplus.my/series/') {
      return {
        ok: true,
        status: 200,
        text: async () => [
          '<a href="https://repelisplus.my/ver/naruto/"><img data-src="https://cnddim.xyz/naruto.jpg"><h4>Naruto</h4></a>',
          '<a href="https://repelisplus.my/ver/yellowjackets/"><img data-src="https://cnddim.xyz/yj.jpg"><h4>Yellowjackets</h4></a>'
        ].join('')
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  try {
    const emptyOff = await loadRepelisLiveFeed([{ name: 'La Odisea' }], 3000, { forceRepelis: false });
    assert.deepEqual(emptyOff, { latestMovies: [], latestSeries: [] });
    assert.equal(calls, 0);

    const feed = await loadRepelisLiveFeed([{ name: 'La Odisea' }], 3000);
    assert.equal(feed.latestMovies.length, 1);
    assert.equal(feed.latestMovies[0].repelisSlug, 'm3gan-2-0');
    assert.equal(feed.latestMovies[0].type, 'movie');
    assert.equal(feed.latestMovies[0].repelisOnly, true);
    assert.equal(feed.latestSeries.length, 1);
    assert.equal(feed.latestSeries[0].repelisSlug, 'yellowjackets');
    assert.equal(feed.latestSeries[0].type, 'series');
    assert.equal(feed.latestSeries[0].repelisOnly, true);

    // buildPoseidonRows expone fila dedicada de RepelisPlus tanto en "all" como en "latest"
    const allRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'all', '', [], {
      latestMovies: INITIAL_POSEIDON_MOVIES.slice(0, 4),
      repelisExclusives: [feed.latestMovies[0], feed.latestSeries[0]]
    });
    assert.ok(allRows.some(r => r.id === 'ps:repelis_exclusives' && r.items.length === 2));
    const latestRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'latest', '', [], {
      latestMovies: INITIAL_POSEIDON_MOVIES.slice(0, 4),
      repelisExclusives: [feed.latestMovies[0], feed.latestSeries[0]]
    });
    assert.ok(latestRows.some(r => r.id === 'ps:repelis_exclusives' && r.items.length === 2));
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('refreshPoseidonUrls: salta directo a RepelisPlus si Poseidon ya está enfriado sin repetir re-raspado', async () => {
  resetResolverHealth();
  const oldFetch = globalThis.fetch;
  let poseidonCalls = 0;
  const arr = 'https://sb3.ibra.lat/'.split('').map(c => '"' + Buffer.from('a' + (c.charCodeAt(0) + 7123456) + 'b').toString('base64') + '"').join(',');
  const nuHtml = '<script>var L=[' + arr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-7123456); }); var sesz="SESZ_DIRECT_FAST_123456789012345678901234567890";</script>';

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('poseidonhd2.co')) {
      poseidonCalls++;
      throw new Error('Should not re-scrape Poseidon when already cooled');
    }
    if (u === 'https://repelisplus.my/ver/test-fast/') {
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":2,"pos":{"1":{"1":{"0":{"id":"Latino","pos":{"0":{"key":"k_fast","name":"nuuuppp"}}}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_fast')) {
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_fast"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/tok_fast')) {
      return { ok: true, status: 200, text: async () => nuHtml };
    }
    if (u.startsWith('https://sb3.ibra.lat/?s=')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:10,\nhttps://sb3.ibra.lat/filess/0/a/video0.ts?m=1&e=9999999999' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const deadUrl = 'https://cdn-centaurus.example/hls2/01/test/master.m3u8';
    reportStreamStall(deadUrl);
    reportStreamStall('streamwish:sw_dead');
    const ep = {
      type: 'episode',
      src: 'poseidon',
      slug: 'series/123/test-fast/seasons/1/episodes/1',
      repelisSlug: 'test-fast',
      season: 1,
      number: 1,
      _urls: [deadUrl],
      servers: { latino: [{ type: 'streamwish', code: 'sw_dead', quality: 'HD' }] }
    };
    const urls = await refreshPoseidonUrls(ep, 'latino');
    assert.equal(poseidonCalls, 0);
    assert.ok(urls[0].includes('SESZ_DIRECT_FAST'));
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.3: skipRepelis protege cuota de nupload y recordTrace registra alternancias en vivo', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  let repelisCalls = 0;

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('repelisplus.my/ver/')) {
      repelisCalls++;
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":2,"pos":{"2":{"5":{"0":{"id":"Latino","pos":{"0":{"key":"k_911_rl","name":"nuuuppp"}}}}}}};</script>' };
    }
    if (u.includes('watchhh.top') || u.includes('watchfun.top') || u.includes('nupload.my') || u.includes('repelisplus.my')) {
      repelisCalls++;
      return { ok: true, status: 200, text: async () => '<html><iframe src="https://voe.sx/e/abc"></iframe></html>' };
    }
    return { ok: false, status: 502, text: async () => 'Bad Gateway' };
  };

  try {
    const ep = {
      type: 'episode',
      src: 'poseidon',
      seriesName: '9-1-1',
      repelisSlug: '9-1-1',
      season: 2,
      number: 5,
      slug: 'series/75219/9-1-1/seasons/2/episodes/5',
      servers: { latino: [{ type: 'streamwish', code: 'sw_down', quality: 'HD' }] }
    };
    await assert.rejects(resolvePoseidonUrls(ep, 'latino', { skipRepelis: true }));
    assert.equal(repelisCalls, 0, 'Pre-carga silenciosa no debe consumir cuota de RepelisPlus/nupload');
    assert.equal(recentTrace().length, 0, 'Pre-carga silenciosa no debe llenar la traza en vivo');

    // Al reproducir de verdad (sin skipRepelis), sí intenta RepelisPlus, detecta voe.sx y lo registra en el log en vivo
    await assert.rejects(resolvePoseidonUrls(ep, 'latino'));
    assert.ok(repelisCalls > 0);
    assert.match(ep._lastError, /voe\.sx/i);
    const traces = recentTrace();
    assert.ok(traces.some(t => t.w === '9-1-1 T2:E5' && /RepelisPlus/i.test(t.m)));

    recordTrace('Prueba manual', 'Test');
    assert.equal(recentTrace()[0].m, 'Prueba manual');
    clearTrace();
    assert.equal(recentTrace().length, 0);
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.4: proxy /stream/ con segmentos 404 se descarta hacia RepelisPlus sin enfriar cdnwish ni servir caché enfriada', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const deadHls2 = 'https://dead-node.example/hls2/e1/master.m3u8';
  const brokenProxy = '/stream/tok404/master.m3u8';
  const healthyHls2 = 'https://cdn-centaurus.example/hls2/ok/master.m3u8';
  const backupHls2 = 'https://cdn-alt.example/hls2/ok/master.m3u8';
  const pack = (k1, v1, k2, v2) => {
    const o = k2 ? '{"0":"1","2":"3"}' : '{"0":"1"}';
    const d = k2 ? [k1, v1, k2, v2] : [k1, v1];
    return "eval(function(p,a,c,k,e,d){return p;}('" + o + "'," + d.length + "," + d.length + ",'" + d.join('|') + "'.split('|')))";
  };
  const arr = 'https://sb4.ibra.lat/'.split('').map(c => '"' + Buffer.from('x' + (c.charCodeAt(0) + 6123456) + 'y').toString('base64') + '"').join(',');
  const nuHtml = '<script>var L=[' + arr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-6123456); }); var sesz="SESZ_RP_FALLBACK_123456789012345678901234567890";</script>';

  let swCooledFetches = 0;
  let backupDeadNow = false;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/e/sw_broken_proxy')) return { ok: true, status: 200, text: async () => pack('hls2', deadHls2, 'hls4', brokenProxy) };
    if (u.includes('cdnwish.com/e/sw_healthy_after')) return { ok: true, status: 200, text: async () => pack('hls2', healthyHls2) };
    if (u.includes('cdnwish.com/e/sw_cooled_cache')) { swCooledFetches++; return { ok: true, status: 200, text: async () => pack('hls2', backupHls2) }; }
    if (u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.endsWith('/stream/tok404/master.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\nindex-f1-v1-a1.m3u8' };
    if (u.endsWith('/stream/tok404/index-f1-v1-a1.m3u8')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://p16-ad-site-sign-sg.tiktokcdn.com/seg0.image\nhttps://p16-ad-site-sign-sg.tiktokcdn.com/seg1.image' };
    }
    if (u.includes('tiktokcdn.com/seg')) return { ok: false, status: 404, text: async () => 'not found' };
    if (u === healthyHls2) return { ok: true, status: 200, text: async () => '#EXTM3U\nindex.m3u8' };
    if (u === backupHls2) {
      if (backupDeadNow) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
      return { ok: true, status: 200, text: async () => '#EXTM3U\nindex.m3u8' };
    }
    if (u === 'https://repelisplus.my/ver/9-1-1/') {
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":2,"pos":{"2":{"1":{"0":{"id":"Latino","pos":{"0":{"key":"k_e1_rp","name":"nuuuppp"}}}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_e1_rp')) return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_e1"></iframe>' };
    if (u.startsWith('https://nupload.my/watch/tok_e1')) return { ok: true, status: 200, text: async () => nuHtml };
    if (u.startsWith('https://sb4.ibra.lat/?s=')) return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://sb4.ibra.lat/filess/0/a/video0.ts' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const ep1 = {
      type: 'episode', src: 'poseidon', seriesName: '9-1-1', season: 2, number: 1,
      slug: 'series/75219/9-1-1/seasons/2/episodes/1',
      servers: { latino: [{ type: 'streamwish', code: 'sw_broken_proxy', quality: 'HD' }] }
    };
    const urls1 = await resolvePoseidonUrls(ep1, 'latino');
    assert.ok(urls1[0].startsWith('https://sb4.ibra.lat/?s=SESZ_RP_FALLBACK'));
    assert.equal(ep1._sourceProvider, 'repelisplus');
    assert.ok(recentTrace().some(t => /Proxy \/stream\/ roto/i.test(t.m)));

    // cdnwish.com sigue sano para otros episodios
    const epOk = await resolveStreamWish('sw_healthy_after');
    assert.equal(epOk, healthyHls2);

    // Un stream enfriado con reportStreamStall NO vuelve desde caché y si el hls2 único da 502 debe rechazarse
    const beforeCool = await resolveStreamWish('sw_cooled_cache');
    assert.equal(beforeCool, backupHls2);
    assert.equal(swCooledFetches, 1);
    reportStreamStall(backupHls2);
    backupDeadNow = true;
    await assert.rejects(resolveStreamWish('sw_cooled_cache'), /no se encontró stream HLS|no se pudo resolver/i);
    assert.equal(swCooledFetches, 2, 'Debe ignorar caché enfriada, volver a consultar el locker y rechazar hls2 502');
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.6: latino nunca se reemplaza con castellano ni arrastra URL hls2 muerta ni contagia preferencia', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const deadLatHls2 = 'https://dead-acek.example/hls2/e4/master.m3u8';
  const healthyLatProxy = '/stream/lat_ok/master.m3u8';
  const directEspHls2 = 'https://esp-direct.example/hls2/e4/master.m3u8';
  const pack = (k1, v1, k2, v2) => {
    const o = k2 ? '{"0":"1","2":"3"}' : '{"0":"1"}';
    const d = k2 ? [k1, v1, k2, v2] : [k1, v1];
    return "eval(function(p,a,c,k,e,d){return p;}('" + o + "'," + d.length + "," + d.length + ",'" + d.join('|') + "'.split('|')))";
  };

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh_lat_proxy')) return { ok: true, status: 200, text: async () => pack('hls2', deadLatHls2, 'hls4', healthyLatProxy) };
    if (u.includes('cdnwish.com/e/sw_esp_direct')) return { ok: true, status: 200, text: async () => pack('hls2', directEspHls2) };
    if (u === deadLatHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u === 'https://vidhidepre.com/stream/lat_ok/master.m3u8') return { ok: true, status: 200, text: async () => '#EXTM3U\nseg0.ts' };
    if (u === 'https://vidhidepre.com/stream/lat_ok/seg0.ts') return { ok: true, status: 206, text: async () => '' };
    if (u === directEspHls2) return { ok: true, status: 200, text: async () => '#EXTM3U\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const item = {
      key: 'poseidon:ep:t3e4',
      type: 'episode',
      src: 'poseidon',
      seriesKey: 'poseidon:serie:75219',
      seriesName: '9-1-1',
      season: 3,
      number: 4,
      servers: {
        latino: [{ type: 'vidhide', code: 'vh_lat_proxy', quality: 'HD' }],
        castellano: [{ type: 'streamwish', code: 'sw_esp_direct', quality: 'HD' }]
      }
    };
    const urls = await resolvePoseidonUrls(item, 'latino');
    assert.equal(item._actualLang, 'latino');
    assert.equal(urls[0], 'https://vidhidepre.com/stream/lat_ok/master.m3u8', 'No debe promover castellano por encima del proxy latino');
    assert.equal(urls.length, 1, 'No debe meter la URL hls2 muerta ni castellano como respaldo de latino');

    // Guardar progreso tras caer un episodio puntual a castellano conserva _preferredLang ('latino')
    const fallbackEp = {
      type: 'episode',
      key: 'poseidon:ep:t3e5',
      seriesKey: 'poseidon:serie:75219',
      seriesName: '9-1-1',
      season: 3,
      number: 5,
      title: 'E5',
      _preferredLang: 'latino',
      _actualLang: 'castellano'
    };
    const nextEp = {
      type: 'episode',
      key: 'poseidon:ep:t3e6',
      seriesKey: 'poseidon:serie:75219',
      seriesName: '9-1-1',
      season: 3,
      number: 6,
      title: 'E6'
    };
    store.saveProgress(fallbackEp, 300, 2700);
    assert.equal(store.getProgress(fallbackEp.key).lang, 'latino');
    assert.equal(store.getProgress(fallbackEp.key).explicitLang, false);
    store.advanceSeriesProgress(fallbackEp, nextEp);
    assert.equal(store.getProgress(nextEp.key).lang, 'latino');
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.7: CAM->HD por idioma (La Odisea), bloqueados voe/dood no borran CAM, y HDCAM/HDTS/TS/CAMRIP', () => {
  // Caso La Odisea: Latino solo en CAM y Subtitulado ya en HD -> tarjeta general y Latino siguen en CAM; English ya es HD.
  const odisea = {
    key: 'poseidon:test_odisea_177',
    type: 'movie',
    src: 'poseidon',
    name: 'La Odisea',
    quality: 'HD',
    languages: ['latino', 'english'],
    servers: {
      latino: [{ type: 'vidhide', code: 'od_lat_cam', quality: 'CAM' }],
      english: [{ type: 'vidhide', code: 'od_eng_hd', quality: 'HD' }]
    }
  };
  assert.equal(deriveQualityFromServers(odisea.servers), 'CAM');
  assert.equal(deriveQualityForLang(odisea.servers, 'latino'), 'CAM');
  assert.equal(deriveQualityForLang(odisea.servers, 'english'), 'HD');
  assert.equal(hasPendingCamUpgrade(odisea), true);
  const stLat = inspectMediaStatus(odisea, 'latino');
  assert.match(stLat.headline, /CAM|cámara/i);
  const stEng = inspectMediaStatus(odisea, 'english');
  assert.doesNotMatch(stEng.headline, /CAM|cámara/i);

  // Clasificación estricta de etiquetas CAM vs HD
  ['CAM', 'HDCAM', 'HDTS', 'TS', 'TELESYNC', 'CAMRIP'].forEach(tag => {
    assert.equal(isCamQualityTag(tag), true, tag + ' debe ser CAM');
    assert.equal(isHdQualityTag(tag), false, tag + ' nunca debe clasificarse como HD');
  });
  ['HD', 'FHD', '1080p', '720p', 'WEBDL'].forEach(tag => {
    assert.equal(isCamQualityTag(tag), false);
    assert.equal(isHdQualityTag(tag), true);
  });

  // Servidores bloqueados (voe/dood) en HD NO pueden borrar CAM resoluble (vidhide)
  const blockedOnlyHd = {
    key: 'poseidon:test_voe_cam_177',
    type: 'movie',
    src: 'poseidon',
    quality: 'HDTS',
    servers: {
      latino: [
        { type: 'voe', url: 'https://voe.sx/e/abc', cyberlocker: 'voesx', quality: 'HD' },
        { type: 'dood', url: 'https://dood.re/e/d123', cyberlocker: 'doodstream', quality: 'HD' },
        { type: 'vidhide', code: 'vh_lat_hdts', quality: 'HDTS' }
      ]
    }
  };
  syncPoseidonCatalogItem(blockedOnlyHd);
  assert.equal(blockedOnlyHd.quality, 'CAM');
  assert.equal(blockedOnlyHd.servers.latino.some(s => s.code === 'vh_lat_hdts'), true, 'No debe borrar el CAM resoluble si HD solo está en voe/dood');

  // Cuando sí llega HD resoluble en el mismo idioma, se purgan HDCAM/HDTS/TS/CAMRIP y sube a HD
  const upgraded = {
    key: 'poseidon:test_cam_upgrade_177',
    type: 'movie',
    src: 'poseidon',
    quality: 'CAM',
    servers: {
      latino: [
        { type: 'vidhide', code: 'vh_hdcam', quality: 'HDCAM' },
        { type: 'streamwish', code: 'sw_camrip', quality: 'CAMRIP' },
        { type: 'vidhide', code: 'vh_real_hd', quality: 'HD' }
      ]
    }
  };
  const syncRes = syncPoseidonCatalogItem(upgraded);
  assert.equal(syncRes.upgradedToHd, true);
  assert.equal(upgraded.quality, 'HD');
  assert.equal(upgraded.servers.latino.length, 1);
  assert.equal(upgraded.servers.latino[0].code, 'vh_real_hd');
});

test('v1.17.7: audio estricto sin degradar idioma, limpia _sourceProvider y sin colisión descriptorKey en repelisOnly', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const arr = 'https://sb3.ibra.lat/'.split('').map(c => '"' + Buffer.from('x' + (c.charCodeAt(0) + 6123456) + 'y').toString('base64') + '"').join(',');
  const nuHtml = '<script>var L=[' + arr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-6123456); }); var sesz="SESZ_177_STRICT_12345678901234567890123456789";</script>';
  const swCast = 'https://cdn.example/cast-only.m3u8';
  const vhLat = 'https://cdn.example/lat-vh.m3u8';
  const pack = url => "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + url + "'.split('|')))";

  let repCalls = [];
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/sw_cast_only')) return { ok: true, status: 200, text: async () => pack(swCast) };
    if (u.includes('vidhidepre.com/v/vh_lat_ok')) return { ok: true, status: 200, text: async () => pack(vhLat) };
    if (u === swCast || u === vhLat) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    if (u === 'https://repelisplus.my/ver/solo-cast/' || u === 'https://repelisplus.my/ver/multi-repelis/') {
      repCalls.push(u);
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":1,"pos":{"0":{"id":"Español","pos":{"0":{"key":"k_rp_cast","name":"nuuuppp"}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_rp_cast')) return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_rp_cast"></iframe>' };
    if (u.startsWith('https://nupload.my/watch/tok_rp_cast')) return { ok: true, status: 200, text: async () => nuHtml };
    if (u.startsWith('https://sb3.ibra.lat/?s=')) return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://sb3.ibra.lat/files/0/a/video0.ts' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // 1) strictLangOnly nunca degrada latino -> castellano
    const soloCastItem = {
      key: 'poseidon:strict_177',
      name: 'Solo Cast',
      slug: 'movies/999001/solo-cast',
      servers: { castellano: [{ type: 'streamwish', code: 'sw_cast_only', quality: 'HD' }] }
    };
    await assert.rejects(() => resolvePoseidonUrls(soloCastItem, 'latino', { strictLangOnly: true, skipRepelis: true }));

    // 2) resolveSingleDescriptor con repelisplus + lang='latino' activa strictLangOnly y rechaza si solo hay Español (castellano)
    await assert.rejects(() => resolveSingleDescriptor({
      type: 'repelisplus',
      repelisSlug: 'solo-cast',
      lang: 'latino',
      name: 'Solo Cast'
    }, 4000));

    // 3) Si el mismo item había caído antes a repelisplus, al resolver Poseidon limpia _sourceProvider
    const reusedItem = {
      key: 'poseidon:reuse_177',
      name: 'Reused',
      _sourceProvider: 'repelisplus',
      servers: { latino: [{ type: 'vidhide', code: 'vh_lat_ok', quality: 'HD' }] }
    };
    const reusedUrls = await resolvePoseidonUrls(reusedItem, 'latino', { strictLangOnly: true });
    assert.equal(reusedUrls[0], vhLat);
    assert.equal(reusedItem._sourceProvider, '');

    // 4) repelisOnly con latino y castellano: al fallar latino en strict (sin latino en jaljz), descriptorKey NO colisiona con castellano
    repCalls = [];
    const repMulti = {
      key: 'repelis:multi-repelis',
      repelisOnly: true,
      repelisSlug: 'multi-repelis',
      servers: {
        latino: [{ type: 'repelisplus', repelisSlug: 'multi-repelis', lang: 'latino' }],
        castellano: [{ type: 'repelisplus', repelisSlug: 'multi-repelis', lang: 'castellano' }]
      }
    };
    const multiUrls = await resolvePoseidonUrls(repMulti, 'latino');
    assert.ok(multiUrls[0].startsWith('https://sb3.ibra.lat/?s=SESZ_177_STRICT'));
    assert.equal(repMulti._actualLang, 'castellano');
    assert.equal(repMulti._sourceProvider, 'repelisplus');
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.7: descarta hls2 único en 502 o proxy /stream/ 404 y reintenta espejo 2 sano en StreamWish', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const pack = (k1, v1, k2, v2) => {
    const o = k2 ? '{"0":"1","2":"3"}' : '{"0":"1"}';
    const d = k2 ? [k1, v1, k2, v2] : [k1, v1];
    return "eval(function(p,a,c,k,e,d){return p;}('" + o + "'," + d.length + "," + d.length + ",'" + d.join('|') + "'.split('|')))";
  };
  const deadSingle502 = 'https://dead-single.example/hls2/502/master.m3u8';
  const deadHls2 = 'https://dead-mirror1.example/hls2/m1/master.m3u8';
  const mirror2Ok = 'https://alive-mirror2.example/hls2/m2/master.m3u8';

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh_single_502')) return { ok: true, status: 200, text: async () => pack('hls2', deadSingle502) };
    if (u === deadSingle502 || u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.includes('/v/vh_single_proxy404')) return { ok: true, status: 200, text: async () => pack('hls2', '/stream/tok_bad_177/master.m3u8') };
    if (u.endsWith('/stream/tok_bad_177/master.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://p16.example/seg0.image' };
    if (u.includes('p16.example/seg0.image')) return { ok: false, status: 404, text: async () => 'Not found' };
    if (u === 'https://cdnwish.com/e/sw_mirror2_recovers') return { ok: true, status: 200, text: async () => pack('hls2', deadHls2, 'hls4', '/stream/badseg177/master.m3u8') };
    if (u === 'https://cdnwish.com/stream/badseg177/master.m3u8') return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://cdn.badseg.example/seg0.image' };
    if (u.includes('cdn.badseg.example/seg0.image')) return { ok: false, status: 404, text: async () => 'Not found' };
    if (u === 'https://embedwish.com/e/sw_mirror2_recovers') return { ok: true, status: 200, text: async () => pack('hls2', mirror2Ok) };
    if (u === mirror2Ok) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    await assert.rejects(() => resolveVidHide('vh_single_502'), err => !!(err && err._deadStream));
    await assert.rejects(() => resolveVidHide('vh_single_proxy404'), err => !!(err && err._deadStream));
    const swUrl = await resolveStreamWish('sw_mirror2_recovers');
    assert.equal(swUrl, mirror2Ok);
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.17.8: búsqueda con ñ en matchesSearchQuery y buildPoseidonRows sin fila ps:search vacía (0)', () => {
  assert.equal(matchesSearchQuery('Verity: La sombra de un engaño', 'engano'), true);
  assert.equal(matchesSearchQuery('Verity: La sombra de un engaño', 'engaño'), true);
  assert.equal(matchesSearchQuery('El niño', 'nino'), true);
  assert.equal(matchesSearchQuery('La Odisea', 'año'), false);
  assert.equal(matchesSearchQuery('Spider-Man: Un nuevo universo', 'niño'), false);

  const sample = [
    { key: 'poseidon:movie:1', type: 'movie', name: 'Verity: La sombra de un engaño', year: 2026, servers: { latino: [{ type: 'vidhide', code: 'v1' }] } }
  ];
  const emptySearch = buildPoseidonRows(sample, 'all', 'zzznomatch999');
  assert.equal(emptySearch.some(r => r.id === 'ps:search'), false, 'No debe empujar fila ps:search vacía (0)');
  const hitSearch = buildPoseidonRows(sample, 'all', 'engano');
  assert.equal(hitSearch[0].id, 'ps:search');
  assert.equal(hitSearch[0].items.length, 1);
});

test('v1.17.9: descarta proxy /stream/ "queso suizo" (seg 0..2 ok pero 3,6 404) y refreshPoseidonUrls no recicla mismo proveedor roto', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const pack = (k1, v1, k2, v2) => {
    const o = k2 ? '{"0":"1","2":"3"}' : '{"0":"1"}';
    const d = k2 ? [k1, v1, k2, v2] : [k1, v1];
    return "eval(function(p,a,c,k,e,d){return p;}('" + o + "'," + d.length + "," + d.length + ",'" + d.join('|') + "'.split('|')))";
  };
  const segLines = Array.from({ length: 16 }, (_, i) => 'https://cdn.swiss.example/seg' + i + '.image').join('\n');
  const goodSegLines = Array.from({ length: 16 }, (_, i) => 'https://cdn.goodproxy.example/seg' + i + '.image').join('\n');
  const swOkUrl = 'https://sw-alive.example/hls2/ok/master.m3u8';
  const rpArr = 'https://sj4.ibra.lat/'.split('').map(c => '"' + Buffer.from('x' + (c.charCodeAt(0) + 6123456) + 'y').toString('base64') + '"').join(',');
  const nuHtml = '<script>var L=[' + rpArr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-6123456); }); var sesz="SESZ_179_REPELIS_1234567890123456789012345678";</script>';

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh_swiss')) return { ok: true, status: 200, text: async () => pack('hls2', 'https://dead.example/hls2/x.m3u8', 'hls4', '/stream/swiss179/master.m3u8') };
    if (u === 'https://dead.example/hls2/x.m3u8') return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.endsWith('/stream/swiss179/master.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex-v1-a1.m3u8' };
    if (u.endsWith('/stream/swiss179/index-v1-a1.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\n' + segLines };
    if (u.includes('cdn.swiss.example/seg3.image') || u.includes('cdn.swiss.example/seg6.image')) return { ok: false, status: 404, text: async () => 'Not found' };
    if (u.includes('cdn.swiss.example/seg')) return { ok: true, status: 206, text: async () => '' };

    if (u.includes('/v/vh_good_proxy')) return { ok: true, status: 200, text: async () => pack('hls2', 'https://dead.example/hls2/x.m3u8', 'hls4', '/stream/good179/master.m3u8') };
    if (u.endsWith('/stream/good179/master.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex-v1-a1.m3u8' };
    if (u.endsWith('/stream/good179/index-v1-a1.m3u8')) return { ok: true, status: 200, text: async () => '#EXTM3U\n' + goodSegLines };
    if (u.includes('cdn.goodproxy.example/seg4.image')) return { ok: true, status: 206, text: async () => '' };
    if (u.includes('cdn.goodproxy.example/seg9.image')) return { ok: false, status: 404, text: async () => 'Not found' };
    if (u.includes('cdn.goodproxy.example/seg')) return { ok: true, status: 206, text: async () => '' };

    if (u.includes('cdnwish.com/e/sw_swiss_fb')) return { ok: true, status: 200, text: async () => pack('hls2', swOkUrl) };
    if (u === swOkUrl) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };

    if (u === 'https://www.poseidonhd2.co/serie/456/los-simpson/temporada/35/episodio/2') {
      return { ok: true, status: 200, text: async () => '{"url":"https://callistanise.com/v/vh_good_proxy","cyberlocker":"vidhide","quality":"HD"}' };
    }
    if (u.includes('https://www.poseidonhd2.co/player.php')) return { ok: true, status: 200, text: async () => '' };
    if (u === 'https://repelisplus.my/ver/los-simpson/') {
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":2,"pos":{"35":{"2":{"0":{"id":"Subtitulado","pos":{"0":{"key":"k_simp_rp","name":"nuuuppp"}}}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_simp_rp')) return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_simp_rp"></iframe>' };
    if (u.startsWith('https://nupload.my/watch/tok_simp_rp')) return { ok: true, status: 200, text: async () => nuHtml };
    if (u.startsWith('https://sj4.ibra.lat/?s=')) return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://sj4.ibra.lat/files/0/a/video0.ts' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // 1) Proxy "queso suizo" (0,1 ok pero 3 y 6 404) es descartado hacia StreamWish sano
    const swissItem = {
      key: 'poseidon:ep:swiss179',
      type: 'episode',
      seriesName: 'Los Simpson',
      season: 35,
      number: 2,
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_swiss', quality: 'HD' },
          { type: 'streamwish', code: 'sw_swiss_fb', quality: 'HD' }
        ]
      }
    };
    const swissRes = await resolvePoseidonUrls(swissItem, 'latino');
    assert.equal(swissRes[0], swOkUrl);
    assert.ok(recentTrace().some(t => /incompleto/i.test(t.m)));

    // 2) Proxy sano con 0, 1 y mayoría de puntos muestreados en 206 (ej. solo 1 hueco en seg 9) sigue pasando
    const goodRes = await resolveVidHide('vh_good_proxy');
    assert.equal(goodRes, 'https://vidhidepre.com/stream/good179/master.m3u8');

    // 3) refreshPoseidonUrls: si falló vidhidepre.com/stream/... y Poseidon en vivo devuelve callistanise.com/stream/... (mismo proveedor proxy), salta directo a RepelisPlus
    const ep = {
      key: 'poseidon:ep:456:35:2',
      type: 'episode',
      src: 'poseidon',
      seriesName: 'Los Simpson',
      season: 35,
      number: 2,
      slug: 'serie/456/los-simpson/temporada/35/episodio/2',
      _preferredLang: 'latino',
      _urls: ['https://vidhidepre.com/stream/prev_broken/master.m3u8'],
      servers: { latino: [{ type: 'vidhide', code: 'vh_good_proxy', quality: 'HD' }] }
    };
    reportStreamStall(ep._urls[0]);
    const refreshed = await refreshPoseidonUrls(ep, 'latino');
    assert.ok(refreshed[0].startsWith('https://sj4.ibra.lat/?s=SESZ_179_REPELIS'));
    assert.equal(ep._sourceProvider, 'repelisplus');
    assert.equal(ep._actualLang, 'english');
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.18.0: reintento automático de fetchLiveServers/player.php/watchfun al 1er clic y detección de iframe voe.sx en nupload', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  let epPageTries = 0;
  let playerPhpTries = 0;
  let voeNuTries = 0;
  let wfRetryTries = 0;

  const pack = (k1, v1) => "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'" + k1 + "|" + v1 + "'.split('|')))";
  const rpArr = 'https://sj5.ibra.lat/'.split('').map(c => '"' + Buffer.from('x' + (c.charCodeAt(0) + 5123456) + 'y').toString('base64') + '"').join(',');
  const nuGoodHtml = '<script>var L=[' + rpArr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-5123456); }); var sesz="SESZ_180_RETRY_123456789012345678901234567890";</script>';

  globalThis.fetch = async url => {
    const u = String(url);
    // 1) Episodio donde el 1er GET a Poseidon da TimeoutError y el 1er player.php falla; ambos se recuperan en el reintento
    if (u === 'https://www.poseidonhd2.co/serie/999/test-retry/temporada/1/episodio/1') {
      epPageTries++;
      if (epPageTries === 1) {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      const nextData = {
        props: {
          pageProps: {
            thisEpisode: {
              videos: {
                latino: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=retry180' }]
              }
            }
          }
        }
      };
      return { ok: true, status: 200, text: async () => '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(nextData) + '</script>' };
    }
    if (u === 'https://player.poseidonhd2.co/player.php?h=retry180') {
      playerPhpTries++;
      if (playerPhpTries === 1) return { ok: true, status: 200, text: async () => '<html>sin url</html>' };
      return { ok: true, status: 200, text: async () => "<script>var url = 'https://vidhidepre.com/v/vh_retry180';</script>" };
    }
    if (u.includes('/v/vh_retry180')) {
      return { ok: true, status: 200, text: async () => pack('hls2', 'https://cdn-retry180.example/hls2/master.m3u8') };
    }
    if (u === 'https://cdn-retry180.example/hls2/master.m3u8') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }

    // 2) nupload.my que devuelve iframe voe.sx -> rechaza directo con mensaje explícito y sin reintento inútil
    if (u === 'https://repelisplus.my/ver/nupload-voe/') {
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":1,"pos":{"0":{"id":"Latino","pos":{"0":{"key":"k_voe","name":"nuuuppp"}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_voe')) {
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_voe"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/tok_voe')) {
      voeNuTries++;
      return { ok: true, status: 200, text: async () => '<html><body><iframe src="https://voe.sx/e/abc123"></iframe></body></html>' };
    }

    // 3) watchfun.top con TimeoutError transitorio -> SÍ reintenta 1 vez y resuelve al primer clic
    if (u === 'https://repelisplus.my/ver/wf-timeout-ok/') {
      return { ok: true, status: 200, text: async () => '<script>var jaljz={"type":1,"pos":{"0":{"id":"Latino","pos":{"0":{"key":"k_wf_ok","name":"nuuuppp"}}}}};</script>' };
    }
    if (u.startsWith('https://watchhh.top/bu/?key=k_wf_ok')) {
      wfRetryTries++;
      if (wfRetryTries === 1) {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_wf_ok"></iframe>' };
    }
    if (u.startsWith('https://nupload.my/watch/tok_wf_ok')) {
      return { ok: true, status: 200, text: async () => nuGoodHtml };
    }
    if (u.startsWith('https://sj5.ibra.lat/?s=SESZ_180_RETRY')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://sj5.ibra.lat/files/0/a/video0.ts' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const ep = {
      type: 'episode',
      seriesName: 'Test Retry',
      season: 1,
      number: 1,
      slug: 'serie/999/test-retry/temporada/1/episodio/1',
      src: 'poseidon'
    };
    const urls = await resolvePoseidonUrls(ep, 'latino');
    assert.equal(urls[0], 'https://cdn-retry180.example/hls2/master.m3u8');
    assert.equal(epPageTries, 2, 'Debe reintentar el GET inicial de Poseidon tras TimeoutError');
    assert.equal(playerPhpTries, 2, 'Debe reintentar player.php cuando devuelve HTML vacío');

    await assert.rejects(
      resolveRepelisPlus({ type: 'movie', name: 'Nupload Voe', repelisSlug: 'nupload-voe' }, { lang: 'latino', forceRepelis: true }),
      /voe\.sx/i
    );
    assert.equal(voeNuTries, 2, 'Iframe voe.sx en nupload reintenta 1 vez por si es un blip transitorio');

    const rpOk = await resolveRepelisPlus({ type: 'movie', name: 'WF Timeout OK', repelisSlug: 'wf-timeout-ok' }, { lang: 'latino', forceRepelis: true });
    assert.ok(rpOk.startsWith('https://sj5.ibra.lat/?s=SESZ_180_RETRY'));
    assert.equal(wfRetryTries, 2, 'watchfun.top con TimeoutError transitorio debe reintentar 1 vez');
  } finally {
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.18.0: visto bueno en loadRepelisLiveFeed (sin borrar secuelas), CAM->HD pre-chequeo al reproducir, persistencia local y prioridad CAM en upgrade', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const oldLs = globalThis.localStorage;
  const lsMem = {};
  globalThis.localStorage = {
    getItem: k => (k in lsMem ? lsMem[k] : null),
    setItem: (k, v) => { lsMem[k] = String(v); },
    removeItem: k => { delete lsMem[k]; },
    key: i => Object.keys(lsMem)[i],
    get length() { return Object.keys(lsMem).length; }
  };

  const pack = (k1, v1) => "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'" + k1 + "|" + v1 + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u === 'https://repelisplus.my/') {
      return {
        ok: true,
        status: 200,
        text: async () => [
          '<a href="https://repelisplus.my/ver/spider-man-un-nuevo-dia/"><img src="https://cnddim.xyz/sp.jpg"><h4>Spider-Man: Un nuevo día</h4></a>',
          '<a href="https://repelisplus.my/ver/el-vestido-roto/"><img src="https://cnddim.xyz/ev.jpg"><h4>El vestido roto</h4></a>'
        ].join('')
      };
    }
    if (u === 'https://repelisplus.my/peliculas/') {
      return { ok: true, status: 200, text: async () => '' };
    }
    if (u === 'https://repelisplus.my/series/') {
      return { ok: true, status: 200, text: async () => '' };
    }
    if (u === 'https://repelisplus.my/ver/spider-man-un-nuevo-dia/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<meta property="og:description" content="Peter vuelve."><script>var jaljz={"type":1,"pos":{"0":{"id":"Latino","pos":{"0":{"key":"k_sp","name":"nuuuppp"}}}}};</script>'
      };
    }
    if (u === 'https://repelisplus.my/ver/el-vestido-roto/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz={"type":1,"pos":{"0":{"id":"Latino","pos":{"0":{"key":"k_aw","name":"aw"}}}}};</script>'
      };
    }
    if (u === 'https://www.poseidonhd2.co/pelicula/940009/ray-gunn') {
      const nextData = {
        props: {
          pageProps: {
            thisMovie: {
              videos: {
                latino: [{ cyberlocker: 'streamwish', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=rg_hd_180' }]
              }
            }
          }
        }
      };
      return { ok: true, status: 200, text: async () => '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(nextData) + '</script>' };
    }
    if (u === 'https://player.poseidonhd2.co/player.php?h=rg_hd_180') {
      return { ok: true, status: 200, text: async () => "<script>var url = 'https://streamwish.to/e/sw_rg_hd180';</script>" };
    }
    if (u.includes('/e/sw_rg_hd180')) {
      return { ok: true, status: 200, text: async () => pack('hls2', 'https://cdn-rg-hd180.example/hls2/master.m3u8') };
    }
    if (u === 'https://cdn-rg-hd180.example/hls2/master.m3u8') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // 1) Visto bueno en loadRepelisLiveFeed: no descarta secuelas por ":" y rechaza tarjetas sin nupload
    const feed = await loadRepelisLiveFeed([{ name: 'Spider-Man: Homecoming' }], 5000, { forceRepelis: true });
    assert.equal(feed.latestMovies.length, 1);
    assert.equal(feed.latestMovies[0].repelisSlug, 'spider-man-un-nuevo-dia');
    assert.equal(feed.latestMovies[0].repelisApproved, true);
    assert.deepEqual(feed.latestMovies[0].languages, ['latino']);

    // 2) Pre-chequeo CAM -> HD al reproducir en resolvePoseidonUrls
    const rayGunn = {
      key: 'poseidon:940009',
      type: 'movie',
      name: 'Ray Gunn',
      src: 'poseidon',
      slug: 'movies/940009/ray-gunn',
      quality: 'CAM',
      languages: ['latino'],
      servers: {
        latino: [{ type: 'streamwish', code: 'old_cam_code', quality: 'CAM' }]
      }
    };
    const urls = await resolvePoseidonUrls(rayGunn, 'latino');
    assert.equal(urls[0], 'https://cdn-rg-hd180.example/hls2/master.m3u8');
    assert.equal(rayGunn.quality, 'HD');
    assert.equal(rayGunn.servers.latino.some(s => s.quality === 'CAM'), false, 'Debe purgar CAM tras encontrar HD vivo');

    // 3) Persistencia local de mejora CAM -> HD en syncPoseidonCatalogItem + formatPoseidonMovie
    syncPoseidonCatalogItem(rayGunn);
    const staleCatalogCopy = {
      key: 'poseidon:940009',
      type: 'movie',
      name: 'Ray Gunn',
      quality: 'CAM',
      languages: ['english'],
      servers: { english: [{ type: 'streamwish', code: 'old_cam_eng', quality: 'CAM' }] }
    };
    const hydrated = formatPoseidonMovie(staleCatalogCopy);
    assert.equal(hydrated.quality, 'HD');
    assert.deepEqual(hydrated.languages, ['latino']);

    // 4) Prioridad CAM en sortRefreshCandidates (delante de películas no-CAM sin latino/vidhide)
    const featuredSet = new Set(['poseidon:feat']);
    const ordered = sortRefreshCandidates([
      { key: 'poseidon:old', slug: 'movies/1/old', quality: 'HD', languages: ['english'], servers: { english: [{ type: 'streamwish', code: 'a', quality: 'HD' }] } },
      { key: 'poseidon:noslug', slug: '', quality: 'HD', languages: ['latino'], servers: { latino: [{ type: 'vidhide', code: 'b', quality: 'HD' }] } },
      { key: 'poseidon:nosrv', slug: 'movies/2/nosrv', quality: 'HD', languages: [], servers: {} },
      { key: 'poseidon:cam', slug: 'movies/3/cam', quality: 'CAM', languages: ['latino'], servers: { latino: [{ type: 'streamwish', code: 'c', quality: 'CAM' }] } },
      { key: 'poseidon:feat', slug: 'movies/4/feat', quality: 'HD', languages: ['latino'], servers: { latino: [{ type: 'vidhide', code: 'd', quality: 'HD' }] } }
    ], featuredSet);
    assert.deepEqual(ordered.map(x => x.key), ['poseidon:feat', 'poseidon:cam', 'poseidon:nosrv', 'poseidon:noslug', 'poseidon:old']);
  } finally {
    globalThis.localStorage = oldLs;
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.18.1: puente dinámico RepelisPlus (var ahtyg), EarnSharing StreamWish AES ES5, preservación en Etapa 2 y portada reproducible', async () => {
  resetResolverHealth();
  clearTrace();
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  const registeredGateways = [];
  const registeredEsHosts = [];
  globalThis.window = {
    TeleLibreNative: {
      hasHeaderProxy: () => true,
      registerRepelisGateway: h => registeredGateways.push(h),
      registerEarnSharingHost: h => registeredEsHosts.push(h),
      registerRepelisHost: () => {}
    }
  };

  // 1) extractRepelisGatewayUrl con comillas simples y fallback seguro
  assert.equal(
    extractRepelisGatewayUrl("<script>var ahtyg = {ur:'https://repelisplus.my/',urp:'https://watchcustom.top/bu/?key=',urg:'https://watchcustom.top/bu/?key='};</script>"),
    'https://watchcustom.top/bu/?key='
  );
  assert.equal(extractRepelisGatewayUrl("<script>var ahtyg = {urg:'http://127.0.0.1/bu/?key='};</script>"), '');
  assert.equal(extractRepelisGatewayUrl('<html>sin variable</html>'), '');

  // 2) Round-trip AES-128-CBC ES5 de EarnSharing
  const esHost = 'earnsharing-embed.com';
  const esSample = JSON.stringify({ stream: { hls: 'https://s3.es-ok.example/play/master.txt', hls_alt: 'https://s3.es-alt.example/play/master.txt' } });
  const esCipher = encryptEarnSharing(esSample, esHost);
  assert.equal(decryptEarnSharing(esCipher, esHost), esSample);

  const rpArr = 'https://sj5.ibra.lat/'.split('').map(c => '"' + Buffer.from('x' + (c.charCodeAt(0) + 5123456) + 'y').toString('base64') + '"').join(',');
  const nuGoodHtml = '<script>var L=[' + rpArr + ']; var a=""; L.forEach(function Oym(v){ a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,""))-5123456); }); var sesz="SESZ_181_GW_123456789012345678901234567890";</script>';
  let sawCustomGwReferer = false;

  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    const hdrs = (opts && opts.headers) || {};

    // Puente dinámico custom
    if (u === 'https://repelisplus.my/ver/gw-custom/') {
      return {
        ok: true,
        status: 200,
        text: async () => "<script>var ahtyg = {urg:'https://watchcustom.top/bu/?key='}; var jaljz={\"type\":1,\"pos\":{\"0\":{\"id\":\"Latino\",\"pos\":{\"0\":{\"key\":\"k_gw_181\",\"name\":\"nuuuppp\"}}}}};</script>"
      };
    }
    if (u === 'https://watchcustom.top/bu/?key=k_gw_181') {
      assert.equal(hdrs.Referer, 'https://repelisplus.my/');
      return { ok: true, status: 200, text: async () => '<iframe src="https://nupload.my/watch/tok_gw_181"></iframe>' };
    }
    if (u === 'https://nupload.my/watch/tok_gw_181') {
      if (hdrs.Referer === 'https://watchcustom.top/') sawCustomGwReferer = true;
      return { ok: true, status: 200, text: async () => nuGoodHtml };
    }
    if (u.startsWith('https://sj5.ibra.lat/?s=SESZ_181_GW')) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\nhttps://sj5.ibra.lat/files/0/a/video0.ts' };
    }

    // StreamWish -> EarnSharing HTTP 204 + cabecera x-tracking
    if (u === 'https://cdnwish.com/e/sw_es_181') {
      return {
        ok: true,
        status: 200,
        url: 'https://earnsharing-embed.com/3jin',
        text: async () => '<!doctype html><html><head><link rel="manifest" href="/site.webmanifest"><script type="module" src="/assets/index-Abc.js"></script></head><body></body></html>'
      };
    }
    if (u.startsWith('https://earnsharing-embed.com/api/stream/tracking?c=')) {
      const hex = u.split('c=')[1];
      assert.equal(decryptEarnSharing(hex, esHost), '3jin');
      return {
        ok: true,
        status: 204,
        url: u,
        headers: { get: name => (String(name).toLowerCase() === 'x-tracking' ? esCipher : null) },
        text: async () => ''
      };
    }
    if (u === 'https://s3.es-ok.example/play/master.txt' || u === 'https://s3.es-alt.example/play/master.txt') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex-s720p-v1.txt' };
    }

    // Etapa 2: caso Cliff Booth — refresco en vivo solo trae voe/dood, debe conservar vidara vivo en english
    if (u === 'https://www.poseidonhd2.co/pelicula/999181/cliff-booth-test') {
      const nextData = {
        props: {
          pageProps: {
            thisMovie: {
              videos: {
                latino: [{ cyberlocker: 'voesx', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=cb_voe' }],
                english: [{ cyberlocker: 'doodstream', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=cb_dood' }]
              }
            }
          }
        }
      };
      return { ok: true, status: 200, text: async () => '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(nextData) + '</script>' };
    }
    if (u.endsWith('h=cb_voe')) return { ok: true, status: 200, text: async () => "var url = 'https://voe.sx/e/cb1';" };
    if (u.endsWith('h=cb_dood')) return { ok: true, status: 200, text: async () => "var url = 'https://doodstream.com/e/cb2';" };
    if (u === 'https://vidara.to/api/stream') {
      return { ok: true, status: 200, json: async () => ({ streaming_url: 'https://s7.vidara.example/hls/cb/master.m3u8' }) };
    }
    if (u === 'https://s7.vidara.example/hls/cb/master.m3u8') {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }

    // Rescate en loadRepelisLiveFeed para película Poseidon voe/dood-only
    if (u === 'https://repelisplus.my/' || u === 'https://repelisplus.my/series/') {
      return { ok: true, status: 200, text: async () => '<html></html>' };
    }
    if (u === 'https://repelisplus.my/peliculas/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<a href="https://repelisplus.my/ver/un-mal-partido/"><img src="https://repelisplus.my/p.jpg"><h4>Un mal partido</h4></a>'
      };
    }
    if (u === 'https://repelisplus.my/ver/un-mal-partido/') {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>var jaljz={"type":1,"pos":{"0":{"id":"Latino","pos":{"0":{"key":"k_ump","name":"nupload"}}}}};</script>'
      };
    }
    if (u === 'https://repelisplus.my/ver/cliff-booth-test/') {
      return { ok: true, status: 404, text: async () => '' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // Puente dinámico
    const gwUrl = await resolveRepelisPlus({ type: 'movie', name: 'GW Custom', repelisSlug: 'gw-custom' }, { lang: 'latino', forceRepelis: true });
    assert.ok(gwUrl.startsWith('https://sj5.ibra.lat/?s=SESZ_181_GW'));
    assert.equal(sawCustomGwReferer, true, 'Debe enviar Referer del dominio puente dinámico a nupload.my');
    assert.ok(registeredGateways.indexOf('watchcustom.top') >= 0, 'Debe registrar el dominio puente en Android');

    // StreamWish -> EarnSharing HTTP 204
    const esUrl = await resolveStreamWish('sw_es_181');
    assert.equal(esUrl, 'https://s3.es-ok.example/play/master.txt');
    assert.ok(registeredEsHosts.indexOf('earnsharing-embed.com') >= 0);
    const esAttempts = attemptsFor([esUrl], { isTV: true });
    assert.equal(esAttempts[0].engine, 'hls', 'master.txt de EarnSharing debe forzar motor hls en TV');

    // Etapa 2 preserva vidara en inglés cuando refresco solo devuelve voe/dood
    const cliff = {
      key: 'poseidon:999181',
      type: 'movie',
      name: 'Cliff Booth Test',
      slug: 'movies/999181/cliff-booth-test',
      src: 'poseidon',
      servers: {
        latino: [{ type: 'voe', url: 'https://voe.sx/e/old', cyberlocker: 'voesx', quality: 'HD' }],
        english: [{ type: 'vidara', code: 'cb_vid_ok', cyberlocker: 'vidara', quality: 'CAM' }]
      }
    };
    const cliffUrls = await resolvePoseidonUrls(cliff, 'latino', { forceRepelis: true });
    assert.equal(cliffUrls[0], 'https://s7.vidara.example/hls/cb/master.m3u8');
    assert.equal(cliff._actualLang, 'english');
    assert.equal(cliff.servers.english.some(s => s.code === 'cb_vid_ok'), true, 'No debe borrar vidara resoluble en Etapa 2');

    // Rescate en loadRepelisLiveFeed + ordenación en buildPoseidonRows + inspectMediaStatus
    const blockedRescued = {
      key: 'poseidon:1785139',
      type: 'movie',
      name: 'Un mal partido',
      src: 'poseidon',
      servers: { latino: [{ type: 'voe', url: 'https://voe.sx/e/x', cyberlocker: 'voesx', quality: 'HD' }] }
    };
    const blockedPlain = {
      key: 'poseidon:1585239',
      type: 'movie',
      name: 'Club Kid',
      src: 'poseidon',
      servers: { english: [{ type: 'voe', url: 'https://voe.sx/e/y', cyberlocker: 'voesx', quality: 'HD' }] }
    };
    const okMovie = {
      key: 'poseidon:1767284',
      type: 'movie',
      name: 'Scorpion',
      src: 'poseidon',
      servers: { latino: [{ type: 'streamwish', code: 'sw1', cyberlocker: 'streamwish', quality: 'HD' }] }
    };
    const feed = await loadRepelisLiveFeed([blockedRescued, blockedPlain, okMovie], 5000, { forceRepelis: true });
    assert.equal(feed.latestMovies.length, 0, 'No debe duplicar el título rescatado en latestMovies');
    assert.equal(blockedRescued.repelisApproved, true);
    assert.equal(blockedRescued.repelisSlug, 'un-mal-partido');
    assert.equal(hasDirectPoseidonServer(blockedRescued), true);
    assert.equal(hasDirectPoseidonServer(blockedPlain), false);
    assert.equal(hasDirectCatalogServer(blockedPlain), false);
    assert.equal(hasDirectCatalogServer(okMovie), true);

    const statusRescued = inspectMediaStatus(blockedRescued);
    assert.equal(statusRescued.tone, 'ok');
    assert.match(statusRescued.headline, /RepelisPlus/i);

    const rows = buildPoseidonRows([blockedPlain, blockedRescued, okMovie], 'all', '', null, {
      latestMovies: [blockedPlain, blockedRescued, okMovie]
    });
    const latestRow = rows.find(r => r.id === 'ps:live_latest');
    assert.equal(latestRow.items[latestRow.items.length - 1].key, 'poseidon:1585239', 'Club Kid (solo voe) debe quedar al final');
  } finally {
    globalThis.window = oldWindow;
    clearTrace();
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: afinidad de proveedor ganador respeta calidad HD sobre CAM y expone estado de catálogo', async () => {
  const oldFetch = globalThis.fetch;
  const vidaraMaster = 'https://s10-s501740.s1q2105.com/hls/aff-va/master.m3u8';
  const vidhideMaster = 'https://cdn.acek-cdn.com/hls2/aff-vh/master.m3u8';
  const packedVh = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + vidhideMaster + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidara.to/api/stream')) {
      return { ok: true, status: 200, json: async () => ({ streaming_url: vidaraMaster }) };
    }
    if (u.includes('vidhidepre.com/v/affvh111') || u.includes('vidhidepre.com/v/affvhcam')) {
      return { ok: true, status: 200, text: async () => packedVh };
    }
    if (u === vidaraMaster || u === vidhideMaster) {
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nindex.m3u8' };
    }
    throw new Error('Unexpected URL: ' + u);
  };
  try {
    resetResolverHealth();
    const bothHd = {
      key: 'poseidon:ep:aff1',
      name: 'Serie Afinidad E2',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidara', code: 'affva111', quality: 'HD' },
          { type: 'vidhide', code: 'affvh111', quality: 'HD' }
        ]
      }
    };
    const urlsPref = await resolvePoseidonUrls(bothHd, 'latino', { hedgeMs: 0, preferredProvider: 'vidhide' });
    assert.equal(urlsPref[0], vidhideMaster);
    assert.equal(bothHd._winnerProvider, 'vidhide');

    const camPref = {
      key: 'poseidon:ep:aff2',
      name: 'Serie Afinidad CAM',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidara', code: 'affva222', quality: 'HD' },
          { type: 'vidhide', code: 'affvhcam', quality: 'CAM' }
        ]
      }
    };
    const urlsHd = await resolvePoseidonUrls(camPref, 'latino', { hedgeMs: 0, preferredProvider: 'vidhide' });
    assert.equal(urlsHd[0], vidaraMaster);
    assert.equal(camPref._winnerProvider, 'vidara');

    const cat = getPoseidonCatalogStatus();
    assert.equal(cat.total, cat.movies + cat.series);
    assert.ok(cat.total > 0);
    assert.equal(typeof cat.updatedAt, 'number');

    assert.equal(isHostCooled(vidaraMaster), false);
    reportStreamStall(vidaraMaster);
    assert.equal(isHostCooled(vidaraMaster), true);
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.18.4: StreamWish detecta todayfiles-play.com (HTML > 3500 bytes) y RepelisPlus reintenta blip de nupload y expone _repelisLanguages', async () => {
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  globalThis.window = { TeleLibreNative: { registerEarnSharingHost() {}, registerRepelisCdnHost() {}, registerRepelisGatewayHost() {} } };

  const tfHost = 'todayfiles-play.com';
  const tfSlug = 'eneooncir3e';
  const tfMaster = 'https://s2.oceanlightanalytics.site/test/master.txt';
  const tfHtml = '<!doctype html><html><head><style id="tfl-css">' + 'x'.repeat(4600) + '</style><link rel="manifest" href="/site.webmanifest"><script type="module" src="/assets/index-abc.js"></script></head><body></body></html>';
  const tfCipher = encryptEarnSharing(JSON.stringify({ stream: { hls: tfMaster } }), tfHost);

  const rpMaster = 'https://sj3.ibra.lat/?s=RETRYOK123456789012345678901234567890123456789012';
  const nuOkHtml = '<!DOCTYPE html><html><head></head><body><script>var arrA=["' + Buffer.from('x' + (104 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (116 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (116 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (112 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (115 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (58 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (47 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (47 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (115 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (106 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (51 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (46 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (105 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (98 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (114 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (97 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (46 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (108 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (97 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (116 + 10000000)).toString('base64') + '","' + Buffer.from('x' + (47 + 10000000)).toString('base64') + '"];arrA.forEach(function O(v){a+=String.fromCharCode(parseInt(atob(v).replace(/\\D/g,\'\')) - 10000000);});var sesz="RETRYOK123456789012345678901234567890123456789012";</script></body></html>';
  let nuCalls = 0;

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/tf911code')) {
      return { ok: true, status: 200, url: 'https://' + tfHost + '/' + tfSlug, text: async () => tfHtml };
    }
    if (u.includes(tfHost + '/api/stream/tracking?c=')) {
      return {
        ok: true,
        status: 204,
        url: u,
        headers: { get: k => (k.toLowerCase() === 'x-tracking' ? tfCipher : '') },
        text: async () => ''
      };
    }
    if (u === tfMaster || u === rpMaster) {
      return { ok: true, status: 200, url: u, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    }
    if (u.includes('repelisplus.my/ver/serie-blip-test/')) {
      const jaljz = {
        type: 2,
        pos: {
          '3': {
            '4': {
              '0': { id: 'Español', pos: { '0': { name: 'nuuuppp', key: 'KEY_CAST_BLIP' } } },
              '1': { id: 'Subtitulado', pos: { '0': { name: 'nuuuppp', key: 'KEY_SUB_OK' } } }
            }
          }
        }
      };
      return { ok: true, status: 200, url: u, text: async () => '<script>var ahtyg="https://watchhh.top/bu/?key=";var jaljz=' + JSON.stringify(jaljz) + ';</script>' };
    }
    if (u.includes('watchhh.top/bu/?key=KEY_CAST_BLIP')) {
      return { ok: true, status: 200, url: u, text: async () => '<iframe src="https://nupload.my/watch/tok-blip"></iframe>' };
    }
    if (u.includes('nupload.my/watch/tok-blip')) {
      nuCalls++;
      if (nuCalls === 1) {
        return { ok: true, status: 200, url: u, text: async () => '<iframe src="https://voe.sx/e/blip"></iframe>' };
      }
      return { ok: true, status: 200, url: u, text: async () => nuOkHtml };
    }
    throw new Error('Unexpected URL: ' + u);
  };

  try {
    resetResolverHealth();
    const resolvedSw = await resolveStreamWish('tf911code', 4000);
    assert.equal(resolvedSw, tfMaster);

    const epObj = { type: 'episode', name: 'Serie Blip · T3:E4', seriesName: 'Serie Blip', season: 3, number: 4, repelisSlug: 'serie-blip-test', repelisOnly: false };
    const rpUrl = await resolveRepelisPlus(epObj, { lang: 'latino', forceRepelis: true, timeoutMs: 4000 });
    assert.equal(rpUrl, rpMaster);
    assert.equal(nuCalls, 2, 'Debe reintentar ante blip transitorio de voe.sx en nupload');
    assert.equal(epObj._actualLang, 'castellano');
    assert.deepEqual(epObj._repelisLanguages, ['castellano', 'english']);
  } finally {
    globalThis.window = oldWindow;
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('v1.19.0: CuevanaS3 (vimeos) helpers, puente nativo, prioridad HD>CAM, caché y rescate de 9-1-1 T3:E4', async () => {
  // 1) extractVimeosForm: atributos desordenados, comillas simples, entidades HTML y rechazo sin pg_challenge
  const formHtml = `
    <form method="post" id='playback' action="/embed-abc123.html">
      <input value="embed" name="op" type="hidden">
      <input type='hidden' name='file_code' value='abc123'>
      <input name="pg_challenge" value="pg1.test&amp;ok">
      <input name="pg_credential" value="deadbeef">
    </form>`;
  const form = extractVimeosForm(formHtml);
  assert.ok(form);
  assert.equal(form.fields.op, 'embed');
  assert.equal(form.fields.file_code, 'abc123');
  assert.equal(form.fields.pg_challenge, 'pg1.test&ok');
  assert.ok(form.formBody.includes('pg_challenge=pg1.test%26ok'));
  assert.equal(extractVimeosForm('<form id="playback"><input name="file_code" value="abc"></form>'), null);

  // 2) parseVimeosPlaybackResponse: \/ escapados, fileCode desde fr= / path y rechazo de host privado
  const credHex = 'a'.repeat(64);
  const pb1 = parseVimeosPlaybackResponse(
    `var cfg = {"credential":"${credHex}","stream_urls":["https:\\/\\/p4.vimeos.zip\\/hls2\\/pg\\/03\\/00012\\/204612xkrs9f_,n,h,.urlset\\/master.m3u8?pg=123&fr=204612xkrs9f"]};`,
    'fallback1'
  );
  assert.ok(pb1);
  assert.equal(pb1.credential, credHex);
  assert.equal(pb1.fileCode, '204612xkrs9f');
  assert.equal(pb1.host, 'p4.vimeos.zip');
  assert.ok(pb1.streamUrl.startsWith('https://p4.vimeos.zip/hls2/pg/'));
  const pbPath = parseVimeosPlaybackResponse(
    `credential: '${credHex}', url: 'https://s14.vimeos.net/hls2/pg/03/00016/9dqys4bxi21j_h/master.m3u8?pg=99'`,
    'fallback2'
  );
  assert.equal(pbPath.fileCode, '9dqys4bxi21j');
  assert.equal(parseVimeosPlaybackResponse(`"credential":"${credHex}","stream_urls":["https://127.0.0.1/master.m3u8"]`, 'x'), null);

  // 3) parseCuevanaEmbedLangs
  assert.deepEqual(parseCuevanaEmbedLangs('Latino'), ['latino']);
  assert.deepEqual(parseCuevanaEmbedLangs('Español Latino'), ['latino']);
  assert.deepEqual(parseCuevanaEmbedLangs('Castellano'), ['castellano']);
  assert.deepEqual(parseCuevanaEmbedLangs('Español'), ['castellano']);
  assert.deepEqual(parseCuevanaEmbedLangs('Subtitulado'), ['english']);
  assert.deepEqual(parseCuevanaEmbedLangs('Latino - Inglés'), ['latino', 'english']);
  assert.deepEqual(parseCuevanaEmbedLangs('Latino - Ingles - Portugues'), ['latino', 'english']);

  // 4) pickBestCuevanaPost: póster TMDB exacto, título+año y rechazo de remake (>2 años)
  const targetMovie = {
    type: 'movie',
    name: 'Buscando un amigo para el fin del mundo',
    year: 2012,
    poster: 'https://image.tmdb.org/t/p/w342/2a84AnE698LHT4fMvc89Enth9Mx.jpg'
  };
  const posts = [
    { _id: 1, type: 'movies', title: 'Buscando un amigo para el fin del mundo (2025)', release_date: '2025-01-01', poster: '/differentHash1234567890.jpg' },
    { _id: 26163, type: 'movies', title: 'Buscando un amigo para el fin del mundo (2012)', release_date: '2012-06-22', poster: '/2a84AnE698LHT4fMvc89Enth9Mx.jpg' }
  ];
  assert.equal(pickBestCuevanaPost(posts, targetMovie)._id, 26163);
  assert.equal(pickBestCuevanaPost([posts[0]], targetMovie), null);

  // 5) attemptsFor fuerza hls para URLs de vimeos
  const vAttempts = attemptsFor(['https://p4.vimeos.zip/hls2/pg/03/abc/master.m3u8?pg=1'], { isTV: true });
  assert.equal(vAttempts[0].engine, 'hls');
  assert.equal(vAttempts[1].engine, 'native');

  // 6) canUseCuevanaS3 devuelve false en Node sin forceCuevana y true con proxy nativo v1.19+
  assert.equal(canUseCuevanaS3(), false);
  assert.equal(canUseCuevanaS3({ forceCuevana: true }), true);

  // 7) Flujo completo: Poseidon caído en 9-1-1 T3:E4 -> rescata CuevanaS3 Latino 720p (HD > CAM) usando puente nativo, caché y refresh
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  const registered = [];
  let postCalls = 0;
  let playerCalls = 0;
  const credA = 'b'.repeat(64);
  const credB = 'c'.repeat(64);

  globalThis.window = {
    TeleLibreNative: {
      hasCuevanaProxy: () => true,
      hasHeaderProxy: () => false,
      registerVimeosStream: (fc, host, cred) => registered.push({ fc, host, cred }),
      postVimeosForm: (reqId, embedUrl, formBody) => {
        postCalls++;
        assert.ok(embedUrl.startsWith('https://vimeos.net/embed-'));
        assert.ok(formBody.includes('pg_challenge='));
        const cred = postCalls === 1 ? credA : credB;
        const m3u8 = `https://p4.vimeos.zip/hls2/pg/03/00012/ep304test_h/master.m3u8?pg=${postCalls}&fr=ep304test`;
        setTimeout(() => {
          globalThis.window.__telelibreVimeosPost(reqId, 200, JSON.stringify({ credential: cred, stream_urls: [m3u8] }));
        }, 5);
        return true;
      }
    }
  };

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('cuevanas3.pro/wp-api/v1/search?q=9-1-1&postType=tvshows')) {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ data: { posts: [{ _id: 58132, type: 'tvshows', title: '9-1-1 (2018)', release_date: '2018-01-03', poster: '/n3IbaTXhPsnP68I5wsoKe7vchgS.jpg' }] } }) };
    }
    if (u.includes('cuevanas3.pro/wp-api/v1/single/episodes/list?_id=58132&season=3')) {
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ data: { posts: [{ _id: 58167, season_number: 3, episode_number: 4 }], pagination: { last_page: 1 } } }) };
    }
    if (u.includes('cuevanas3.pro/wp-api/v1/player?postId=58167')) {
      playerCalls++;
      return {
        ok: true,
        status: 200,
        url: u,
        text: async () => JSON.stringify({
          data: {
            embeds: [
              { server: 'Online', language: 'Latino', quality: 'CAM', url: 'https://cuevanas3.pro/player.php?t=camtok&server=vimeos' },
              { server: 'LaMovie', language: 'Latino - Inglés', quality: 'HD 720p', url: 'https://cuevanas3.pro/player.php?t=hdtok&server=vimeos' },
              { server: 'LaMovie', language: 'Latino - Inglés', quality: 'Dual 1080p', url: 'https://cuevanas3.pro/player.php?t=vidtok&server=videoapp' }
            ]
          }
        })
      };
    }
    if (u.includes('cuevanas3.pro/player.php?t=hdtok&server=vimeos')) {
      return { ok: true, status: 200, url: u, text: async () => '<iframe src="https://vimeos.net/embed-ep304test.html"></iframe>' };
    }
    if (u.includes('vimeos.net/embed-ep304test.html')) {
      return {
        ok: true,
        status: 200,
        url: u,
        text: async () => '<form id="playback"><input name="op" value="embed"><input name="file_code" value="ep304test"><input name="pg_challenge" value="pg1.xyz"></form>'
      };
    }
    if (u.includes('poseidonhd2.co') || u.includes('vidhide')) {
      return { ok: false, status: 404, url: u, text: async () => 'Not found' };
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    resetResolverHealth();
    assert.equal(canUseCuevanaS3(), true);
    const ep = {
      type: 'episode',
      src: 'poseidon',
      seriesName: '9-1-1',
      season: 3,
      number: 4,
      slug: 'series/75219/9-1-1/seasons/3/episodes/4',
      servers: { latino: [{ type: 'vidhide', code: 'dead304', quality: 'HD' }] }
    };
    const urls = await resolvePoseidonUrls(ep, 'latino');
    assert.equal(urls[0], 'https://p4.vimeos.zip/hls2/pg/03/00012/ep304test_h/master.m3u8?pg=1&fr=ep304test');
    assert.equal(ep._sourceProvider, 'cuevanas3');
    assert.equal(ep._winnerProvider, 'cuevanas3');
    assert.equal(ep._actualLang, 'latino');
    assert.equal(ep._actualQuality, '720p', 'Debe priorizar HD 720p sobre CAM');
    assert.deepEqual(ep._cuevanaLanguages, ['latino', 'english']);
    assert.equal(registered[0].fc, 'ep304test');
    assert.equal(registered[0].host, 'p4.vimeos.zip');
    assert.equal(registered[0].cred, credA);
    assert.equal(postCalls, 1);

    // Segunda llamada reutiliza caché (no vuelve a hacer POST) y re-registra la credencial
    const cachedUrl = await resolveCuevanaS3(ep, { lang: 'latino' });
    assert.equal(cachedUrl, urls[0]);
    assert.equal(postCalls, 1);

    // refreshPoseidonUrls invalida caché y regenera token+credencial
    const refreshed = await refreshPoseidonUrls(ep, 'latino');
    assert.equal(refreshed[0], 'https://p4.vimeos.zip/hls2/pg/03/00012/ep304test_h/master.m3u8?pg=2&fr=ep304test');
    assert.equal(postCalls, 2);
    assert.equal(registered[registered.length - 1].cred, credB);
    assert.ok(playerCalls >= 2);

    // Etiqueta honesta CAM cuando solo hay CAM
    const camOnly = { type: 'movie', name: 'Estreno CAM', year: 2026 };
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/search?')) return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ data: { posts: [{ _id: 901, type: 'movies', title: 'Estreno CAM (2026)', release_date: '2026-12-01' }] } }) };
      if (u.includes('/player?postId=901')) return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ data: { embeds: [{ server: 'LaMovie', language: 'Latino', quality: 'CAM', url: 'https://cuevanas3.pro/player.php?t=cam&server=vimeos' }] } }) };
      if (u.includes('player.php?t=cam')) return { ok: true, status: 200, url: u, text: async () => '<iframe src="https://vimeos.net/embed-ep304test.html"></iframe>' };
      if (u.includes('vimeos.net/embed-ep304test.html')) return { ok: true, status: 200, url: u, text: async () => '<form id="playback"><input name="op" value="embed"><input name="file_code" value="ep304test"><input name="pg_challenge" value="pg1.xyz"></form>' };
      throw new Error('Unexpected CAM fetch: ' + u);
    };
    await resolveCuevanaS3(camOnly, { lang: 'latino', bypassCache: true });
    assert.equal(camOnly._actualQuality, 'CAM');
  } finally {
    globalThis.window = oldWindow;
    globalThis.fetch = oldFetch;
    resetResolverHealth();
  }
});
