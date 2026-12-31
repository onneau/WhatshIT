/* Players for an iPhone or iPad (and VLC from a browser on Android). Safari cannot play every format that an IPTV provider sends (MKV, for example), but the apps VLC and Infuse can,
 * and both can be opened with a link that carries the address of the stream (x-callback-url):
 *   vlc-x-callback://x-callback-url/stream?url=<address>     (VLC for iOS and iPadOS)
 *   infuse://x-callback-url/play?url=<address>               (Infuse)
 * The address is the one of this server, with the signature that every stream address has (src/iptv.js). Nothing is stored anywhere. */
(function () {
  // iPhone and iPod say so in the user agent; an iPad with the default settings pretends to be a Mac, but a Mac has no touch screen.
  function isIos(nav) {
    const n = nav || window.navigator || {};
    if (/iPhone|iPad|iPod/.test(String(n.userAgent || ''))) return true;
    return n.platform === 'MacIntel' && Number(n.maxTouchPoints) > 1;
  }
  // [{ name, href }] for a stream address (an absolute address).
  function links(address) {
    const url = encodeURIComponent(String(address));
    return [
      { name: 'VLC', href: `vlc-x-callback://x-callback-url/stream?url=${url}` },
      { name: 'Infuse', href: `infuse://x-callback-url/play?url=${url}` },
    ];
  }
  // Android in a browser: Chrome starts an app from an "intent" address. VLC takes a stream that is given to it like this, and starts at the
  // given position (ms) if it knows that extra. Without VLC on the phone Chrome offers it in the Play Store. null if it is not an http(s) address.
  function vlcIntent(address, o) {
    let u;
    try {
      u = new URL(String(address));
    } catch {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const ms = Math.round(Number(o && o.position) || 0);
    const title = o && o.title ? String(o.title).slice(0, 120) : '';
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.slice(0, -1)};type=video/*;package=org.videolan.vlc;`
      + `${ms > 0 ? `l.position=${ms};` : ''}${title ? `S.title=${encodeURIComponent(title)};` : ''}end`;
  }
  window.Players = { isIos, links, vlcIntent };
})();
