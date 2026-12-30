"""Playing a title from one of the lists: from the library of this Kodi, a file of the file server or an IPTV stream."""
import os
import time

import xbmc
import xbmcgui

from . import common as c
from .common import tr


def pick(options):
    """Which source? Per source its icon, its name, and what is known about it (4K, HDR, the size, the category)."""
    if len(options) == 1:
        return options[0]
    rows = []
    for o in options:
        li = xbmcgui.ListItem(o['label'], o['info'])
        li.setArt({'icon': os.path.join(c.HERE, 'resources', 'media', o['kind'] + '.png')})
        rows.append(li)
    n = xbmcgui.Dialog().select(tr(30032), rows, useDetails=True)
    return options[n] if n >= 0 else None


def address(who, title, choice):
    """The address of a file or stream. If the IPTV subscription is in use elsewhere, ask first."""
    body = {'choice': choice, **{k: title[k] for k in ('type', 'id', 'season', 'episode') if k in title}}
    try:
        return c.as_person(who, 'stream', body)['url']
    except c.ServerError as e:
        if not e.busy or not xbmcgui.Dialog().yesno(c.APP, str(e)):
            if e.busy:
                return None
            raise
    return c.as_person(who, 'stream', {**body, 'takeover': True})['url']


def list_item(title, url, start, option):
    movie = title['type'] == 'movie'
    li = xbmcgui.ListItem(title['title'] if movie else title.get('episode_title') or title['title'], path=url)
    li.setArt({k: v for k, v in (('poster', title['poster']), ('thumb', title['poster']), ('fanart', title.get('fanart'))) if v})
    li.setContentLookup(False)  # do not ask the server what it is first: with IPTV that takes up the only place at the provider
    tag = li.getVideoInfoTag()
    tag.setMediaType('movie' if movie else 'episode')
    tag.setTitle(li.getLabel())
    if title.get('year'):
        tag.setYear(int(title['year']))
    if not movie:
        tag.setTvShowTitle(title['title'])
        tag.setSeason(title['season'])
        tag.setEpisode(title['episode'])
    # What Kodi shows with Info while it plays, with the source that was chosen.
    tag.setPlot(c.described(li, {**title, 'sources': [' · '.join(x for x in (option['label'], option['info']) if x)]}, title.get('overview')))
    if title.get('minutes'):
        tag.setDuration(int(title['minutes']) * 60)
    if start:
        li.setProperty('StartOffset', str(start / 1000))
    return li


def play(who, kind, number, season=None, episode=None, resume=None):
    """resume: what was already answered about where to start; None = not asked yet."""
    title = c.as_person(who, 'play?' + c.query(type=kind, id=number, season=season, episode=episode))
    options = [{'kind': x['kind'], 'label': '%s: %s' % (x['source'], x['label']) if x.get('source') else x['label'], 'info': x.get('info') or '', 'choice': x} for x in title['choices']]
    local = c.in_library(kind, title['ids'], season, episode)
    if local:
        options.insert(0, {'kind': 'library', 'label': tr(30033), 'info': ''})
    if not options:
        lines = title['problems'] or [tr(30034)]
        if title['streaming']:
            lines.append(tr(30035, ', '.join(title['streaming'])))
        xbmcgui.Dialog().ok(title['title'], '\n'.join(lines))
        return
    option = pick(options)
    if not option:
        return
    start = title['position_ms']
    if resume is False:
        start = 0
    if start and resume is None:
        n = xbmcgui.Dialog().select(title['title'], [tr(30030, c.clock(start)), tr(30031)])
        if n < 0:
            return
        if n == 1:
            start = 0
    # The service reads this when the video starts, so that it knows for sure which title it is.
    plan = {'type': kind, 'id': number, 'season': season, 'episode': episode, 'start_ms': start, 'at': time.time()}
    if option['kind'] == 'library':
        c.note('plan', {**plan, 'library': local})
        s = int(start // 1000)
        resume = {'hours': s // 3600, 'minutes': s % 3600 // 60, 'seconds': s % 60, 'milliseconds': 0} if s else False
        c.rpc('Player.Open', item={'movieid' if kind == 'movie' else 'episodeid': local}, options={'resume': resume})
        return
    url = address(who, title, option['choice'])
    if url:
        c.note('plan', {**plan, 'url': url})
        xbmc.Player().play(url, list_item(title, url, start, option))
