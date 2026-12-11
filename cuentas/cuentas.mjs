// Usuarios de TeleLibre: un documento por usuario con lo mismo que la TV ya guarda en local (perfiles, Mi lista y por
// dónde va cada película). El servidor no interpreta ese contenido: la TV decide qué sube y cómo se junta.
//
// Nada de datos personales: solo un usuario y una clave de 6 números (guardada con scrypt, nunca como se escribió).
// Crear un usuario pide además el código de invitación de la casa (8 números): vive en Netlify, nunca en el repo, y probar
// códigos al azar no sirve. Así nadie de afuera puede crear usuarios ni gastar el servidor.
//
// store es el almacén: { get(clave) -> { value, tag } | null, put(clave, valor, tag) -> bool, del(clave), count(prefijo) }
//   put con tag null: solo si no existe · con un tag: solo si nadie lo cambió desde que se leyó · sin tag: siempre.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const MAX_BODY = 1024 * 1024;
const MAX_DOC = 1024 * 1024;
const MAX_USERS = 50;
const MAX_SESSIONS = 20;
const SIGNUPS_PER_DAY = 5; // por conexión a internet
const TRIES = 8;
const LOCK_MS = 15 * 60 * 1000;
const INVITE_FAILS = 10; // códigos malos por conexión al día
const INVITE_FAILS_ALL = 60; // y entre todas las conexiones: pasado eso, ese día nadie crea usuarios
const DAY_MS = 24 * 60 * 60 * 1000;

const USER_RE = /^[a-z0-9]{3,20}$/;
const PIN_RE = /^\d{6}$/;
const INVITE_RE = /^\d{8}$/;
const KEY_RE = /^[a-z0-9]{1,24}\|[^\u0000]{1,400}$/i;

const STATUS = { off: 401, login: 401, invite: 403, taken: 409, busy: 409, big: 413, locked: 429, slow: 429, tries: 429, full: 507, server: 500 };

const sha = text => createHash('sha256').update(text).digest('hex');
const pinHash = (pin, salt) => scryptSync(pin, salt, 32).toString('hex');
const sameHash = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

// Claves que cualquiera probaría primero: 000000, 123456, 654321…
export function easyPin(pin) {
  return /^(\d)\1+$/.test(pin) || '01234567890'.indexOf(pin) >= 0 || '09876543210'.indexOf(pin) >= 0;
}

function reply(status, body) {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type'
    }
  });
}

