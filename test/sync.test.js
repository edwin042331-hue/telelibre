// El mismo usuario en dos TVs: lo que sube, cómo se junta y que nada se pierda.
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
  key: i => Object.keys(mem)[i],
  get length() { return Object.keys(mem).length; }
};

const { pack, hashes, diff, merge, changes, patchUser, twinProfiles, slim } = await import('../src/sync-data.js');
const store = await import('../src/store.js');
const sync = await import('../src/sync.js');
const { createHandler, memoryStore } = await import('../cuentas/cuentas.mjs');

const movie = (key, extra) => Object.assign({ type: 'movie', key, name: 'Película ' + key, src: 'poseidon', slug: 'movies/' + key, genres: ['drama'], poster: 'https://x/' + key + '.jpg' }, extra);
const prog = (key, t, at) => ({ item: movie(key), t, d: 6000, lang: 'latino', readyNext: false, at });
const blank = () => ({ favorites: [], recents: [], progress: {}, watched: {}, taste: { cats: {}, genres: {}, t: 1 } });
const P = [{ id: 'p1', name: 'Principal', color: 0, kids: false }];
const apply = (u, list) => patchUser(u, list.filter(c => c.id === 'p1'));

test('ficha: viaja lo justo, sin enlaces ni servidores, y vuelve igual', () => {
  const s = slim(movie('a', { servers: { latino: ['x'] }, url: 'https://u:clave@x', urls: ['http://x'], _x: 1, seasons: [{}, {}], overview: 'o'.repeat(900) }));
  assert.equal(s.servers || s.url || s.urls || s._x, undefined);
  assert.equal(s.seasons, 2);
  assert.equal(s.overview.length, 200);
  assert.deepEqual(slim(JSON.parse(JSON.stringify(s))), s);
});

test('lo de una lista propia no sale de la TV', () => {
  const u = blank();
  u.favorites = [{ key: 'id:x', name: 'Canal', src: 'custom-12', urls: ['http://user:pass@x'], cats: [] }, movie('customvod:a:1', { customVod: true }), movie('b')];
  u.progress = { c: { item: movie('c', { customVod: true, urls: ['http://user:pass@x'] }), t: 50, d: 100, at: 1 } };
  const text = JSON.stringify(pack(P, () => u).map);
  assert.ok(text.indexOf('user:pass') < 0 && text.indexOf('custom') < 0);
  assert.ok(text.indexOf('p1|f|b') > 0);
});

test('dos TVs cambian cosas distintas: quedan las dos', () => {
  const a = blank();
  const b = blank();
  a.progress.x = prog('x', 100, 10);
  const doc = pack(P, () => a).map;
  const base = hashes(doc);
  apply(b, changes(pack(P, () => b).map, doc));
  assert.equal(b.progress.x.t, 100);
  assert.equal(diff(base, pack(P, () => b).map, {}).empty, true);
  // Sin internet: en una avanza X y en la otra agrega Y a Mi lista.
  a.progress.x = prog('x', 900, 20);
  b.favorites = [Object.assign(movie('y'), { favAt: 5 })];
  const cloud = pack(P, () => a).map;
  const here = pack(P, () => b);
  const m = merge(base, here.map, cloud, here.lost);
  apply(b, changes(here.map, m));
  assert.equal(b.progress.x.t, 900);
  assert.equal(b.favorites[0].key, 'y');
});

test('la misma película en dos TVs: gana lo más reciente; lo que se quita se quita en todas', () => {
  const base = hashes({ 'p1|p|x': { i: slim(movie('x')), t: 10, at: 1 }, 'p1|f|y': { i: slim(movie('y')), n: 1 } });
  const mine = { 'p1|p|x': { i: slim(movie('x')), t: 50, at: 5 }, 'p1|f|y': { i: slim(movie('y')), n: 1 } };
  const theirs = { 'p1|p|x': { i: slim(movie('x')), t: 80, at: 9 } };
  const m = merge(base, mine, theirs, {});
  assert.equal(m['p1|p|x'].t, 80);
  assert.equal('p1|f|y' in m, false);
  // Quitada allá pero vista aquí después: se queda.
  assert.equal(merge(base, mine, {}, {})['p1|p|x'].t, 50);
  // Quitada aquí y sin cambios allá: se quita.
  assert.equal('p1|f|y' in merge(base, {}, { 'p1|f|y': { i: slim(movie('y')), n: 1 } }, {}), false);
});

