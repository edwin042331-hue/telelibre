// Servidor de usuarios: crear, entrar, sincronizar y que nadie pueda adivinar claves ni pisar lo de otra TV.
import test from 'node:test';
import assert from 'node:assert/strict';

const { createHandler, memoryStore, easyPin } = await import('../cuentas/cuentas.mjs');

function server() {
  const clock = { t: 1000000 };
  const store = memoryStore();
  const handle = createHandler(store, () => clock.t);
  const call = async (body, ip) => {
    const res = await handle(new Request('https://x/api', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), ip || '1.1.1.1');
    return Object.assign({ status: res.status }, await res.json());
  };
  return { call, clock, store, handle };
}

test('usuario: crear, no repetir, entrar y entrar mal', async () => {
  const { call, store } = server();
  const a = await call({ op: 'signup', user: 'Familia', pin: '204816' });
  assert.equal(a.status, 200);
  assert.ok(a.token.length > 40);
  // La clave y la sesión nunca quedan guardadas tal cual.
  const saved = [...store.map.values()].map(e => e.text).join();
  assert.ok(saved.indexOf('204816') < 0 && saved.indexOf(a.token) < 0);
  assert.equal((await call({ op: 'signup', user: 'familia', pin: '204817' })).error, 'taken');
  assert.equal((await call({ op: 'login', user: 'familia', pin: '204817' })).error, 'login');
  assert.equal((await call({ op: 'login', user: 'nadie', pin: '204817' })).error, 'login');
  const b = await call({ op: 'login', user: 'familia', pin: '204816' });
  assert.ok(b.token && b.token !== a.token);
});

test('usuario: datos inválidos se rechazan sin romper nada', async () => {
  const { call, handle } = server();
  assert.equal((await call('{')).error, 'request');
  assert.equal((await call('null')).error, 'request');
  assert.equal((await call({ op: 'constructor', user: 'familia' })).error, 'request');
  assert.equal((await call({ op: 'signup', user: 'a b', pin: '204816' })).error, 'request');
  assert.equal((await call({ op: 'signup', user: 'familia', pin: '2048' })).error, 'pin');
  assert.equal((await call({ op: 'signup', user: 'familia', pin: '123456' })).error, 'easy');
  assert.equal(easyPin('777777') && easyPin('654321') && easyPin('345678'), true);
  assert.equal(easyPin('204816'), false);
  assert.equal((await handle(new Request('https://x/api'), '')).status, 405);
  assert.equal((await handle(new Request('https://x/api', { method: 'OPTIONS' }), '')).status, 204);
});

test('usuario: 8 claves malas bloquean 15 minutos (a las TVs que ya entraron no)', async () => {
  const { call, clock } = server();
  const a = await call({ op: 'signup', user: 'familia', pin: '204816' });
  for (let i = 0; i < 8; i++) assert.equal((await call({ op: 'login', user: 'familia', pin: '99999' + i })).error, 'login');
  assert.equal((await call({ op: 'login', user: 'familia', pin: '204816' })).error, 'locked');
  assert.equal((await call({ op: 'sync', user: 'familia', token: a.token, rev: 0 })).rev, 0);
  clock.t += 15 * 60 * 1000;
  assert.ok((await call({ op: 'login', user: 'familia', pin: '204816' })).token);
});

test('usuario: pocas altas por conexión al día', async () => {
  const { call, clock } = server();
  for (let i = 0; i < 5; i++) assert.equal((await call({ op: 'signup', user: 'casa' + i, pin: '204816' })).status, 200);
  assert.equal((await call({ op: 'signup', user: 'casa6', pin: '204816' })).error, 'slow');
  assert.equal((await call({ op: 'signup', user: 'casa6', pin: '204816' }, '2.2.2.2')).status, 200);
  clock.t += 25 * 60 * 60 * 1000;
  assert.equal((await call({ op: 'signup', user: 'casa7', pin: '204816' })).status, 200);
});

test('sincronizar: cada TV sube lo suyo; si va atrasada recibe todo y no pisa nada', async () => {
  const { call } = server();
  const tv1 = await call({ op: 'signup', user: 'familia', pin: '204816' });
  const tv2 = await call({ op: 'login', user: 'familia', pin: '204816' });
  const s = (tv, body) => call(Object.assign({ op: 'sync', user: 'familia', token: tv.token }, body));
  assert.deepEqual(await s(tv1, { rev: 0, set: { 'P|p1': { name: 'Principal' }, 'p1|p|x': { t: 100 } } }), { status: 200, rev: 1 });
  // La TV 2 todavía va en la 0.
  const late = await s(tv2, { rev: 0, set: { 'p1|p|x': { t: 5 } } });
  assert.equal(late.stale, true);
  assert.equal(late.doc['p1|p|x'].t, 100);
  assert.equal((await s(tv2, { rev: 1, set: { 'p1|p|y': { t: 7 } }, del: ['p1|p|x'] })).rev, 2);
  const now = await s(tv1, { rev: 1 });
  assert.deepEqual(Object.keys(now.doc).sort(), ['P|p1', 'p1|p|y']);
  assert.deepEqual(await s(tv1, { rev: 2 }), { status: 200, rev: 2 });
  assert.equal((await s(tv1, { rev: 2, set: { __proto__x: 1 } })).error, 'data');
  assert.equal((await s(tv1, { rev: 2, set: { 'p1|f|z': 'x'.repeat(1100000) } })).error, 'big');
});

test('sincronizar: dos TVs al mismo tiempo no se pierden cambios', async () => {
  const { call } = server();
  const tv = await call({ op: 'signup', user: 'familia', pin: '204816' });
  const push = async k => {
    let rev = 0;
    for (;;) {
      const r = await call({ op: 'sync', user: 'familia', token: tv.token, rev, set: { ['p1|p|' + k]: 1 } });
      if (!r.stale) return r;
      rev = r.rev;
    }
  };
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map(push));
  const end = await call({ op: 'sync', user: 'familia', token: tv.token, rev: -1 });
  assert.equal(Object.keys(end.doc).length, 5);
});

test('usuario: cambiar la clave saca a las demás TVs; salir y borrar solo con sesión', async () => {
  const { call } = server();
  const tv1 = await call({ op: 'signup', user: 'familia', pin: '204816' });
  const tv2 = await call({ op: 'login', user: 'familia', pin: '204816' });
  assert.equal((await call({ op: 'pin', user: 'familia', token: 'x', pin: '135790' })).error, 'off');
  assert.equal((await call({ op: 'pin', user: 'familia', token: tv1.token, pin: '135790' })).ok, true);
  assert.equal((await call({ op: 'sync', user: 'familia', token: tv2.token, rev: 0 })).error, 'off');
  assert.equal((await call({ op: 'login', user: 'familia', pin: '204816' })).error, 'login');
  assert.equal((await call({ op: 'erase', user: 'familia', token: tv2.token })).error, 'off');
  assert.equal((await call({ op: 'logout', user: 'familia', token: tv1.token })).ok, true);
  assert.equal((await call({ op: 'sync', user: 'familia', token: tv1.token, rev: 0 })).error, 'off');
  const again = await call({ op: 'login', user: 'familia', pin: '135790' });
  assert.equal((await call({ op: 'erase', user: 'familia', token: again.token })).ok, true);
  assert.equal((await call({ op: 'login', user: 'familia', pin: '135790' })).error, 'login');
});
