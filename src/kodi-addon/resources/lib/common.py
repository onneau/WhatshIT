"""What the add-on and its service share: texts, the server, the linked accounts and Kodi's own JSON interface."""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

import xbmc
import xbmcaddon
import xbmcgui
import xbmcvfs

ADDON = xbmcaddon.Addon()
ID = ADDON.getAddonInfo('id')
VERSION = ADDON.getAddonInfo('version')
DATA = xbmcvfs.translatePath(ADDON.getAddonInfo('profile'))
HERE = xbmcvfs.translatePath(ADDON.getAddonInfo('path'))
KODI = int(xbmc.getInfoLabel('System.BuildVersion').split('.')[0] or 21)  # 20, 21, ...
HOME = 10000  # Kodi's home window: properties there are seen by the add-on and by the service, until Kodi closes
WHO_LASTS = 4 * 3600  # so long after the last use, "Who is watching?" is asked again


def read_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.new'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(value, f)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass  # not every system knows this
    os.replace(tmp, path)


SERVER = read_json(os.path.join(HERE, 'resources', 'server.json'), {'app': ID, 'url': ''})
APP = SERVER['app']


def tr(number, *args):
    return ADDON.getLocalizedString(number).format(*args)


def log(text, level=xbmc.LOGINFO):
    xbmc.log('[%s] %s' % (ID, text), level)


def notify(text, bad=False):
    xbmcgui.Dialog().notification(APP, text, xbmcgui.NOTIFICATION_ERROR if bad else xbmcgui.NOTIFICATION_INFO, 5000)


# ---- short-lived notes between the add-on and the service ----

def note(name, value=None):
    window = xbmcgui.Window(HOME)
    key = '%s.%s' % (ID, name)
    if value is None:
        try:
            return json.loads(window.getProperty(key))
        except ValueError:
            return None
    window.setProperty(key, json.dumps(value))
    return value


def forget(name):
    xbmcgui.Window(HOME).clearProperty('%s.%s' % (ID, name))


# ---- the server ----

class ServerError(Exception):
    def __init__(self, message, status=0, busy=False):
        super().__init__(message)
        self.status = status  # 0 = the server could not be reached
        self.busy = busy


def server_url():
    # Read again every time: the service keeps running while the address is changed in the settings.
    return (xbmcaddon.Addon().getSetting('url').strip() or SERVER['url']).rstrip('/')


def call(path, body=None, token=None, timeout=25):
    url = '%s/api/kodi-addon/%s' % (server_url(), path)
    headers = {'Accept': 'application/json', 'User-Agent': '%s/%s' % (ID, VERSION)}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        try:
            answer = json.loads(e.read().decode('utf-8'))
        except ValueError:
            answer = {}
        raise ServerError(answer.get('error') or 'HTTP %d' % e.code, e.code, bool(answer.get('busy'))) from e
    except (OSError, ValueError) as e:
        raise ServerError(str(getattr(e, 'reason', e))) from e


def query(**values):
    return urllib.parse.urlencode({k: v for k, v in values.items() if v is not None})


# ---- the accounts that are linked to this Kodi ----

PROFILES = os.path.join(DATA, 'profiles.json')


def profiles():
    return read_json(PROFILES, [])


def add_profile(name, token):
    others = [p for p in profiles() if p['name'] != name]
    write_json(PROFILES, others + [{'name': name, 'token': token}])
    choose(name)


def drop_profile(name):
    write_json(PROFILES, [p for p in profiles() if p['name'] != name])
    if (note('who') or {}).get('name') == name:
        forget('who')


def choose(name):
    note('who', {'name': name, 'at': time.time()})


def current():
    """Who is watching, or None when that is not known yet. With one account there is nothing to choose."""
    people = profiles()
    if len(people) == 1:
        return people[0]
    who = note('who') or {}
    if time.time() - who.get('at', 0) > WHO_LASTS:
        return None
    return next((p for p in people if p['name'] == who.get('name')), None)


def ask_who(autoclose=0, skip=False):
    """The question "Who is watching?". skip adds an answer for somebody without an account."""
    people = profiles()
    if not people:
        return None
    names = [p['name'] for p in people] + ([tr(30039)] if skip else [])
    n = xbmcgui.Dialog().select(tr(30013), names, autoclose=autoclose)
    if n < 0 or n >= len(people):
        return None
    choose(people[n]['name'])
    return people[n]


def as_person(person, path, body=None):
    """A request for one account. A key that no longer works is thrown away here as well."""
    try:
        return call(path, body, person['token'])
    except ServerError as e:
        if e.status == 401:
            drop_profile(person['name'])
            notify(tr(30029, person['name']), True)
        raise


# ---- Kodi itself ----

def rpc(method, **params):
    answer = json.loads(xbmc.executeJSONRPC(json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params})))
    if 'error' in answer:
        log('%s: %s' % (method, answer['error'].get('message')), xbmc.LOGWARNING)
        return None
    return answer.get('result')


def same_title(unique, ids):
    """Is the title with these numbers in Kodi's library (uniqueid) the title with those of the server? IMDb and TVDB count before TMDB:
    some scrapers store a number of another site as a TMDB number."""
    unique = unique or {}
    for key in ('imdb', 'tvdb', 'tmdb'):
        a, b = str(unique.get(key) or ''), str(ids.get(key) or '')
        if a and b:
            return a == b
    return False


def in_library(kind, ids, season=None, episode=None):
    """The number of a movie or an episode in the library of this Kodi, or None."""
    if kind == 'movie':
        found = (rpc('VideoLibrary.GetMovies', properties=['uniqueid']) or {}).get('movies') or []
        return next((m['movieid'] for m in found if same_title(m.get('uniqueid'), ids)), None)
    shows = (rpc('VideoLibrary.GetTVShows', properties=['uniqueid']) or {}).get('tvshows') or []
    for show in shows:
        if same_title(show.get('uniqueid'), ids):
            episodes = (rpc('VideoLibrary.GetEpisodes', tvshowid=show['tvshowid'], season=season, properties=['episode']) or {}).get('episodes') or []
            hit = next((e['episodeid'] for e in episodes if e.get('episode') == episode), None)
            if hit:
                return hit
    return None


def described(li, info, plot=''):
    """Genres, rating and cast on a list item. Returns the description with, above it, where the title is: every skin shows that text."""
    tag = li.getVideoInfoTag()
    if info.get('genres'):
        tag.setGenres(info['genres'])
    if info.get('rating'):
        tag.setRating(float(info['rating']), 0, 'themoviedb', True)
    if info.get('cast'):
        tag.setCast([xbmc.Actor(p['name'], p.get('role') or '', n, p.get('photo') or '') for n, p in enumerate(info['cast'])])
    where = info.get('sources') or []
    return '\n'.join(x for x in ('[B]%s[/B]' % tr(30042, ', '.join(where)) if where else '', plot or '') if x)


def clock(ms):
    s = int(ms // 1000)
    return '%d:%02d:%02d' % (s // 3600, s % 3600 // 60, s % 60) if s >= 3600 else '%d:%02d' % (s // 60, s % 60)


def refresh():
    if xbmc.getInfoLabel('Container.PluginName') == ID:
        xbmc.executebuiltin('Container.Refresh')
