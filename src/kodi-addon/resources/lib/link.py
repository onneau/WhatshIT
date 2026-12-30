"""Linking an account to this Kodi: everything can be done with a remote control, and only digits are typed."""
import re

import xbmc
import xbmcgui

from . import common as c
from .common import tr


def ask_address():
    """The address of the server in digits. Returns False when somebody stops."""
    m = re.match(r'https?://(\d+\.\d+\.\d+\.\d+)(?::(\d+))?', c.server_url())
    dialog = xbmcgui.Dialog()
    ip = dialog.numeric(3, tr(30026), m.group(1) if m else '192.168.1.10')
    if not ip:
        return False
    port = dialog.numeric(0, tr(30027), m.group(2) if m and m.group(2) else '8686')
    if not port:
        return False
    c.xbmcaddon.Addon().setSetting('url', 'http://%s:%s' % (ip.replace(' ', ''), port))
    return True


def start():
    name = xbmc.getInfoLabel('System.FriendlyName') or 'Kodi'
    while True:
        try:
            return c.call('link', {'name': name}, timeout=10)
        except c.ServerError as e:
            if e.status:
                c.notify(str(e), True)
                return None
            if not xbmcgui.Dialog().yesno(c.APP, tr(30024, c.server_url()), yeslabel=tr(30025), defaultbutton=xbmcgui.DLG_YESNO_YES_BTN) or not ask_address():
                return None


def link():
    """Returns True when an account was linked."""
    request = start()
    if not request:
        return False
    dialog = xbmcgui.Dialog()
    dialog.ok(c.APP, tr(30020))
    while True:
        code = dialog.numeric(0, tr(30021))
        if not code:
            return False
        try:
            person = c.call('link/confirm', {'id': request['id'], 'code': code})
        except c.ServerError as e:
            if e.status != 401:
                c.notify(str(e), True)
                return False
            if not dialog.yesno(c.APP, str(e), yeslabel=tr(30041), defaultbutton=xbmcgui.DLG_YESNO_YES_BTN):
                return False
            continue
        c.add_profile(person['name'], person['token'])
        c.notify(tr(30022, person['name']))
        return True


def unlink():
    people = c.profiles()
    if not people:
        c.notify(tr(30028))
        return
    n = xbmcgui.Dialog().select(tr(30003), [p['name'] for p in people])
    if n < 0:
        return
    try:
        c.call('leave', {}, people[n]['token'], timeout=10)
    except c.ServerError as e:
        c.log('unlinking on the server failed: %s' % e, xbmc.LOGWARNING)  # on this Kodi it is gone either way
    c.drop_profile(people[n]['name'])
    c.notify(tr(30023, people[n]['name']))
