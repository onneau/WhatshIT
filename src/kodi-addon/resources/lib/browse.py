"""The screens of the add-on: your lists, series, seasons and episodes."""
import os
import sys
import urllib.parse

import xbmc
import xbmcgui
import xbmcplugin

from . import common as c
from . import link, play
from .common import tr

BASE = 'plugin://%s/' % c.ID


def url(**values):
    return BASE + '?' + c.query(**values)


def icon(name):
    """One of our own icons, for the main menu."""
    path = os.path.join(c.HERE, 'resources', 'media', name + '.png')
    return {'icon': path, 'thumb': path}


def pictures(x):
    art = {'poster': x['poster'], 'thumb': x.get('still') or x['poster'], 'fanart': x.get('fanart')}
    return {k: v for k, v in art.items() if v}


def item(label, art=None, kind=None, title=None, year=None, plot=None, watched=None, position=0, duration=0, info=None, **more):
    """info: what the server sends along about a title (genres, rating, cast, and where it is)."""
    li = xbmcgui.ListItem(label)
    li.setArt(art or icon('list'))
    if kind:
        tag = li.getVideoInfoTag()
        tag.setMediaType(kind)
        tag.setTitle(title or label)
        if year:
            tag.setYear(int(year))
        plot = c.described(li, info or {}, plot)
        if plot:
            tag.setPlot(plot)
        if watched is not None:
            tag.setPlaycount(1 if watched else 0)
        if duration:
            tag.setDuration(int(duration / 1000))
        if position and duration:
            tag.setResumePoint(position / 1000, duration / 1000)
        for name, value in more.items():
            if value is not None:
                getattr(tag, name)(value)
    return li


def asked(position, length):
    """With a resume point Kodi 20 itself asks where to start, before the add-on is called: then we do not ask again. Kodi 21 does not ask."""
    return 1 if c.KODI < 21 and position and length else None


def answered(p):
    """What was already answered about where to start: True, False, or None = the add-on asks. Kodi always gives resume:true or resume:false as
    the last argument, also when it asked nothing, so false only means "from the beginning" when it really did ask."""
    if sys.argv[3:] == ['resume:true']:
        return True
    return False if 'asked' in p else None


def marks(**which):
    """The two choices in the context menu."""
    return [
        (tr(30017), 'RunPlugin(%s)' % url(a='mark', on=1, **which)),
        (tr(30018), 'RunPlugin(%s)' % url(a='mark', on=0, **which)),
    ]


