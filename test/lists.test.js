// Las listas de canales, películas, series y la guía: se leen sin trabar la TV y una descarga mala nunca borra lo guardado.
import test from 'node:test';
import assert from 'node:assert/strict';

const HOUR = 60 * 60 * 1000;

const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
  key: i => Object.keys(mem)[i],
  get length() { return Object.keys(mem).length; }
};

// Internet de mentira: comienzo de la dirección -> lo que contesta. Lo que no está es un sitio caído.
let web = {};
let asked = [];
globalThis.XMLHttpRequest = class {
  open(method, url) { this.url = url; }
  setRequestHeader() {}
  send() {
    asked.push(this.url);
    const hit = Object.keys(web).sort((a, b) => b.length - a.length).find(k => this.url.indexOf(k) === 0);
    setTimeout(() => {
      if (!hit) { this.onerror(); return; }
      this.status = 200;
      this.responseText = typeof web[hit] === 'string' ? web[hit] : JSON.stringify(web[hit]);
      this.onload();
    }, 0);
  }
};

const { parseM3U, readList } = await import('../src/m3u.js');
const { toChannel } = await import('../src/catalog.js');
const { inTurns } = await import('../src/turns.js');
const { loadSource } = await import('../src/sources.js');
const { loadVod } = await import('../src/vod.js');
const { loadSeriesCatalog, savedSeries } = await import('../src/pluto.js');
const epg = await import('../src/epg.js');
const { smallImage } = await import('../src/ui/card.js');

// Como si lo guardado tuviera esa edad (negativa: lo guardó una TV con la fecha adelantada).
function age(key, ms) {
  const c = JSON.parse(mem['telelibre:' + key]);
  c.t = Date.now() - ms;
  mem['telelibre:' + key] = JSON.stringify(c);
}

const LIST = '#EXTM3U\n#EXTINF:-1 tvg-id="CDN.do@SD" group-title="News",CDN\nhttps://tv.example/cdn.m3u8\n';
const SRC = { id: 'prueba', url: 'https://listas.example/prueba.m3u' };

test('leer una lista por turnos da lo mismo que leerla de corrido', async () => {
  let big = '#EXTM3U\n';
  for (let i = 0; i < 3000; i++) {
    big += '#EXTINF:-1 tvg-id="C' + i + '.do@SD" tvg-logo="https://x.example/' + i + '.png" group-title="' + (i % 2 ? 'News' : 'Kids;Music') + '",Canal ' + i +
      ', señal ' + (i % 3) + (i % 5 ? ' (720p)' : '') + (i % 7 ? '' : ' [Geo-blocked]') + '\n#EXTVLCOPT:http-referrer=https://r.example/' + i + '\nhttps://x.example/' + i + '.m3u8\n';
  }
  const all = parseM3U(big).map(e => toChannel(e, SRC)).filter(Boolean);
  assert.equal(all.length, 3000);
  assert.deepEqual(await readList(big, e => toChannel(e, SRC)), JSON.parse(JSON.stringify(all)));
});

test('un trabajo largo deja pasar lo demás (el control) y avisa si algo falla', async () => {
  let others = 0;
  let n = 0;
  const id = setInterval(() => others++, 1);
  await inTurns(() => {
    const until = Date.now() + 5;
    while (Date.now() < until);
    return ++n === 20;
  });
  clearInterval(id);
  assert.equal(n, 20);
  assert.ok(others >= 3, 'solo pasaron ' + others);
  await assert.rejects(inTurns(() => { throw new Error('se dañó'); }), /se dañó/);
});

test('canales: al abrir vale la copia aunque esté vencida, y se renueva cuando toca', async () => {
  web = { [SRC.url]: LIST };
  asked = [];
  let r = await loadSource(SRC);
  assert.equal(r.channels.length, 1);
  assert.equal(r.fromCache, false);
  r = await loadSource(SRC);
  assert.deepEqual([r.fromCache, r.old, asked.length], [true, false, 1]);
  age('cache:prueba', 7 * HOUR);
  r = await loadSource(SRC, { saved: true });
  assert.deepEqual([r.fromCache, r.old, r.channels.length, asked.length], [true, true, 1, 1]);
  r = await loadSource(SRC);
  assert.deepEqual([r.fromCache, asked.length], [false, 2]);
  await loadSource(SRC, { force: true });
  assert.equal(asked.length, 3);
});

test('canales: una TV que tuvo la fecha adelantada no se queda con la copia para siempre', async () => {
  web = { [SRC.url]: LIST };
  age('cache:prueba', -30 * 24 * HOUR);
  assert.equal((await loadSource(SRC)).fromCache, false);
});

test('canales: ni una respuesta vacía ni quedarse sin internet borran la copia buena', async () => {
  for (const bad of [{ [SRC.url]: '<html>Inicia sesión en el wifi</html>' }, {}]) {
    web = bad;
    const r = await loadSource(SRC, { force: true });
    assert.equal(r.channels.length, 1);
    assert.equal(r.stale, true);
    assert.ok(r.error);
    assert.equal(JSON.parse(mem['telelibre:cache:prueba']).packed.length, 1);
  }
  const r = await loadSource({ id: 'nunca', url: 'https://listas.example/nunca.m3u' });
  assert.deepEqual(r.channels, []);
  assert.ok(r.error);
});

test('canales: las listas grandes no ocupan la memoria de la TV', async () => {
  const big = { id: 'mundo', url: 'https://listas.example/mundo.m3u', noCache: true };
  mem['telelibre:cache:mundo'] = JSON.stringify({ t: Date.now(), packed: [] });
  web = { [big.url]: LIST };
  assert.equal((await loadSource(big)).channels.length, 1);
  assert.equal(mem['telelibre:cache:mundo'], undefined);
});

