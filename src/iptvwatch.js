import crypto from 'node:crypto';

// WhatshIT does not know what you watched of an IPTV stream: the player at the other end (Kodi, VLC) says nothing back. What it does
// know is when a stream starts and stops, because the video passes through it. So after a stream has stopped, the website can ask
// "Finished watching?". This file keeps, per user, which streams were started on purpose and tells when it is time to ask.
//
// Only in memory: a restart forgets what was pending, and nothing is asked then. It holds a title number and when something happened,
// never an address or a login of the provider.

const MIN = 60e3;

// How far (in whole minutes) somebody probably got, from how much of the file the player was sent: that part of the running time. It is
// a guess: a player reads ahead (so it is a little less) and a film is not the same size everywhere (so it can be some minutes off). If the
// player started at the beginning and did not seek, it cannot be further than the time the stream was open.
export function guess(pos, runtime, unit = MIN) {
  if (!pos || !(pos.total > 0) || !(runtime > 0)) return null;
  let m = (pos.offset / pos.total) * runtime;
  // Since it started reading at this place it cannot have played more than the time that has passed: the rest is in the player's memory.
  if (pos.wall >= 0) m = Math.min(m, ((pos.start || 0) / pos.total) * runtime + pos.wall / unit + 1);
  m = Math.round(Math.min(m, runtime));
  return m >= 1 ? m : null;
}

// Was it played to the end? Only when the player was sent the file up to its end (pos.end) and the viewing lasted long enough for that to be
// real: at least half of the running time from where it started (a download of the whole file in five minutes is no viewing). A player that
// seeks to the end to read the index does not count either: pos.end then does not hold (see noteClose in iptv.js). Without a running time
// it takes twenty minutes. unit is the length of a minute (only a test makes it shorter), minWatch the least that ever counts.
export function finishedWatching(pos, runtime, ms, { unit = MIN, minWatch = 3 * MIN } = {}) {
  if (!pos?.end || !(pos.total > 0)) return false;
  const left = runtime > 0 ? runtime * (1 - (pos.start || 0) / pos.total) * unit : null;
  const need = left == null ? 20 * unit : Math.max(minWatch, left * 0.5);
  return ms >= need;
}