test('si la TV pierde sus datos, se recuperan de la nube: no se borran en las demás', () => {
  const a = blank();
  a.progress.x = prog('x', 100, 10);
  a.favorites = [Object.assign(movie('y'), { favAt: 5 })];
  const doc = pack(P, () => a).map;
  const broken = { favorites: null, recents: null, progress: null, watched: null, taste: null };
  const here = pack(P, () => broken);
  const d = diff(hashes(doc), here.map, here.lost);
  assert.deepEqual(d.del, []);
  assert.equal(d.recover, true);
  apply(broken, changes(here.map, merge(hashes(doc), here.map, doc, here.lost)));
  assert.equal(broken.progress.x.t, 100);
  assert.equal(broken.favorites[0].key, 'y');
});

test('vistos, gustos y recientes de dos TVs se suman', () => {
  const m = merge({}, { 'p1|w': { a: 1 }, 'p1|t': { cats: { news: 5 }, genres: {}, t: 2 }, 'p1|r': [{ key: 'c1' }] },
    { 'p1|w': { b: 2 }, 'p1|t': { cats: { news: 9, kids: 1 }, genres: {}, t: 1 }, 'p1|r': [{ key: 'c2' }, { key: 'c1' }] }, {});
  assert.deepEqual(m['p1|w'], { b: 2, a: 1 });
  assert.deepEqual(m['p1|t'].cats, { news: 9, kids: 1 });
  assert.deepEqual(m['p1|r'].map(x => x.key), ['c1', 'c2']);
});

test('perfiles con el mismo nombre en dos TVs son la misma persona', () => {
  const list = [{ id: 'p1', name: 'Principal' }, { id: 'pa', name: 'María ' }, { id: 'pb', name: 'Leo', kids: true }];
  const doc = { 'P|p1': { name: 'Principal' }, 'P|px': { name: 'maría', kids: false }, 'P|py': { name: 'Leo', kids: false } };
  assert.deepEqual(twinProfiles(list, doc), [['pa', 'px']]);
});