test('películas: igual, la copia sirve al abrir y una respuesta vacía no la borra', async () => {
  const src = { id: 'ia-prueba', kind: 'ia', query: 'x', rows: 5 };
  const docs = list => ({ response: { docs: list } });
  web = { 'https://archive.org/': docs([{ identifier: 'el-tahur', title: 'El Tahur (1979)', year: '1979', subject: ['Ranchera', 'Drama'] }]) };
  assert.equal((await loadVod(src)).movies.length, 1);
  age('vod:ia-prueba', 25 * HOUR);
  asked = [];
  let r = await loadVod(src, { saved: true });
  assert.deepEqual([r.movies.length, r.old, asked.length], [1, true, 0]);
  web = { 'https://archive.org/': docs([]) };
  r = await loadVod(src);
  assert.deepEqual([r.movies.length, r.stale, asked.length], [1, true, 1]);
  assert.equal(JSON.parse(mem['telelibre:vod:ia-prueba']).movies.length, 1);
});

test('series de Pluto: salen de lo guardado al instante y un catálogo vacío no lo borra', async () => {
  const items = n => ({ items: Array.from({ length: n }, (_, i) => ({ type: 'series', _id: 'serie' + i, name: 'Serie ' + i, seasonsNumbers: [1, 2] })) });
  const pluto = n => ({
    'https://boot.pluto.tv/': { sessionToken: 't', servers: { vod: 'https://vod.example', stitcher: 'https://st.example' }, refreshInSec: 3600 },
    'https://vod.example/v4/vod/categories?': { categories: [{ _id: 'c1', name: 'Series' }] },
    'https://vod.example/v4/vod/categories/c1/items': items(n)
  });
  assert.equal(savedSeries(), null);
  web = pluto(3);
  const rows = await loadSeriesCatalog();
  assert.deepEqual(rows.map(r => r.items.length), [3]);
  const saved = savedSeries();
  assert.equal(saved.old, false);
  assert.deepEqual(saved.rows.map(r => r.items.map(s => [s.key, s.name, s.seasons])), [[['pls:serie0', 'Serie 0', 2], ['pls:serie1', 'Serie 1', 2], ['pls:serie2', 'Serie 2', 2]]]);
  age('pluto:series', 13 * HOUR);
  assert.equal(savedSeries().old, true);
  web = pluto(0);
  await assert.rejects(loadSeriesCatalog());
  assert.equal(savedSeries().rows.length, 1);
});

test('guía: se usa la guardada, se renueva y un archivo vacío no la borra', async () => {
  const stamp = ms => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
  const xml = title => '<tv><channel id="x"><display-name>CDN</display-name></channel>' +
    '<programme start="' + stamp(Date.now() - HOUR) + '" stop="' + stamp(Date.now() + HOUR) + '" channel="x"><title>' + title + '</title></programme></tv>';
  const cdn = { key: 'id:cdn.do@sd', name: 'CDN', country: 'do' };
  assert.equal(epg.epgIsOld(), true);
  web = { 'https://iptv-epg.org/': xml('Noticias &amp; más') };
  assert.equal(await epg.loadEpg(), true);
  assert.equal(epg.epgIsOld(), false);
  assert.equal(epg.nowNext(cdn).now.title, 'Noticias & más');
  web = { 'https://iptv-epg.org/': '<tv></tv>' };
  assert.equal(await epg.loadEpg(), false);
  assert.equal(epg.nowNext(cdn).now.title, 'Noticias & más');
  epg.useGuide({});
  assert.equal(epg.nowNext(cdn), null);
  age('epg:do', 4 * HOUR);
  epg.useSavedEpg();
  assert.equal(epg.nowNext(cdn).now.title, 'Noticias & más');
  assert.equal(epg.epgIsOld(), true);
});

test('imágenes: se pide la copia chica que ofrece el mismo sitio', () => {
  const wiki = 'https://upload.wikimedia.org/wikipedia/commons/';
  assert.equal(smallImage(wiki + '5/56/ATV_logo.png'), wiki + 'thumb/5/56/ATV_logo.png/330px-ATV_logo.png');
  assert.equal(smallImage(wiki + 'thumb/8/80/CN.svg/960px-CN.svg.png'), wiki + 'thumb/8/80/CN.svg/330px-CN.svg.png');
  assert.equal(smallImage(wiki + 'thumb/8/80/CN.svg/960px-CN.svg.png', true), wiki + 'thumb/8/80/CN.svg/500px-CN.svg.png');
  assert.equal(smallImage(wiki + 'thumb/8/80/CN.svg/200px-CN.svg.png'), wiki + 'thumb/8/80/CN.svg/200px-CN.svg.png');
  assert.equal(smallImage('https://images.pluto.tv/channels/x/logo.png'), 'https://images.pluto.tv/channels/x/logo.png?w=320');
  assert.equal(smallImage('https://images.pluto.tv/episodes/x/poster.jpg?w=300'), 'https://images.pluto.tv/episodes/x/poster.jpg?w=300');
  assert.equal(smallImage('https://image.tmdb.org/t/p/w500/a.jpg'), 'https://image.tmdb.org/t/p/w342/a.jpg');
  assert.equal(smallImage('https://image.tmdb.org/t/p/original/a.jpg', true), 'https://image.tmdb.org/t/p/w780/a.jpg');
  assert.equal(smallImage('https://i.imgur.com/a.png'), 'https://i.imgur.com/a.png');
  assert.equal(smallImage(''), '');
});
