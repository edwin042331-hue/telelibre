import test from 'node:test';
import assert from 'node:assert/strict';

// localStorage con cuota, como en una TV (aquí 2,000 caracteres).
const QUOTA = 2000;
const mem = new Map();
const used = () => [...mem].reduce((n, [k, v]) => n + k.length + v.length, 0);
globalThis.localStorage = {
  get length() { return mem.size; },
  key: i => [...mem.keys()][i],
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem(k, v) {
    const prev = mem.has(k) ? k.length + mem.get(k).length : 0;
    if (used() - prev + k.length + v.length > QUOTA) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
    mem.set(k, String(v));
  },
  removeItem: k => { mem.delete(k); }
};

const { save, load, storageUsage, useProfile, saveProgress, saveHeartbeat, clearProgress, advanceSeriesProgress, getProgress, saveSettings, watchUserData } = await import('../src/store.js');

test('con la memoria llena, Mi lista y el progreso desplazan a las cachés (nunca al revés)', () => {
  assert.equal(save('cache:grande', 'x'.repeat(1200)), true);
  assert.equal(save('cache:chica', 'y'.repeat(500)), true);
  // Una caché nueva que no cabe simplemente no se guarda: no borra nada.
  assert.equal(save('cache:otra', 'z'.repeat(900)), false);
  assert.equal(load('cache:grande', null).length, 1200);
  // Un dato del usuario sí libera espacio, empezando por la caché más grande.
  assert.equal(save('favorites', [{ key: 'a', name: 'x'.repeat(700) }]), true);
  assert.equal(load('cache:grande', null), null);
  assert.equal(load('cache:chica', null).length, 500);
  assert.equal(load('favorites', [])[0].key, 'a');
  assert.ok(storageUsage().total > 0);
});

test('v1.17.7: saveProgress (>95%), clearProgress y advanceSeriesProgress limpian heartbeat beat', () => {
  // Limpia cachés previas de la prueba anterior para respetar cuota sintética de 2000 chars
  save('cache:chica', '');
  save('favorites', []);
  useProfile('p1');
  const m = { type: 'movie', key: 'bm1', name: 'P1', poster: 'p.jpg' };
  saveProgress(m, 100, 1000);
  saveHeartbeat(m, 250, 1000);
  assert.equal(load('u:p1:beat', null).k, 'bm1');

  // Al superar >95%, beat debe desaparecer para que readUser() no resucite progreso ya terminado
  saveProgress(m, 960, 1000);
  assert.equal(load('u:p1:beat', null), null);

  // Al limpiar manualmente un progreso, beat también se borra
  saveProgress(m, 300, 1000);
  saveHeartbeat(m, 340, 1000);
  clearProgress('bm1');
  assert.equal(load('u:p1:beat', null), null);
  assert.equal(getProgress('bm1'), null);

  // Al avanzar al siguiente episodio, beat del episodio previo se elimina
  const ep1 = { type: 'episode', key: 'e1', seriesKey: 's1', seriesName: 'S', season: 1, number: 1, title: 'E1' };
  const ep2 = { type: 'episode', key: 'e2', seriesKey: 's1', seriesName: 'S', season: 1, number: 2, title: 'E2' };
  saveProgress(ep1, 200, 1000);
  saveHeartbeat(ep1, 450, 1000);
  advanceSeriesProgress(ep1, ep2);
  assert.equal(load('u:p1:beat', null), null);
});

test('v1.17.8: diag/trace en CACHE_RE, evicción >12 claves, watcher de settings y diag corrupto', async () => {
  // Simula telelibre:diag corrupto (no-array) antes de importar diag.js
  globalThis.localStorage.setItem('telelibre:diag', '{"corrupto":true}');
  const { recordError, recentErrors } = await import('../src/diag.js');
  assert.deepEqual(recentErrors(), []);
  recordError('fallo controlado', 'test');
  assert.equal(recentErrors()[0].m, 'fallo controlado');

  //diag/trace no deben expulsar cache:* cuando no caben, y sí se desalojan al guardar datos del usuario
  save('favorites', []);
  save('u:p1:progress', {});
  save('cache:ch', 'x'.repeat(1300));
  assert.equal(save('trace', [{ m: 'y'.repeat(800) }]), false, 'Log trace no debe borrar cache:ch cuando no hay espacio');
  assert.equal(load('cache:ch', null).length, 1300);

  // Más de 12 cachés chicas (~15 claves) deben ser desalojadas hasta que quepa el favorito del usuario
  save('cache:ch', '');
  save('diag', []);
  for (let i = 0; i < 15; i++) {
    assert.equal(save('cache:m' + (i < 10 ? '0' + i : i), 'a'.repeat(88)), true);
  }
  assert.equal(save('favorites', [{ key: 'fav1', name: 'F'.repeat(1350) }]), true, 'Debe iterar más de 12 desalojos');
  assert.equal(load('favorites', [])[0].key, 'fav1');

  // saveSettings(true) notifica a sync watcher
  let watchedName = '';
  watchUserData(name => { watchedName = name; });
  saveSettings();
  assert.equal(watchedName, '');
  saveSettings(true);
  assert.equal(watchedName, 'settings');
  watchUserData(null);
});