// opts.invite: el código de invitación (sin él no se aceptan usuarios nuevos) · opts.clock: el reloj, para las pruebas.
export function createHandler(store, opts) {
  const now = (opts && opts.clock) || Date.now;
  const code = String((opts && opts.invite) || '').trim();
  const invite = INVITE_RE.test(code) ? code : '';

  // Lee, cambia y guarda; si otra TV guardó en el medio, vuelve a empezar con lo nuevo.
  async function edit(user, change) {
    for (let i = 0; i < 6; i++) {
      const cur = await store.get('u/' + user);
      const r = cur ? change(cur.value) : { error: 'off' };
      if (r.error || r.unchanged) return r.error ? { error: r.error } : r.unchanged;
      if (await store.put('u/' + user, cur.value, cur.tag)) return r;
    }
    return { error: 'busy' };
  }

  function hasSession(account, token) {
    return typeof token === 'string' && token.length > 30 && account.sessions.indexOf(sha(token)) >= 0;
  }

  // null si es el código de la casa. Los malos se cuentan por conexión y entre todas: pasado el tope, ese día no se
  // acepta ninguno (ni el bueno), así que probar al azar, aunque sea desde muchas conexiones, no llega a nada.
  async function wrongInvite(typed, ip) {
    const text = String(typed || '');
    if (!INVITE_RE.test(text)) return { error: 'invite' };
    const mark = 'iv/' + sha('telelibre:' + ip).slice(0, 24);
    const day = r => r && now() - r.value.t < DAY_MS ? r.value : { n: 0, t: now() };
    const mine = day(await store.get(mark));
    const all = day(await store.get('iv/all'));
    if (mine.n >= INVITE_FAILS || all.n >= INVITE_FAILS_ALL) return { error: 'tries' };
    if (sameHash(sha(text), sha(invite))) return null;
    await store.put(mark, { n: mine.n + 1, t: mine.t });
    await store.put('iv/all', { n: all.n + 1, t: all.t });
    return { error: 'invite' };
  }

  const ops = {
    // La TV pregunta si el código sirve antes de pedir el usuario y la clave.
    async invite(user, b, ip) {
      if (!invite || await store.count('u/') >= MAX_USERS) return { error: 'full' };
      return await wrongInvite(b.invite, ip) || { ok: true };
    },

    async signup(user, b, ip) {
      if (!invite) return { error: 'full' };
      const bad = await wrongInvite(b.invite, ip);
      if (bad) return bad;
      if (!PIN_RE.test(b.pin)) return { error: 'pin' };
      if (easyPin(b.pin)) return { error: 'easy' };
      const mark = 'ip/' + sha('telelibre:' + ip).slice(0, 24);
      const seen = await store.get(mark);
      const day = seen && now() - seen.value.t < DAY_MS ? seen.value : { n: 0, t: now() };
      if (day.n >= SIGNUPS_PER_DAY) return { error: 'slow' };
      if (await store.count('u/') >= MAX_USERS) return { error: 'full' };
      const token = randomBytes(32).toString('base64url');
      const salt = randomBytes(16).toString('hex');
      const account = { salt, hash: pinHash(b.pin, salt), sessions: [sha(token)], rev: 0, doc: {}, made: now() };
      if (!await store.put('u/' + user, account, null)) return { error: 'taken' };
      await store.put(mark, { n: day.n + 1, t: day.t });
      return { token, rev: 0, doc: {} };
    },

    async login(user, b) {
      if (!PIN_RE.test(b.pin)) return { error: 'pin' };
      const lock = await store.get('l/' + user);
      const fails = lock && now() - lock.value.t < LOCK_MS ? lock.value.n : 0;
      if (fails >= TRIES) return { error: 'locked' };
      const cur = await store.get('u/' + user);
      const hash = pinHash(b.pin, cur ? cur.value.salt : 'nadie');
      if (!cur || !sameHash(hash, cur.value.hash)) {
        if (cur) await store.put('l/' + user, { n: fails + 1, t: now() });
        return { error: 'login' };
      }
      if (lock) await store.del('l/' + user);
      const token = randomBytes(32).toString('base64url');
      return edit(user, a => {
        a.sessions = [sha(token)].concat(a.sessions).slice(0, MAX_SESSIONS);
        return { token, rev: a.rev, doc: a.doc };
      });
    },

    // La TV dice en qué versión va (rev) y qué cambió en ella. Si otra TV ya subió algo más nuevo, aquí no se toca nada:
    // se le devuelve todo para que lo junte con lo suyo y vuelva a intentarlo.
    sync(user, b) {
      const set = b.set && typeof b.set === 'object' && !Array.isArray(b.set) ? b.set : {};
      const del = Array.isArray(b.del) ? b.del : [];
      const keys = Object.keys(set);
      if (!keys.every(k => KEY_RE.test(k))) return { error: 'data' };
      return edit(user, a => {
        if (!hasSession(a, b.token)) return { error: 'off' };
        if (b.rev !== a.rev) return { unchanged: { rev: a.rev, stale: true, doc: a.doc } };
        if (!keys.length && !del.length) return { unchanged: { rev: a.rev } };
        keys.forEach(k => { a.doc[k] = set[k]; });
        del.forEach(k => { if (typeof k === 'string') delete a.doc[k]; });
        if (JSON.stringify(a.doc).length > MAX_DOC) return { error: 'big' };
        a.rev++;
        return { rev: a.rev };
      });
    },

    // Cambiar la clave cierra la sesión en las demás TVs: es lo que se quiere cuando alguien más la supo.
    pin(user, b) {
      if (!PIN_RE.test(b.pin)) return { error: 'pin' };
      if (easyPin(b.pin)) return { error: 'easy' };
      return edit(user, a => {
        if (!hasSession(a, b.token)) return { error: 'off' };
        a.salt = randomBytes(16).toString('hex');
        a.hash = pinHash(b.pin, a.salt);
        a.sessions = [sha(b.token)];
        return { ok: true };
      });
    },

    logout(user, b) {
      return edit(user, a => {
        if (!hasSession(a, b.token)) return { error: 'off' };
        a.sessions = a.sessions.filter(s => s !== sha(b.token));
        return { ok: true };
      });
    },

    async erase(user, b) {
      const cur = await store.get('u/' + user);
      if (!cur || !hasSession(cur.value, b.token)) return { error: 'off' };
      await store.del('u/' + user);
      return { ok: true };
    }
  };

  return async function handle(request, ip) {
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST') return reply(405, { error: 'method' });
    const text = await request.text();
    if (text.length > MAX_BODY) return reply(413, { error: 'big' });
    let b = null;
    try { b = JSON.parse(text); } catch (e) { /* se contesta abajo */ }
    const user = b && String(b.user || '').toLowerCase();
    if (!b || !Object.hasOwn(ops, b.op) || (b.op !== 'invite' && !USER_RE.test(user))) return reply(400, { error: 'request' });
    try {
      const r = await ops[b.op](user, b, String(ip || ''));
      return reply(r.error ? STATUS[r.error] || 400 : 200, r);
    } catch (e) {
      console.error('cuentas', b.op, e && e.message);
      return reply(500, { error: 'server' });
    }
  };
}

// Almacén en memoria: para las pruebas y para probar la app en la PC.
export function memoryStore() {
  const map = new Map();
  let n = 0;
  return {
    map,
    async get(key) {
      const e = map.get(key);
      return e ? { value: JSON.parse(e.text), tag: e.tag } : null;
    },
    async put(key, value, tag) {
      const e = map.get(key);
      if (tag === null ? e : tag !== undefined && (!e || e.tag !== tag)) return false;
      map.set(key, { text: JSON.stringify(value), tag: 't' + ++n });
      return true;
    },
    async del(key) { map.delete(key); },
    async count(prefix) { return [...map.keys()].filter(k => k.startsWith(prefix)).length; }
  };
}