class Screen:
    def __init__(self, handle, person):
        self.handle = handle
        self.person = person

    def add(self, li, address, folder=True):
        if not folder:
            li.setProperty('IsPlayable', 'false')  # the add-on starts playing itself, after asking what and from where
        xbmcplugin.addDirectoryItem(self.handle, address, li, folder)

    def end(self, content='', title=''):
        if title:
            xbmcplugin.setPluginCategory(self.handle, title)
        if content:
            xbmcplugin.setContent(self.handle, content)
        xbmcplugin.addSortMethod(self.handle, xbmcplugin.SORT_METHOD_UNSORTED)  # the order of the list itself
        xbmcplugin.endOfDirectory(self.handle, cacheToDisc=False)

    def root(self):
        home = c.as_person(self.person, 'home')
        self.add(item(tr(30010), icon('continue')), url(a='list', list='busy', name=tr(30010)))
        self.add(item(tr(30011), icon('watchlist')), url(a='list', list='watchlist', name=tr(30011)))
        for x in home['lists']:
            self.add(item(x['name'], icon('shared' if x.get('shared') else 'list')), url(a='list', list=x['id'], name=x['name']))
        if len(c.profiles()) > 1:
            self.add(item(tr(30012, self.person['name']), icon('who')), url(a='who'), False)
        self.add(item(tr(30002), icon('link')), url(a='link'), False)
        self.end()

    def list(self, which, name, offset):
        got = c.as_person(self.person, 'items?' + c.query(list=which, offset=offset))
        for x in got['items']:
            movie = x['type'] == 'movie'
            length = (x['duration_ms'] or (x.get('minutes') or 0) * 60000) if movie else 0
            li = item(x['title'], pictures(x) or None, 'movie' if movie else 'tvshow', year=x['year'], plot=x.get('plot'), watched=x['watched'], position=x['position_ms'], duration=length, info=x)
            li.addContextMenuItems(marks(type=x['type'], id=x['id']))
            self.add(li, url(a='play' if movie else 'show', type=x['type'], id=x['id'], asked=asked(x['position_ms'], length)), not movie)
        until = offset + len(got['items'])
        if got['items'] and until < got['total']:
            self.add(item(tr(30014), icon('next')), url(a='list', list=which, name=name, offset=until))
        kinds = {x['type'] for x in got['items']}  # with only films or only series, Kodi offers its richer views
        self.end({'movie': 'movies', 'tv': 'tvshows'}[kinds.pop()] if len(kinds) == 1 else 'videos', name)

    def show(self, number):
        s = c.as_person(self.person, 'show/%s' % number)
        art = pictures(s)
        if s['next']:
            code = 'S%02dE%02d' % (s['next']['season'], s['next']['episode'])
            self.add(item(tr(30015, code), art, 'video', plot=s['overview'], info=s), url(a='play', type='tv', id=number, season=s['next']['season'], episode=s['next']['episode']), False)
        for x in s['seasons']:
            done = x['episodes'] > 0 and x['watched'] >= x['episodes']
            label = '%s (%d/%d)' % (x['name'] or tr(30016, x['season']), x['watched'], x['episodes'])
            li = item(label, art, 'season', plot=s['overview'], watched=done, info=s, setSeason=x['season'], setTvShowTitle=s['title'])
            li.addContextMenuItems(marks(type='tv', id=number, season=x['season']))
            self.add(li, url(a='season', id=number, season=x['season']))
        self.end('seasons', s['title'])

    def season(self, number, season):
        s = c.as_person(self.person, 'show/%s/%s' % (number, season))
        for e in s['episodes']:
            info = {**{k: s.get(k) for k in ('genres', 'cast', 'sources')}, 'rating': e.get('rating')}
            length = e['duration_ms'] or e['minutes'] * 60000
            li = item('%d. %s' % (e['episode'], e['title']), pictures({'poster': s['poster'], 'fanart': s['fanart'], 'still': e.get('still')}), 'episode', info=info, title=e['title'], plot=e['overview'], watched=e['watched'], position=e['position_ms'],
                      duration=length, setSeason=int(season), setEpisode=e['episode'], setTvShowTitle=s['title'], setFirstAired=e['aired'])
            li.addContextMenuItems(marks(type='tv', id=number, season=season, episode=e['episode']))
            self.add(li, url(a='play', type='tv', id=number, season=season, episode=e['episode'], asked=asked(e['position_ms'], length)), False)
        self.end('episodes', s['title'])


def person():
    """Whoever is watching. Links an account first when there is none."""
    if not c.profiles() and not link.link():
        return None
    who = c.current() or c.ask_who()
    if who:
        c.choose(who['name'])  # still in use
    return who


def run():
    handle = int(sys.argv[1])
    p = dict(urllib.parse.parse_qsl(sys.argv[2].lstrip('?')))
    action = p.get('a', 'root')
    try:
        if action == 'link':
            if link.link():
                c.refresh()
            return
        if action == 'unlink':
            link.unlink()
            c.refresh()
            return
        if action == 'who':
            if c.ask_who():
                c.refresh()
            return
        who = person()
        if not who:
            if handle >= 0:
                xbmcplugin.endOfDirectory(handle, False)
            return
        which = {k: int(p[k]) for k in ('season', 'episode') if k in p}
        if action == 'play':
            play.play(who, p['type'], int(p['id']), resume=answered(p), **which)
        elif action == 'mark':
            c.as_person(who, 'mark', {'type': p['type'], 'id': int(p['id']), 'watched': p['on'] == '1', **which})
            c.refresh()
        elif action == 'list':
            Screen(handle, who).list(p['list'], p.get('name', ''), int(p.get('offset', 0)))
        elif action == 'show':
            Screen(handle, who).show(int(p['id']))
        elif action == 'season':
            Screen(handle, who).season(int(p['id']), int(p['season']))
        else:
            Screen(handle, who).root()
    except c.ServerError as e:
        c.log('%s: %s' % (action, e), xbmc.LOGWARNING)
        if e.status != 401:  # that one has already been told
            c.notify(str(e) if e.status else tr(30024, c.server_url()).replace('\n', ' '), True)
        if handle >= 0:
            xbmcplugin.endOfDirectory(handle, False)
