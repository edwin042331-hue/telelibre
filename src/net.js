// XHR para webOS 3.x (Chromium 38 sin fetch nativo) y fetch en entornos modernos / Node.js
export function getText(url, timeoutMs) {
  if (typeof XMLHttpRequest === 'undefined' && typeof fetch !== 'undefined') {
    return fetch(url, { signal: AbortSignal.timeout(timeoutMs || 20000) }).then(res => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    });
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.timeout = timeoutMs || 20000;
    xhr.onload = () => {
      // status 0 con contenido ocurre al leer archivos locales en apps empaquetadas.
      if ((xhr.status >= 200 && xhr.status < 300) || (xhr.status === 0 && xhr.responseText)) resolve(xhr.responseText);
      else reject(new Error('HTTP ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('sin conexión'));
    xhr.ontimeout = () => reject(new Error('tiempo agotado'));
    xhr.onabort = () => reject(new Error('cancelado'));
    xhr.send();
  });
}

// ¿Hay internet? Se pregunta a dos sitios que no tienen que ver con el video: basta con que uno conteste.
const PING = ['https://edwin042331-hue.github.io/telelibre/version.json', 'https://connectivitycheck.gstatic.com/generate_204'];

export function isOnline(timeoutMs) {
  if (typeof XMLHttpRequest === 'undefined') return Promise.resolve(true);
  return new Promise(resolve => {
    let left = PING.length;
    let done = false;
    const xhrs = [];
    function answer(ok, winner) {
      if (done) return;
      if (ok) {
        done = true;
        xhrs.forEach(x => { if (x !== winner) { try { x.abort(); } catch (e) { /* ya cerrado */ } } });
        resolve(true);
      } else if (--left === 0) {
        done = true;
        resolve(false);
      }
    }
    PING.forEach(url => {
      const xhr = new XMLHttpRequest();
      xhrs.push(xhr);
      xhr.open('GET', url + '?t=' + Date.now(), true);
      xhr.timeout = timeoutMs || 6000;
      const expect204 = url.indexOf('generate_204') >= 0;
      xhr.onload = () => answer(expect204 ? xhr.status === 204 : (xhr.status >= 200 && xhr.status < 300), xhr);
      xhr.onerror = xhr.ontimeout = xhr.onabort = () => answer(false, xhr);
      try { xhr.send(); } catch (e) { answer(false, xhr); }
    });
  });
}

// Manda y recibe JSON. Va como texto simple: con otro tipo el navegador pregunta antes con OPTIONS (el doble de viajes).
export function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.timeout = timeoutMs || 15000;
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) {
        reject(new Error('HTTP ' + xhr.status));
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
        return;
      }
      if (data && typeof data === 'object' && typeof data.error === 'string') {
        resolve(data);
        return;
      }
      reject(new Error('HTTP ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('sin conexión'));
    xhr.ontimeout = () => reject(new Error('tiempo agotado'));
    xhr.onabort = () => reject(new Error('cancelado'));
    xhr.send(JSON.stringify(body));
  });
}
