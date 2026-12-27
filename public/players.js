/* Players for an iPhone or iPad. Safari cannot play every format that an IPTV provider sends (MKV, for example), but the apps VLC and Infuse can,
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
  window.Players = { isIos, links };
})();