test('de punta a punta: crear el usuario, entrar en otra TV, avanzar y quitar', async t => {
  t.after(sync.stop);
  const handle = createHandler(memoryStore(), { invite: '13572468' });
  let online = true;
  let calls = 0;
  const call = async body => {
    calls++;
    if (!online) throw new Error('sin internet');
    return (await handle(new Request('https://x/api', { method: 'POST', body: JSON.stringify(body) }), '1.1.1.1')).json();
  };
  const news = [];
  let playing = false;
  await sync.init({ post: call, playing: () => playing, changed: i => news.push(i), closed: () => news.push('closed') });
  assert.equal(sync.username(), '');
  store.saveProgress(movie('x', { servers: { latino: ['pesado'] } }), 600, 6000);
  assert.equal(sync.hasLocalData(), true);

  // TV 1 (la app de verdad) crea el usuario y sube lo suyo.
  // Sin el código de invitación de la casa no se crea.
  await assert.rejects(sync.checkInvite('11112222'), /no es correcto/);
  await assert.rejects(sync.open('signup', 'casa', '204816'), /no es correcto/);
  await sync.checkInvite('13572468');
  await sync.start(await sync.open('signup', 'casa', '204816', '13572468'), true);
  assert.equal(sync.username(), 'casa');
  // TV 2 (a mano) entra y ve por dónde iba.
  const tv2 = await call({ op: 'login', user: 'casa', pin: '204816' });
  assert.equal(tv2.doc['p1|p|x'].t, 600);
  assert.ok(JSON.stringify(tv2.doc).indexOf('pesado') < 0);
  // La TV 2 (con el reloj adelantado una hora) avanza X y agrega un perfil; la TV 1 se entera.
  const push = (rev, set, del) => call({ op: 'sync', user: 'casa', token: tv2.token, rev, set, del });
  const r = await push(tv2.rev, { 'p1|p|x': Object.assign({}, tv2.doc['p1|p|x'], { t: 2000, at: Date.now() + 3600000 }), 'P|p9': { name: 'María', color: 2, kids: false } });
  await sync.syncNow();
  assert.equal(store.getProgress('x').t, 2000);
  assert.ok(store.getProgress('x').item.servers, 'la ficha completa de esta TV se conserva');
  assert.equal(store.profiles.list.length, 3);
  assert.equal(news.length, 1);
  // Sin novedades no se toca nada.
  await sync.syncNow();
  assert.equal(news.length, 1);

  // Viendo algo aquí: solo se anota; al sincronizar sube.
  store.saveHeartbeat(movie('x'), 2400, 6000);
  await sync.syncNow();
  const seen = await push(r.rev);
  assert.equal(seen.doc['p1|p|x'].t, 2400);

  // Sin internet no se pierde nada: se sube al volver.
  online = false;
  store.toggleFavorite(movie('y'));
  await sync.syncNow();
  assert.match(sync.statusText(), /Sin conexión/);
  online = true;
  await sync.syncNow();
  assert.match(sync.statusText(), /Al día/);
  const after = await push(seen.rev);
  assert.ok(after.doc['p1|f|y']);

  // La TV 2 la quita de Mi lista; aquí desaparece.
  const gone = await push(after.rev, {}, ['p1|f|y']);
  await sync.syncNow();
  assert.equal(store.isFavorite('y'), false);

  // Quitan en la TV 2 el perfil que está en uso aquí, en plena película: se espera a que termine.
  store.useProfile('p9');
  playing = true;
  await push(gone.rev, {}, ['P|p9']);
  await sync.syncNow();
  assert.equal(store.profiles.active, 'p9');
  playing = false;
  await sync.syncNow();
  assert.equal(store.profiles.active, 'p1');
  assert.equal(news[news.length - 1].switched, true);

  // Cambian la clave en la TV 2: esta se sale sola y conserva lo suyo.
  await call({ op: 'pin', user: 'casa', token: tv2.token, pin: '135790' });
  await sync.syncNow();
  assert.equal(sync.username(), '');
  assert.equal(news[news.length - 1], 'closed');
  assert.equal(store.getProgress('x').t, 2400);

  // Vuelve a entrar dejando solo lo del usuario; después sale y borra el usuario.
  store.saveProgress(movie('z'), 100, 6000);
  await sync.start(await sync.open('login', 'casa', '135790'), false);
  assert.equal(store.getProgress('z'), null);
  assert.equal(store.getProgress('x').t, 2400);
  await sync.erase();
  assert.equal(sync.username(), '');
  await assert.rejects(sync.open('login', 'casa', '135790'), /no son correctos/);
  assert.ok(calls > 10);
});

test('títulos repelisOnly conservan repelisOnly y repelisSlug entre TVs sin enviar servidores ni URLs', () => {
  const repMovie = {
    type: 'movie',
    key: 'repelis:m3gan-2-0',
    name: 'M3GAN 2.0',
    src: 'poseidon',
    slug: '',
    repelisOnly: true,
    repelisSlug: 'm3gan-2-0',
    languages: ['latino', 'castellano', 'english'],
    servers: { latino: [{ type: 'repelisplus', repelisSlug: 'm3gan-2-0', url: 'https://secret.example/x.m3u8' }] },
    poster: 'https://x/megan.jpg'
  };
  const repEp = {
    type: 'episode',
    key: 'repelis:ep:yellowjackets-1-1',
    seriesKey: 'repelis:yellowjackets',
    seriesName: 'Yellowjackets',
    season: 1,
    number: 1,
    title: 'Pilot',
    src: 'poseidon',
    slug: '',
    repelisOnly: true,
    repelisSlug: 'yellowjackets',
    languages: ['castellano', 'english'],
    servers: { castellano: [{ type: 'repelisplus', repelisSlug: 'yellowjackets' }] },
    poster: 'https://x/yj.jpg'
  };

  const slimRegular = slim(movie('normal'));
  assert.equal('repelisOnly' in slimRegular, false);
  assert.equal('repelisSlug' in slimRegular, false);

  const tv1 = blank();
  tv1.favorites = [Object.assign({}, repMovie, { favAt: 10 })];
  tv1.progress[repMovie.key] = { item: repMovie, t: 1200, d: 5400, lang: 'latino', readyNext: false, at: 50 };
  tv1.progress[repEp.key] = { item: repEp, t: 600, d: 2700, lang: 'castellano', readyNext: false, at: 60 };

  const cloud = pack(P, () => tv1).map;
  assert.equal(JSON.stringify(cloud).indexOf('secret.example') < 0, true);
  const tv2 = blank();
  apply(tv2, changes(pack(P, () => tv2).map, merge({}, pack(P, () => tv2).map, cloud, {})));

  assert.equal(tv2.favorites[0].repelisOnly, true);
  assert.equal(tv2.favorites[0].repelisSlug, 'm3gan-2-0');
  assert.equal(tv2.favorites[0].servers, undefined);
  assert.equal(tv2.progress[repMovie.key].item.repelisOnly, true);
  assert.equal(tv2.progress[repMovie.key].item.repelisSlug, 'm3gan-2-0');
  assert.deepEqual(tv2.progress[repMovie.key].item.languages, ['latino', 'castellano', 'english']);
  assert.equal(tv2.progress[repEp.key].item.repelisOnly, true);
  assert.equal(tv2.progress[repEp.key].item.repelisSlug, 'yellowjackets');
  assert.equal(tv2.progress[repEp.key].item.season, 1);
  assert.equal(tv2.progress[repEp.key].item.number, 1);
});

