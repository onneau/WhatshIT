// What players do with a video that passes through the app (IPTV, a file of the file server): when it was opened, when it stopped and how far
// it was read. live = the streams that are running now: { res, src, key, since, start, sent, total, cut }.

const HOUR = 3600e3;

export function createActivity(live = new Set(), STALE = 12 * HOUR) {
  // What happened with each title lately, per source: when it was first opened, when the last stream of it closed and whether the
  // provider cut it (nobody reading for two minutes, for example while paused) or the player closed it. Whoever asks afterwards
  // whether something was watched to the end (iptvwatch.js) reads it here. Only a key and times: no title, no user.
  const activity = new Map(); // "source|kind:id" -> { opened, closed, cut }
  // One playback: what a player asked for, and for IPTV also who (two people with the same film are two viewings). For IPTV that is what was
  // asked, not the source that it really came from (iptv.js can go to another one).
  const idOf = (e) => e.act || `${e.src}|${e.key}`;
  const noteOpen = (e) => {
    const k = idOf(e);
    const a = activity.get(k);
    if (a && (a.closed === null || Date.now() - a.closed < 6 * HOUR)) {
      if (a.closed !== null && Date.now() - a.closed > 30e3) Object.assign(a, { pos: null, long: 0 }); // played again (not a player that seeks): what we knew about last time no longer counts
      Object.assign(a, { closed: null, lastOpen: Date.now() });
    } else activity.set(k, { opened: Date.now(), lastOpen: Date.now(), closed: null, cut: false, pos: null, long: 0 });
    if (activity.size > 500) {
      for (const [key, v] of activity) if (v.closed !== null && Date.now() - v.closed > 24 * HOUR) activity.delete(key);
    }
  };
  // How far a player got is not told to us, but it can be seen from how much of the file it was sent. A player makes several requests for
  // one title: a short one for the index at the end of the file, and one long one that it keeps reading while it plays (a new one after
  // every seek). The long one that was opened last is the playing; where it stopped is where the file was read up to.
  const MAIN_BYTES = 2 * 1024 * 1024;
  const noteClose = (e) => {
    const a = activity.get(idOf(e));
    if (a && e.total > 0 && e.sent >= Math.min(MAIN_BYTES, e.total * 0.05)) {
      a.long = (a.long || 0) + 1;
      // end: it was sent (nearly) to the end of the file, and a good part of it (not just the index at the end that a player reads first).
      // That is what a player does that plays a video to the end; a player that is stopped halfway has not read the rest.
      const end = e.start + e.sent >= e.total - Math.min(64 * 1024, e.total * 0.001) && e.sent >= e.total * 0.05;
      if (!a.pos || e.since >= a.pos.since) a.pos = { since: e.since, start: e.start, offset: Math.min(e.total, e.start + e.sent), total: e.total, wall: Date.now() - e.since, end };
    }
    if ([...live].some((o) => o !== e && idOf(o) === idOf(e))) return; // another request of the same title is still open
    if (a) Object.assign(a, { closed: Date.now(), cut: !!e.cut });
  };

  return {
    live,
    noteOpen,
    noteClose,
    // Closes the connections of a player that was left (see quiet). If it does go on, it simply asks again.
    close(srcId, kind, id, userId) {
      const act = userId == null ? `${srcId}|${kind}:${id}` : `${srcId}|${userId}|${kind}:${id}`;
      for (const e of [...live]) if (idOf(e) === act) e.res.destroy();
    },

    // What this source's title (kind and number) has been doing: { live, opened, lastOpen, closed, cut, pos }, or null if nothing was seen.
    activity(srcId, kind, id, userId) {
      const act = userId == null ? `${srcId}|${kind}:${id}` : `${srcId}|${userId}|${kind}:${id}`;
      const a = activity.get(act);
      if (!a) return null;
      // pos: how far the file was read by the playing request ({ offset, total }, in bytes; start is where it began, end whether it was read
      // to the end of the file) and whether that was the only long one (nothing sought: then the player cannot have got further than the
      // time that has passed), or null if that is not known.
      const pos = a.pos ? { offset: a.pos.offset, total: a.pos.total, plain: a.long === 1 && a.pos.start < a.pos.total * 0.01, wall: a.pos.wall, start: a.pos.start, end: !!a.pos.end } : null;
      const now = [...live].filter((e) => idOf(e) === act && Date.now() - e.since < STALE);
      // quiet: how long ago (ms) the player last took something of the video. A player that was left does that no longer, but can keep the
      // connection open for minutes.
      return { live: now.length > 0, quiet: now.length ? Date.now() - Math.max(...now.map((e) => e.last || e.since)) : null, opened: a.opened, lastOpen: a.lastOpen, closed: a.closed, cut: a.cut, pos };
    },
  };
}
