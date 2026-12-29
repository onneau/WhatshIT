import { t } from './i18n.js';
// Back to the app after "Stop" in Kodi.
//
// If Kodi is on the same TV as the Android app, you stay stuck in Kodi's menu after Stop. Android does not let an app come to the front
// just like that, but when Kodi quits itself, Android shows the app you started Kodi from again: this app, on the same movie or episode.
//
// That is why, after something is started on Kodi (only if the TV app asked for it), the app now and then checks whether Kodi is still
// playing. When it stops:
//  1. we close the IPTV provider streams that Kodi still had open (so that you do not keep a connection at the provider busy);
//  2. we quit Kodi, unless that is turned off (KODI_QUIT_ON_STOP=0).
// At most one of these is running at any time. If Kodi does not start playing within two minutes, we stop without doing anything.

// kodis: the connections of all Kodi's by id ('kodi', 'kodi2', ...); start(id) watches one of them.
export function createKodiWatch({ kodis, onStopped = () => {}, quit = () => true, pollMs = 2000, startWaitMs = 120000, maxMs = 8 * 3600000, emptyPolls = 2, log = () => {} }) {
  let current = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function run(w) {
    const kodi = kodis[w.id];
    const t0 = Date.now();
    let seen = false;
    let empty = 0;
    while (!w.cancelled) {
      await sleep(pollMs);
      if (w.cancelled) return;
      if (Date.now() - t0 > (seen ? maxMs : startWaitMs)) return; // nothing happened (or a very long movie): stop watching
      let players;
      try {
        players = await kodi.activePlayers();
      } catch {
        continue; // Kodi is still starting, or is briefly unreachable
      }
      if (players.length) {
        seen = true;
        empty = 0;
      } else if (seen && ++empty >= emptyPolls) {
        break;
      }
    }
    if (w.cancelled) return;
    if (current === w) current = null;
    try {
      onStopped(w.id);
    } catch (e) {
      log(t('Cutting off streams after Stop in Kodi failed: {message}', { message: e.message }));
    }
    if (quit(w.id)) {
      try {
        await kodi.quit();
      } catch (e) {
        log(t('Closing Kodi after Stop failed: {message}', { message: e.message }));
      }
    }
  }

  return {
    // Starts watching. An earlier watch is replaced (then you have started something new).
    start(id = 'kodi') {
      if (!kodis[id]) return;
      if (current) current.cancelled = true;
      const w = { cancelled: false, id };
      current = w;
      run(w).catch(() => {}).finally(() => {
        if (current === w) current = null;
      });
    },
    stop() {
      if (current) current.cancelled = true;
      current = null;
    },
    get active() {
      return !!current;
    },
  };
}