test('v1.17.5: writeUser limpia beat atrasado y flushOnHide envía cambios sin duplicar', async t => {
  t.after(sync.stop);
  const m = movie('beatfix');
  store.useProfile('p1');
  store.saveProgress(m, 120, 6000);
  // Simula reloj adelantado en heartbeat local (at mucho mayor), luego llega progreso nuevo de la nube via writeUser.
  store.save('u:p1:beat', { k: m.key, t: 120, d: 6000, at: Date.now() + 9000000 });
  const freshUser = store.readUser('p1');
  freshUser.progress = { [m.key]: { item: m, t: 1850, d: 6000, lang: 'latino', readyNext: false, at: Date.now() } };
  store.writeUser('p1', freshUser, ['progress']);
  assert.equal(store.getProgress(m.key).t, 1850, 'writeUser debe limpiar beat viejo para no pisar progreso de la nube');

  const handle = createHandler(memoryStore(), { invite: '24681357' });
  const call = async body => (await handle(new Request('https://x/api', { method: 'POST', body: JSON.stringify(body) }), '1.1.1.1')).json();
  await sync.init({ post: call, playing: () => false, changed() {}, closed() {} });
  await sync.start(await sync.open('signup', 'hogar911', '839201', '24681357'), true);

  const beacons = [];
  globalThis.window = {
    TeleLibreNative: {
      syncBeacon(url, payload) { beacons.push({ url, payload: JSON.parse(payload) }); }
    }
  };
  try {
    // Sin cambios nuevos no dispara peticiones innecesarias a Netlify.
    assert.equal(sync.flushOnHide(), false);
    assert.equal(beacons.length, 0);

    // Tras avanzar en reproducción, flushOnHide envía de inmediato via TeleLibreNative.syncBeacon.
    store.saveHeartbeat(m, 1920, 6000);
    assert.equal(sync.flushOnHide(), true);
    assert.equal(beacons.length, 1);
    assert.equal(beacons[0].payload.op, 'sync');
    assert.equal(beacons[0].payload.set['p1|p|' + m.key].t, 1920);

    // Llamada doble inmediata (__telelibreHidden + visibilitychange) queda deduplicada.
    assert.equal(sync.flushOnHide(), true);
    assert.equal(beacons.length, 1);
  } finally {
    delete globalThis.window;
  }
});

