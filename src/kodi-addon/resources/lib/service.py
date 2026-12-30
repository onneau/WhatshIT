"""Runs along with Kodi: what is being watched goes to the server, for whoever is watching. That also counts for what is started from Kodi's own
library. What cannot be sent (the server is off) is kept and sent later."""
import os
import time

import xbmc

from . import common as c
from .common import tr

QUEUE = os.path.join(c.DATA, 'queue.json')
EVERY = 2 * 60  # seconds between two messages while something plays
RETRY = 60
KEEP = 60 * 86400  # after this long a message that could not be sent is dropped
STATE = ['playcount', 'lastplayed', 'resume']


class Player(xbmc.Player):
    """Kodi only calls these; the work is done in the loop below."""

    def __init__(self):
        super().__init__()
        self.started = self.over = self.ended = self.paused = False

    def onAVStarted(self):
        self.started = True

    def onPlayBackPaused(self):
        self.paused = True

    def onPlayBackStopped(self):
        self.over = True

    def onPlayBackError(self):
        self.over = True

    def onPlayBackEnded(self):
        self.over = self.ended = True


def details(library):
    """What Kodi itself remembers about a movie or episode of its library."""
    kind, number = library
    got = c.rpc('VideoLibrary.Get%sDetails' % kind.capitalize(), **{kind + 'id': number, 'properties': STATE}) or {}
    return {k: got[kind + 'details'].get(k) for k in STATE} if got else None


def playing():
    """What Kodi says is playing: (library, what to tell the server), or (None, None) when it is no movie or episode we can know."""
    item = (c.rpc('Player.GetItem', playerid=1, properties=['title', 'originaltitle', 'year', 'uniqueid', 'season', 'episode', 'tvshowid']) or {}).get('item') or {}
    kind, number = item.get('type'), item.get('id') or 0
    if kind == 'movie':
        library = ('movie', number) if number > 0 else None
        if not library and not item.get('uniqueid'):
            return None, None
        return library, {'type': 'movie', 'ids': item.get('uniqueid') or {}, 'title': item.get('title'), 'original_title': item.get('originaltitle'), 'year': item.get('year')}
    if kind == 'episode' and number > 0 and (item.get('tvshowid') or 0) > 0 and item.get('season', 0) > 0 and item.get('episode', 0) > 0:
        got = c.rpc('VideoLibrary.GetTVShowDetails', tvshowid=item['tvshowid'], properties=['title', 'originaltitle', 'year', 'uniqueid']) or {}
        show = got.get('tvshowdetails') or {}
        return ('episode', number), {
            'type': 'tv', 'ids': show.get('uniqueid') or {}, 'title': show.get('title'), 'original_title': show.get('originaltitle'), 'year': show.get('year'),
            'season': item['season'], 'episode': item['episode'],
        }
    return None, None