export function createIptvWatch({
  iptv,
  finish = async () => {}, // (userId, item): mark it as watched; a stream that was played to the end needs no question
  unit = MIN,
  minWatch = 3 * MIN,
  now = Date.now,
  grace = 6e3, // a player that stops asks again right away when it seeks: wait a moment before calling it stopped
  cutGrace = MIN, // the connection was cut (paused for two minutes): the player may well come back
  busyGrace = 5 * MIN, // Kodi itself says that it still plays (paused, or it has the last part in its memory)
  quietMs = 4e3, // the viewer is back in the app and the player took nothing for this long: it was left
  idle = async () => null, // (kodi id): true = nothing plays there any more (no need to wait), false = it still plays, null = not known
  minMs = MIN, // shorter than this is a mistake or a probe, nothing was watched
  startWait = 10 * MIN, // if no stream was ever opened within this, the start failed: forget it
  ttl = 12 * 60 * MIN,
} = {}) {
  const byUser = new Map(); // user id -> [{ id, type, tmdb_id, season, episode, label, src, kind, num, at }]
  const same = (a, b) => a.type === b.type && a.tmdb_id === b.tmdb_id && a.season === b.season && a.episode === b.episode;

  const marked = new Map(); // user id -> [{ type, tmdb_id, season, episode, label }] marked by itself, until the website has said it

  // Looks at what is pending for one user: what stopped (to ask), what is played to the end (to mark), what is still going on (to wait for).
  // back = the ids of what was played on the device that the viewer is looking at the app on again: that has ended, so there is nothing to
  // wait for.
  function scan(userId, back = []) {
    const t = now();
    const keep = [];
    const ask = [];
    let waiting = 0;
    let soon = false;
    for (const s of byUser.get(userId) || []) {
      if (t - s.at > ttl) continue;
      if (s.finishing) { // being marked right now
        waiting++;
        keep.push(s);
        continue;
      }
      const a = iptv.activity(s.src, s.kind, s.num, userId);
      // "Later": only after it was played again.
      if (s.later && !(a?.lastOpen > s.later)) {
        keep.push(s);
        continue;
      }
      const here = back.includes(s.id);
      // Not started yet: nothing seen, or only an earlier viewing (the player may be a moment faster than the note that it was started).
      if (!a || a.lastOpen < s.at - 15e3 || (a.closed !== null && a.closed < s.at)) {
        if (t - s.at > startWait) continue; // never started
        waiting++;
        keep.push(s);
        continue;
      }
      if (a.live || a.closed === null) {
        waiting++;
        if (here) {
          soon = true;
          if (a.quiet > quietMs) iptv.closeStream?.(s.src, s.kind, s.num, userId); // the next look asks
        }
        keep.push(s);
        continue;
      }
      const ms = a.closed - Math.max(a.opened, s.at);
      if (ms < minMs) continue; // nothing watched
      // A provider that cuts the connection after the last byte is no reason to wait long: the file was done.
      // Kodi says that it still plays: it has the last part in its memory already, or it is paused.
      const busy = s.busyAt >= a.closed && s.busyAt > s.idleAt && t - s.busyAt < 10e3;
      const wait = busy ? busyGrace : a.cut && !a.pos?.end ? cutGrace : grace;
      if (!here && !(s.idleAt >= a.closed) && t - a.closed < wait) {
        waiting++;
        if (wait === grace) soon = true;
        keep.push(s);
        continue;
      }
      if (!s.failed && finishedWatching(a.pos, s.runtime, ms, { unit, minWatch })) {
        s.finishing = true;
        waiting++;
        keep.push(s);
        Promise.resolve()
          .then(() => finish(userId, { type: s.type, tmdb_id: s.tmdb_id, season: s.season, episode: s.episode, label: s.label }))
          .then(
            () => {
              const list = (byUser.get(userId) || []).filter((x) => x !== s);
              if (list.length) byUser.set(userId, list);
              else byUser.delete(userId);
              const notes = marked.get(userId) || [];
              notes.push({ type: s.type, tmdb_id: s.tmdb_id, season: s.season, episode: s.episode, label: s.label });
              marked.set(userId, notes.slice(-10));
            },
            () => { // it did not work (database, or the title cannot be found): then it is asked after all
              s.finishing = false;
              s.failed = true;
            },
          );
        continue;
      }
      keep.push(s);
      ask.push({ id: s.id, type: s.type, tmdb_id: s.tmdb_id, season: s.season, episode: s.episode, label: s.label, minutes: Math.max(1, Math.round(ms / MIN)), estimate: guess(a.pos, s.runtime, unit) });
    }
    if (keep.length) byUser.set(userId, keep);
    else byUser.delete(userId);
    return { ask, waiting, soon };
  }

  // A stream on Kodi that has closed: ask Kodi itself whether it still plays (seeking or paused) or has stopped.
  async function askKodi(userId) {
    const open = (byUser.get(userId) || []).filter((s) => {
      if (!s.kodi || s.finishing) return false;
      const a = iptv.activity(s.src, s.kind, s.num, userId);
      return !!a && !a.live && a.closed !== null && a.closed >= s.at && !(s.idleAt >= a.closed);
    });
    for (const id of new Set(open.map((s) => s.kodi))) {
      const at = now();
      const r = await idle(id).catch(() => null);
      if (r === null) continue;
      for (const s of open) if (s.kodi === id) s[r ? 'idleAt' : 'busyAt'] = at;
    }
  }

  return {
    // plan: what iptvPlan() in sources.js returns (source, type, id, season, episode, label, playing: [kind, number]).
    // kodi: the Kodi it plays on, if it does.
    start(userId, plan, kodi = null) {
      const s = {
        id: crypto.randomBytes(6).toString('hex'),
        type: plan.type,
        tmdb_id: plan.id,
        season: plan.season ?? null,
        episode: plan.episode ?? null,
        label: plan.label,
        src: plan.src.id,
        kind: plan.playing[0],
        num: plan.playing[1],
        runtime: plan.runtime || null, // minutes, to turn "how far was the file read" into "how far did you get"
        kodi,
        idleAt: 0, // when that Kodi was seen to have stopped
        busyAt: 0, // and when it was seen to be still playing
        at: now(),
      };
      const list = (byUser.get(userId) || []).filter((x) => !same(x, s));
      list.push(s);
      byUser.set(userId, list.slice(-5));
      return s.id;
    },

    // { ask, waiting, marked }: ask = streams that stopped and have not been answered; waiting = streams that are still running or may still
    // start (the website keeps looking as long as this is more than 0); soon = one of them has just closed, so look again in a few seconds
    // (only there when it is so); marked = what was marked as watched by itself, because the player
    // played it to the end (only there when there is something; the website says so once).
    poll(userId, back) {
      const r = scan(userId, back);
      const out = { ask: r.ask, waiting: r.waiting };
      if (r.soon) out.soon = true;
      const notes = marked.get(userId);
      if (notes?.length) {
        out.marked = notes.splice(0);
        marked.delete(userId);
      }
      return out;
    },

    // The same, but first asks the Kodi's that a closed stream was playing on.
    async look(userId, back) {
      await askKodi(userId);
      return this.poll(userId, back);
    },

    // What was started on which Kodi: [{ kodi, act }], with act as activity.js calls a playback.
    onKodis: () => [...byUser].flatMap(([userId, list]) => list.filter((s) => s.kodi).map((s) => ({ kodi: s.kodi, act: `${s.src}|${userId}|${s.kind}:${s.num}` }))),

    // Kodi was seen to stop (see kodiwatch.js), just before it is closed itself.
    stopped(kodi) {
      for (const list of byUser.values()) for (const s of list) if (s.kodi === kodi) s.idleAt = now() + 5e3; // the stream may close a moment later
    },

    // The same for everybody, now and then: a title that was played to the end is marked as watched also when nobody has the website open.
    sweep() {
      for (const userId of [...byUser.keys()]) scan(userId);
    },

    // The question was put aside, for example because it is only paused: ask again when it has been played further.
    later(userId, id) {
      for (const s of byUser.get(userId) || []) if (s.id === id) s.later = now();
    },

    // The question was answered: forget it.
    done(userId, id) {
      const list = (byUser.get(userId) || []).filter((x) => x.id !== id);
      if (list.length) byUser.set(userId, list);
      else byUser.delete(userId);
    },

    // The user is gone (deleted or switched off): forget everything.
    forget(userId) {
      byUser.delete(userId);
    },
  };
}