test('v1.17.7: ackBeacon actualiza rev/base tras flushOnHide para no resucitar borrados y sincroniza explicitLang', async t => {
  t.after(sync.stop);
  await sync.signOut().catch(() => {});
  const handle = createHandler(memoryStore(), { invite: '24681357' });
  const call = async body => (await handle(new Request('https://x/api', { method: 'POST', body: JSON.stringify(body) }), '1.1.1.1')).json();

  await sync.init({ post: call, playing: () => false, changed() {}, closed() {} });
  const acct = await sync.open('signup', 'hogar177', '839201', '24681357');
  await sync.start(acct, true);

  store.useProfile('p1');
  const m = movie('ackm1', { _preferredLang: 'castellano', _explicitLang: true });
  store.saveProgress(m, 500, 4000);
  assert.equal(store.getProgress(m.key).explicitLang, true);
  const packed = pack(P, store.readUser);
  assert.equal(packed.map['p1|p|' + m.key].el, 1);
  const tv2 = blank();
  patchUser(tv2, changes({}, packed.map).filter(c => c.id === 'p1'));
  assert.equal(tv2.progress[m.key].explicitLang, true);
  assert.equal(tv2.progress[m.key].lang, 'castellano');

  const beacons = [];
  globalThis.window = {
    TeleLibreNative: {
      syncBeacon(url, payload) {
        beacons.push(JSON.parse(payload));
        return true;
      }
    }
  };
  try {
    assert.equal(sync.flushOnHide(), true);
    assert.equal(beacons.length, 1);
    const rev1Res = await call(beacons[0]);
    assert.equal(typeof rev1Res.rev, 'number');
    assert.equal(sync.ackBeacon(rev1Res.rev), true);

    // Segunda TV borra la película de la nube mientras TV 1 estuvo oculta
    const s2 = await call({ op: 'login', user: 'hogar177', pin: '839201' });
    const delRes = await call({ op: 'sync', user: 'hogar177', token: s2.token, rev: rev1Res.rev, set: {}, del: ['p1|p|' + m.key] });
    assert.equal(typeof delRes.rev, 'number');

    // Al volver a sincronizar TV 1, como ackBeacon avanzó rev/base, NO resucita el progreso borrado
    await sync.syncNow();
    assert.equal(store.getProgress(m.key), null);
  } finally {
    delete globalThis.window;
  }
});

test('v1.17.8: hasLocalData ignora Edwin+Lumi vacíos, start(..., false) limpia PIN infantil y saveSettings(true) sincroniza PIN', async t => {
  t.after(sync.stop);
  await sync.signOut().catch(() => {});

  // Vaciar datos locales de p1 y p2 para probar TV limpia con Edwin + Lumi de fábrica
  store.profiles.list.forEach(p => {
    store.useProfile(p.id);
    const u = store.readUser(p.id);
    u.favorites = [];
    u.progress = {};
    store.writeUser(p.id, u, ['favorites', 'progress']);
  });
  store.useProfile('p1');
  assert.equal(sync.hasLocalData(), false, 'Edwin + Lumi vacíos no deben marcar conflicto de datos locales');

  // Si existe un perfil extra p3 (aunque vacío), sí hay datos locales que preservar
  store.setProfile('p3', { name: 'Invitado', color: 2, kids: false });
  assert.equal(sync.hasLocalData(), true);
  store.removeProfile('p3');
  assert.equal(sync.hasLocalData(), false);

  // start(sessionSinPin, false) debe limpiar el PIN infantil local
  const handle = createHandler(memoryStore(), { invite: '24681357' });
  const call = async body => (await handle(new Request('https://x/api', { method: 'POST', body: JSON.stringify(body) }), '1.1.1.1')).json();
  const tvSeed = await call({ op: 'signup', user: 'hogar178', pin: '839201', invite: '24681357' });
  await call({
    op: 'sync',
    user: 'hogar178',
    token: tvSeed.token,
    rev: tvSeed.rev,
    set: {
      'P|p1': { name: 'Edwin', color: 0, kids: false },
      'p1|f|a': { i: slim(movie('a')), n: 1 }
    },
    del: []
  });

  await sync.init({ post: call, playing: () => false, changed() {}, closed() {} });
  store.state.settings.kids = { on: true, pin: '4321' };
  store.saveSettings();
  await sync.start(await sync.open('login', 'hogar178', '839201'), false);
  assert.equal(store.state.settings.kids.pin, '');
  assert.equal(store.state.settings.kids.on, false);

  // Cambiar PIN infantil con saveSettings(true) debe subir K|pin a la nube
  store.state.settings.kids = { on: true, pin: '9876' };
  store.saveSettings(true);
  await sync.syncNow();
  const tv2 = await call({ op: 'login', user: 'hogar178', pin: '839201' });
  assert.equal(tv2.doc['K|pin'], '9876');
});

