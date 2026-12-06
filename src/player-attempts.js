// Orden de intentos del reproductor: distingue archivos directos, HLS ofuscados (.woff / Vidara) y TV vs web.

export function isHlsUrl(url) {
  return !/\.(mp4|m4v|webm|mkv|mov|mp3|aac|ogg)(\?|$)/i.test(url);
}

export function attemptsFor(urls, opts) {
  const out = [];
  const tv = opts && opts.isTV !== undefined ? !!opts.isTV : false;
  const preferHls = !!(opts && opts.preferHls);
  (urls || []).forEach(url => {
    if (!url) return;
    if (!isHlsUrl(url)) {
      out.push({ url, engine: 'native' });
      return;
    }
    const forceHls = preferHls ||
      url.indexOf('97bf1') >= 0 ||
      url.indexOf('s1q2105') >= 0 ||
      url.indexOf('virelios') >= 0 ||
      url.indexOf('streamix') >= 0 ||
      url.indexOf('.woff') >= 0 ||
      url.indexOf('vidara') >= 0 ||
      /\/hls2?\/[A-Za-z0-9_-]+\/master\.m3u8\?token=/i.test(url);
    if (forceHls || !tv) {
      out.push({ url, engine: 'hls' }, { url, engine: 'native' });
    } else {
      out.push({ url, engine: 'native' }, { url, engine: 'hls' });
    }
  });
  return out;
}
