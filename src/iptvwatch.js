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
export function guess(pos, runtime) {
  if (!pos || !(pos.total > 0) || !(runtime > 0)) return null;
  let m = (pos.offset / pos.total) * runtime;
  if (pos.plain) m = Math.min(m, pos.wall / MIN + 1);
  m = Math.round(Math.min(m, runtime));
  return m >= 1 ? m : null;
}

export function createIptvWatch({
  iptv,
  now = Date.now,
  grace = 90e3, // a player that stops asks again right away when it seeks: wait a moment before calling it stopped
  cutGrace = 20 * MIN, // the provider cut the connection (paused for two minutes): the player may well come back
  minMs = MIN, // shorter than this is a mistake or a probe, nothing was watched
  startWait = 10 * MIN, // if no stream was ever opened within this, the start failed: forget it
  ttl = 12 * 60 * MIN,
} = {}) {
  const byUser = new Map(); // user id -> [{ id, type, tmdb_id, season, episode, label, src, kind, num, at }]
  const same = (a, b) => a.type === b.type && a.tmdb_id === b.tmdb_id && a.season === b.season && a.episode === b.episode;

  return {
    // plan: what iptvPlan() in sources.js returns (source, type, id, season, episode, label, playing: [kind, number]).
    start(userId, plan) {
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
        at: now(),
      };
      const list = (byUser.get(userId) || []).filter((x) => !same(x, s));
      list.push(s);
      byUser.set(userId, list.slice(-5));
      return s.id;
    },

    // { ask, waiting }: ask = streams that stopped and have not been answered; waiting = streams that are still running or may still
    // start (the website keeps looking as long as this is more than 0).
    poll(userId) {
      const t = now();
      const keep = [];
      const ask = [];
      let waiting = 0;
      for (const s of byUser.get(userId) || []) {
        if (t - s.at > ttl) continue;
        const a = iptv.activity(s.src, s.kind, s.num);
        // Not started yet: nothing seen, or only an earlier viewing (the player may be a moment faster than the note that it was started).
        if (!a || a.lastOpen < s.at - 15e3 || (a.closed !== null && a.closed < s.at)) {
          if (t - s.at > startWait) continue; // never started
          waiting++;
          keep.push(s);
          continue;
        }
        if (a.live || a.closed === null) {
          waiting++;
          keep.push(s);
          continue;
        }
        const ms = a.closed - Math.max(a.opened, s.at);
        if (ms < minMs) continue; // nothing watched
        if (t - a.closed < (a.cut ? cutGrace : grace)) {
          waiting++;
          keep.push(s);
          continue;
        }
        keep.push(s);
        ask.push({ id: s.id, type: s.type, tmdb_id: s.tmdb_id, season: s.season, episode: s.episode, label: s.label, minutes: Math.max(1, Math.round(ms / MIN)), estimate: guess(a.pos, s.runtime) });
      }
      if (keep.length) byUser.set(userId, keep);
      else byUser.delete(userId);
      return { ask, waiting };
    },

    // The question was answered (or put aside): forget it.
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