test('v1.17.10: wake urgente tras fallo, flushOnHide nativo con sync en vuelo, deduplicación de serie/vistos en merge e inmunidad de reloj', async t => {
  t.after(sync.stop);
  await sync.signOut().catch(() => {});

  const ep = (id, sea, num, tSec, atMs) => ({
    i: slim({
      type: 'episode',
      key: id,
      seriesKey: 'poseidon:serie:911',
      seriesName: '9-1-1',
      season: sea,
      number: num,
      title: 'Ep ' + num,
      src: 'poseidon',
      slug: 'serie/911/temporada/' + sea + '/episodio/' + num,
      poster: 'https://x/911.jpg'
    }),
    t: tSec,
    d: 2700,
    lang: 'latino',
    el: 0,
    next: 0,
    at: atMs
  });

  // 1a) merge() elimina episodio ya terminado en p1|w y conserva solo el más reciente por seriesKey
  const merged = merge(
    {},
    {
      'p1|p|ep_done': ep('ep_done', 1, 1, 400, 100),
      'p1|p|ep_old': ep('ep_old', 1, 2, 900, 200)
    },
    {
      'p1|w': { ep_done: 150 },
      'p1|p|ep_new': ep('ep_new', 1, 3, 500, 500)
    },
    {}
  );
  assert.equal('p1|p|ep_done' in merged, false, 'No debe revivir episodio ya visto en otra TV');
  assert.equal('p1|p|ep_old' in merged, false, 'Solo debe sobrevivir un episodio activo por serie');
  assert.equal(merged['p1|p|ep_new'].t, 500);

  // 1b) En empate de at dentro de la misma serie, gana mayor temporada y luego mayor número de episodio
  const tied = merge(
    {},
    { 'p1|p|s1e9': ep('s1e9', 1, 9, 1200, 500) },
    { 'p1|p|s2e1': ep('s2e1', 2, 1, 100, 500) },
    {}
  );
  assert.equal('p1|p|s1e9' in tied, false);
  assert.equal('p1|p|s2e1' in tied, true);

  // 2) bumpClock: reloj adelantado (+1 h) en otro episodio recibido por writeUser no deja atrás al episodio nuevo local
  store.useProfile('p1');
  const futureAt = Date.now() + 3600000;
  const uClk = store.readUser('p1');
  uClk.progress = {
    'poseidon:ep:clk3': {
      item: {
        type: 'episode',
        key: 'poseidon:ep:clk3',
        seriesKey: 'poseidon:serie:clk',
        seriesName: 'Reloj Test',
        season: 1,
        number: 3,
        title: 'E3',
        src: 'poseidon',
        poster: 'p.jpg'
      },
      t: 1200,
      d: 2700,
      lang: 'latino',
      readyNext: false,
      at: futureAt
    }
  };
  store.writeUser('p1', uClk, ['progress']);
  const ep4 = {
    type: 'episode',
    key: 'poseidon:ep:clk4',
    seriesKey: 'poseidon:serie:clk',
    seriesName: 'Reloj Test',
    season: 1,
    number: 4,
    title: 'E4',
    src: 'poseidon',
    poster: 'p.jpg'
  };
  store.saveProgress(ep4, 300, 2700);
  const p4 = store.getProgress('poseidon:ep:clk4');
  assert.ok(p4 && p4.at > futureAt, 'El sello local debe quedar por delante del reloj adelantado de la otra TV');
  assert.equal(store.continueWatching()[0].key, 'poseidon:ep:clk4');

  // 3) wake(0) urgente tras fallo de red no espera 20 segundos
  const handle = createHandler(memoryStore(), { invite: '24681357' });
  let online = true;
  let holdResolve = null;
  let holdFirstSync = false;
  let netCalls = 0;
  const call = async body => {
    netCalls++;
    if (!online) throw new Error('sin internet');
    if (holdFirstSync && body.op === 'sync') {
      holdFirstSync = false;
      await new Promise(r => { holdResolve = r; });
    }
    return (await handle(new Request('https://x/api', { method: 'POST', body: JSON.stringify(body) }), '1.1.1.1')).json();
  };

  await sync.init({ post: call, playing: () => false, changed() {}, closed() {} });
  await sync.start(await sync.open('signup', 'hogar1710', '839201', '24681357'), true);

  online = false;
  store.toggleFavorite(movie('fail1'));
  await sync.syncNow();
  assert.match(sync.statusText(), /Sin conexión/);

  online = true;
  await new Promise(r => setTimeout(r, 8));
  const beforeWakeCalls = netCalls;
  sync.wake(0);
  await new Promise(r => setTimeout(r, 35));
  assert.ok(netCalls > beforeWakeCalls, 'wake(0) debe sincronizar de inmediato sin esperar 20 s');
  assert.match(sync.statusText(), /Al día/);

  // 4) flushOnHide con TeleLibreNative.syncBeacon envía incluso con syncNow() en vuelo y no bloquea avances distintos en 3 s
  const beacons = [];
  globalThis.window = {
    TeleLibreNative: {
      syncBeacon(url, payload) {
        beacons.push({ url, payload: JSON.parse(payload) });
        return true;
      }
    }
  };
  try {
    const mLive = movie('beacon_inflight');
    store.saveProgress(mLive, 120, 4000);
    holdFirstSync = true;
    const inFlight = sync.syncNow();
    await new Promise(r => setTimeout(r, 5));

    store.saveHeartbeat(mLive, 185, 4000);
    assert.equal(sync.flushOnHide(), true, 'Debe enviar beacon nativo aunque syncNow esté en vuelo');
    assert.equal(beacons.length, 1);
    assert.equal(beacons[0].payload.set['p1|p|' + mLive.key].t, 185);

    // Mismo payload dentro de 3 s se deduplica
    assert.equal(sync.flushOnHide(), true);
    assert.equal(beacons.length, 1);

    // Si avanza el segundo dentro de esos 3 s, el nuevo payload SÍ se envía
    store.saveHeartbeat(mLive, 260, 4000);
    assert.equal(sync.flushOnHide(), true);
    assert.equal(beacons.length, 2);
    assert.equal(beacons[1].payload.set['p1|p|' + mLive.key].t, 260);

    if (holdResolve) holdResolve();
    await inFlight;
  } finally {
    delete globalThis.window;
  }
});