class Service:
    def __init__(self):
        self.monitor = xbmc.Monitor()
        self.player = Player()
        self.now = None  # what is playing
        self.retry = 0

    # ---- sending ----

    def send(self, message):
        """Sends one message; what does not arrive is kept."""
        try:
            return self.deliver(message)
        except c.ServerError as e:
            c.log('kept for later: %s' % e, xbmc.LOGWARNING)
            if e.status in (0, 502, 503, 504):
                c.write_json(QUEUE, (c.read_json(QUEUE, []) + [message])[-200:])
                self.retry = time.time() + RETRY
        return None

    def deliver(self, message):
        person = next((p for p in c.profiles() if p['name'] == message['who']), None)
        if not person:
            return None
        body = {**message['body'], 'age_ms': int(max(0, time.time() - message['at']) * 1000)}
        return c.as_person(person, 'report', body)

    def send_kept(self):
        kept = c.read_json(QUEUE, None)
        self.retry = time.time() + RETRY
        if not kept:
            return
        while kept and not self.monitor.abortRequested():
            try:
                if time.time() - kept[0]['at'] < KEEP:
                    self.deliver(kept[0])
            except c.ServerError as e:
                if e.status in (0, 502, 503, 504):
                    break  # still not there
                c.log('dropped: %s' % e, xbmc.LOGWARNING)
            kept.pop(0)
        c.write_json(QUEUE, kept)

    # ---- one video ----

    def begin(self):
        if not self.player.isPlayingVideo():
            return
        plan = c.note('plan')
        c.forget('plan')
        library, what = playing()
        file = self.player.getPlayingFile()
        planned = plan and time.time() - plan['at'] < 120 and (plan.get('url') == file or (library and plan.get('library') == library[1]))
        if planned:
            what = {k: plan[k] for k in ('type', 'id', 'season', 'episode') if plan.get(k)}
        if not what or not c.profiles():
            return
        total = self.player.getTotalTime()
        if what['type'] == 'movie' and not planned and 0 < total < 240:
            return  # a trailer
        # What Kodi has for this title must be read before anybody watched it any further.
        before = details(library) if library else None
        if planned and plan['start_ms'] and plan.get('url') and self.player.getTime() < plan['start_ms'] / 1000 - 30:
            self.player.seekTime(plan['start_ms'] / 1000)
        person = c.current() or c.ask_who(autoclose=30000, skip=True)
        if not person:
            return
        c.choose(person['name'])
        now = {'who': person['name'], 'what': what, 'library': library, 'before': before, 'keep': False, 'pos': 0, 'total': total, 'sent': time.time()}
        try:
            got = c.as_person(person, 'report', {**what, 'event': 'start', 'shared': len(c.profiles()) > 1})
            if not got['known']:
                c.log('the server does not know this title')
                return
            now['what'] = {k: v for k, v in {**what, 'id': got['id']}.items() if k in ('type', 'id', 'season', 'episode')}
            now['keep'] = got['keep']
        except c.ServerError as e:
            c.log('start: %s' % e, xbmc.LOGWARNING)  # the rest is sent (or kept) as usual
            if e.status == 401:
                return
        self.now = now

    def look(self):
        """Every second: how far is it? After Stop, Kodi no longer tells."""
        try:
            self.now['pos'] = self.player.getTime()
            self.now['total'] = self.player.getTotalTime() or self.now['total']
        except RuntimeError:
            pass  # just stopped

    def message(self, event):
        n = self.now
        return {'who': n['who'], 'at': time.time(), 'body': {**n['what'], 'event': event, 'position_ms': int(n['pos'] * 1000), 'duration_ms': int(n['total'] * 1000)}}

    def finish(self, ended):
        n = self.now
        if ended and n['pos'] >= n['total'] * 0.8:
            n['pos'] = n['total']  # played to the end, not a connection that was lost halfway
        got = self.send(self.message('stop'))
        self.now = None
        if n['keep'] and n['before']:
            self.put_back(n['library'], n['before'])
        c.choose(n['who'])
        if got and got.get('watched'):
            c.notify(tr(30040, n['who']))
        c.refresh()

    def put_back(self, library, before):
        """The watch status of Kodi itself belongs to someone else: as it was. Kodi writes its own a moment after Stop."""
        for _ in range(16):
            if details(library) != before or self.monitor.waitForAbort(0.5):
                break
        kind, number = library
        c.rpc('VideoLibrary.Set%sDetails' % kind.capitalize(), **{
            kind + 'id': number, 'playcount': before['playcount'] or 0, 'lastplayed': before['lastplayed'] or '', 'resume': before['resume'] or {'position': 0, 'total': 0},
        })

    # ---- the loop ----

    def step(self):
        p = self.player
        if p.over:
            ended = p.ended
            p.over = p.ended = False
            if self.now:
                self.finish(ended)
        if p.started:
            p.started = p.paused = False
            if self.now:
                self.finish(True)  # the next one in a row, without a stop in between
            self.begin()
        if self.now:
            self.look()
            if p.paused or time.time() - self.now['sent'] > EVERY:
                p.paused = False
                self.now['sent'] = time.time()
                self.send(self.message('progress'))
        elif time.time() > self.retry:
            self.send_kept()

    def run(self):
        while not self.monitor.waitForAbort(1):
            try:
                self.step()
            except Exception as e:  # pylint: disable=broad-except
                # One video that goes wrong must not end the service until Kodi is started again.
                c.log('unexpected: %r' % e, xbmc.LOGERROR)
                self.now = None
        if self.now:  # Kodi closes while something plays: sent when it starts again
            c.write_json(QUEUE, c.read_json(QUEUE, []) + [self.message('stop')])


def run():
    Service().run()
