/* Players for an iPhone or iPad (and VLC from a browser on Android). Safari cannot play every format that an IPTV provider sends (MKV, for example), but the app VLC can,
 * and it can be opened with a link that carries the address of the stream (x-callback-url):
 *   vlc-x-callback://x-callback-url/stream?url=<address>     (VLC for iOS and iPadOS)
 * The address is the one of this server, with the signature that every stream address has (src/iptv.js). Nothing is stored anywhere. */
(function () {
  // iPhone and iPod say so in the user agent; an iPad with the default settings pretends to be a Mac, but a Mac has no touch screen.
  function isIos(nav) {
    const n = nav || window.navigator || {};
    if (/iPhone|iPad|iPod/.test(String(n.userAgent || ''))) return true;
    return n.platform === 'MacIntel' && Number(n.maxTouchPoints) > 1;
  }
  // [{ name, href }] for a stream address (an absolute address). back = the address of the page that we want to return to: VLC goes there
  // straight away when the player is closed (x-success; x-error for a stream that does not play), instead of staying in its own main menu.
  // Only an http(s) address is taken; without it the link is as before.
  function links(address, back) {
    const url = encodeURIComponent(String(address));
    let again = '';
    try {
      const b = new URL(String(back));
      if (b.protocol === 'http:' || b.protocol === 'https:') again = `&x-success=${encodeURIComponent(b.href)}&x-error=${encodeURIComponent(b.href)}`;
    } catch { /* no address to return to */ }
    return [
      { name: 'VLC', href: `vlc-x-callback://x-callback-url/stream?url=${url}${again}` },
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