test('v1.18.4: log remoto D|<deviceId> viaja sin borrarse entre TVs, conserva el más reciente y no dispara changes()', () => {
  const diagA1 = { v: '1.18.4', p: 'android', at: 1000, bw: 12.5, t: [{ at: 900, w: '9-1-1', m: 'OK' }], e: [] };
  const diagA2 = { v: '1.18.4', p: 'android', at: 2000, bw: 14.2, t: [{ at: 1900, w: '9-1-1', m: 'OK2' }], e: [] };
  const diagB1 = { v: '1.18.4', p: 'webos', at: 1500, bw: 8.0, t: [], e: [] };

  const packA = pack(P, () => blank(), '', { key: 'D|android_tv1', val: diagA1 });
  assert.deepEqual(packA.map['D|android_tv1'], diagA1);

  // TV B no tiene D|android_tv1 en su mapa local, pero tenerlo en base NO debe emitir del
  const packB = pack(P, () => blank(), '', { key: 'D|webos_tv2', val: diagB1 });
  const base = hashes(Object.assign({}, packA.map));
  const dB = diff(base, packB.map, packB.lost);
  assert.equal(dB.del.includes('D|android_tv1'), false, 'Ninguna TV debe borrar el log de otra TV');
  assert.deepEqual(dB.set['D|webos_tv2'], diagB1);

  // merge conserva ambos dispositivos y elige el snapshot más reciente cuando coincide el id
  const merged = merge(
    {},
    { 'D|android_tv1': diagA1, 'D|webos_tv2': diagB1 },
    { 'D|android_tv1': diagA2 },
    {}
  );
  assert.deepEqual(merged['D|android_tv1'], diagA2);
  assert.deepEqual(merged['D|webos_tv2'], diagB1);

  // changes() ignora claves D|* para no disparar refrescos de UI
  assert.deepEqual(changes({}, merged), []);
  assert.deepEqual(changes(merged, {}), []);
});
