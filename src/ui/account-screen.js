// Tu usuario: crearlo, entrar y ver si todo está al día. Con el mismo usuario en cada TV, los perfiles, Mi lista y lo que
// quedó a medias aparecen solos. No pide correo ni teléfono: un nombre y una clave de 6 números. Crearlo pide además el
// código de invitación de la casa (8 números), para que nadie de afuera pueda.
import { h, clear } from './dom.js';
import { focus, getFocused } from './focus.js';
import { icon } from './icons.js';
import { createKeyboard, handlePhysicalKey } from './keyboard.js';
import { createPinPad, paintDots, digitOf } from './pin-screen.js';
import * as sync from '../sync.js';

const PIN = 6;
const CODE = 8;

function isEasy(pin) {
  return /^(\d)\1+$/.test(pin) || '01234567890'.indexOf(pin) >= 0 || '09876543210'.indexOf(pin) >= 0;
}

export function createAccountScreen(app) {
  const title = h('h1', { class: 'screen-title' });
  const hint = h('p', { class: 'hint' });
  const body = h('div', { class: 'account-body' });
  const el = h('section', { class: 'screen account-screen' }, [title, hint, body]);

  // start (sin usuario) · code (código de invitación, al crear) · name · pin · again (repetir la clave) · busy · home
  let step = 'start';
  let mode = 'signup'; // signup · login · change
  let first = '';
  let pin = '';
  let invite = ''; // el código ya revisado: si vuelve atrás, no se pide otra vez

  const nameBox = h('div', { class: 'search-query url-value' });
  const kb = createKeyboard('user', v => {
    const clean = v.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
    if (clean !== v) kb.setValue(clean);
    nameBox.textContent = clean || ' ';
  });
  const dots = h('div', { class: 'pin-dots' });
  const pad = createPinPad(press);

  function button(iconName, label, onEnter, primary) {
    const b = h('div', { class: 'btn focusable' + (primary ? ' primary' : '') }, [icon(iconName), h('span', { text: label })]);
    b._onEnter = onEnter;
    return b;
  }

  function put(nextStep, titleText, hintText, nodes) {
    step = nextStep;
    title.textContent = titleText;
    hint.textContent = hintText;
    clear(body);
    nodes.forEach(n => body.appendChild(n));
    if (el.classList.contains('active')) focus(body.querySelector('.focusable'));
  }

  function actions(list) {
    return [h('div', { class: 'actions' }, list)];
  }

  function showStart() {
    put('start', 'Tu usuario en todas las TVs',
      'Créalo una sola vez con el código de invitación de la casa y entra con él en cada televisor: tus perfiles, Mi lista y lo que dejaste a medias te siguen. No pide correo ni teléfono.',
      actions([
        button('plus', 'Crear mi usuario', () => { mode = 'signup'; if (invite) showName(); else showCode(); }, true),
        button('check', 'Ya tengo usuario', () => { mode = 'login'; showName(); })
      ]));
  }

  function showCode() {
    pin = '';
    paintDots(dots, 0, CODE);
    put('code', 'Código de invitación', 'Son 8 números: te lo da quien maneja TeleLibre en la casa. Sirven los números del control.', [dots, pad]);
  }

  function afterCode() {
    const typed = pin;
    showBusy();
    sync.checkInvite(typed).then(() => { invite = typed; showName(); }, err => {
      app.toast(err.message, 5000);
      if (err.code === 'invite' || !err.code) showCode(); else showStart();
    });
  }

  function showName() {
    nameBox.textContent = kb.getValue() || ' ';
    put('name', mode === 'signup' ? 'Elige tu usuario' : 'Escribe tu usuario',
      'Solo letras y números, de 3 a 20. Lo vas a escribir una vez en cada TV.',
      [nameBox, kb.el].concat(actions([button('check', 'Continuar', afterName, true)])));
  }

  function afterName() {
    if (kb.getValue().length < 3) { app.toast('El usuario lleva al menos 3 letras o números'); return; }
    showPin();
  }

  function showPin() {
    first = '';
    pin = '';
    paintDots(dots, 0, PIN);
    put('pin', mode === 'login' ? 'Escribe tu clave' : mode === 'change' ? 'Clave nueva de 6 números' : 'Crea una clave de 6 números',
      mode === 'login' ? 'Usuario: ' + kb.getValue() : 'Apúntala: con ella entras en tus otras TVs. Sirven los números del control.',
      [dots, pad]);
  }

  function press(k) {
    if (step !== 'pin' && step !== 'again' && step !== 'code') return;
    const size = step === 'code' ? CODE : PIN;
    if (k === 'del') pin = pin.slice(0, -1);
    else if (k === 'ok') { if (pin.length < size) { app.toast(step === 'code' ? 'El código tiene 8 números' : 'La clave tiene 6 números'); return; } }
    else if (pin.length < size) pin += k;
    paintDots(dots, pin.length, size);
    if (pin.length === size) { if (step === 'code') afterCode(); else afterPin(); }
  }

  function afterPin() {
    if (mode === 'login') { send(); return; }
    if (step === 'pin') {
      if (isEasy(pin)) { app.toast('Esa clave es muy fácil de adivinar: prueba con otra', 4000); showPin(); return; }
      first = pin;
      pin = '';
      paintDots(dots, 0, PIN);
      put('again', 'Repite la clave', 'Para estar seguros de que quedó bien.', [dots, pad]);
      return;
    }
    if (pin !== first) { app.toast('No coinciden, empieza de nuevo'); showPin(); return; }
    send();
  }

  function showBusy() {
    put('busy', 'Un momento…', 'Conectando con tu usuario.', [h('div', { class: 'spinner' })]);
  }

  function send() {
    const typed = pin;
    const asked = mode;
    showBusy();
    if (asked === 'change') {
      sync.changePin(typed).then(() => {
        showHome();
        app.toast('Clave cambiada · en las demás TVs hay que entrar de nuevo', 5000);
      }, fail);
      return;
    }
    sync.open(asked, kb.getValue(), typed, asked === 'signup' ? invite : undefined).then(session => {
      if (asked === 'signup' || !sync.hasLocalData()) { enter(session, asked === 'signup'); return; }
      let chosen = false;
      app.menu.open({
        title: '¿Qué hacemos con lo que ya hay en esta TV?',
        subtitle: 'Tiene perfiles, Mi lista o cosas a medias.',
        items: [
          { label: 'Juntarlo con mi usuario', icon: 'plus', action: () => { chosen = true; enter(session, true); } },
          { label: 'Quitarlo y dejar solo lo de mi usuario', icon: 'restart', action: () => { chosen = true; enter(session, false); } }
        ],
        onClose: () => setTimeout(() => { if (!chosen) showStart(); }, 0)
      });
    }, fail);
  }

  function enter(session, keepLocal) {
    showBusy();
    sync.start(session, keepLocal);
    kb.setValue('');
    first = pin = invite = '';
    app.onSignedIn();
    app.toast(mode === 'signup' ? 'Listo: entra con «' + session.user + '» en tus otras TVs' : 'Listo: esta TV ya está al día con «' + session.user + '»', 5000);
  }

  function fail(err) {
    app.toast(err.message, 5000);
    if (mode === 'change') { if (sync.username()) showHome(); else showStart(); }
    else if (err.code === 'invite') { invite = ''; showCode(); }
    else if (err.code === 'taken') showName();
    else if (err.code === 'login' || !err.code) showPin();
    else showStart();
  }

  function showHome() {
    put('home', 'Usuario: ' + sync.username(), sync.statusText(), actions([
      button('restart', 'Sincronizar ahora', () => {
        hint.textContent = 'Sincronizando…';
        sync.syncNow().then(() => { if (step === 'home') hint.textContent = sync.statusText(); });
      }, true),
      button('gear', 'Cambiar la clave', () => { mode = 'change'; showPin(); }),
      button('check', 'Salir en esta TV', askSignOut),
      button('clock', 'Borrar mi usuario', askErase)
    ]).concat(h('p', { class: 'hint', text: 'En tus otras TVs: Ajustes → Tu usuario → Ya tengo usuario.' })));
  }

  function askSignOut() {
    app.menu.open({
      title: '¿Salir de tu usuario en esta TV?',
      subtitle: 'Lo que ya está en esta TV se queda, pero deja de seguirte a las demás.',
      items: [
        { label: 'No, dejarlo así', icon: 'check' },
        { label: 'Sí, salir', icon: 'restart', action: () => { sync.signOut(); showStart(); app.toast('Saliste de tu usuario en esta TV'); } }
      ]
    });
  }

  function askErase() {
    app.menu.open({
      title: '¿Borrar tu usuario?',
      subtitle: 'Se borra de internet y se cierra en todas tus TVs. Lo guardado en cada TV se queda.',
      items: [
        { label: 'No, dejarlo', icon: 'check' },
        { label: 'Sí, borrarlo', icon: 'restart', action: () => {
          showBusy();
          sync.erase().then(() => { showStart(); app.toast('Usuario borrado'); }, err => { app.toast(err.message, 5000); if (sync.username()) showHome(); else showStart(); });
        } }
      ]
    });
  }

  return {
    name: 'account',
    el,
    lastFocus: null,
    // params.mode: 'signup' o 'login' para ir directo (desde la invitación del inicio).
    mount(params) {
      kb.setValue('');
      invite = '';
      if (sync.username()) showHome();
      else if (params.mode) { mode = params.mode; if (mode === 'signup') showCode(); else showName(); }
      else showStart();
    },
    // Un repintado de fondo no debe mover el foco ni borrar lo que se está escribiendo.
    refresh() {
      if (step === 'home' && !sync.username()) showStart();
      else if (step === 'home') hint.textContent = sync.statusText();
    },
    firstFocus() {
      const f = getFocused();
      return f && body.contains(f) ? f : body.querySelector('.focusable');
    },
    onRawKey(e) {
      if (step === 'name') return handlePhysicalKey(e, kb);
      if (step !== 'pin' && step !== 'again' && step !== 'code') return false;
      const d = e.keyCode === 8 && pin ? 'del' : digitOf(e);
      if (d === null) return false;
      press(d);
      return true;
    },
    onAction(action) {
      if (step === 'busy') return true;
      if (action !== 'back') return false;
      if (step === 'name' || step === 'code') showStart();
      else if (step === 'pin') { if (mode === 'change') showHome(); else showName(); }
      else if (step === 'again') showPin();
      else return false;
      return true;
    }
  };
}
