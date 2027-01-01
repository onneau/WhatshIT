# WhatshIT

**What are we watching tonight, and where is it?** WhatshIT gives your home one answer. For everyone in the house, on the couch and on your phone, on your own server.

![Discover: posters of movies and series you do not know yet](docs/img/discover.png)

Your movies are in Plex, your series are spread over three streaming services, and what you still wanted to watch is somewhere in a chat. WhatshIT brings it together: what you want to watch, where you left off, where you can watch it and when the next season arrives.

**WhatshIT is there to keep track of what you watch, from any source.** Plex, Jellyfin, Kodi, your IPTV, a streaming service, the cinema or a DVD from the shelf: whatever you watch and wherever, it ends up on one list, per person. What WhatshIT can see (Plex, Jellyfin, Kodi and VLC) it keeps track of itself; the rest you tick off yourself with one tap. WhatshIT is not a player and not a library, but the overview on top of everything you watch.

## What makes WhatshIT special

- **One button: Watch.** WhatshIT looks for the title in Plex, Jellyfin, Kodi, your file server, your IPTV and the streaming services in your country. For a series it goes straight to the episode where you left off.
- **The same everywhere.** Finished a movie in Plex? Then it is marked as watched in Jellyfin and Kodi too, and the other way round. Per person, with the point where you stopped.
- **Watch together, also with someone who has no account.** Invite someone with a link and a one-time code. You fill the same list, see who added what and who watched what already, and with **Watched together** you tick off an evening in one go.
- **Two homes, one list.** Does your sister have WhatshIT herself? Then the list stays the same on both servers, with nothing and nobody in between.
- **Discover without noise.** What you have watched, already own or do not care for disappears. A language you never watch is hidden with one tap. And per streaming service you see what is new.
- **Yours.** No account with us, no ads, no tracking. Your watch history is in one file on your own server. It all runs on a small box: 512 MB of memory is enough.

<table>
<tr>
<td width="25%"><img src="docs/img/title.png" alt="Page of a movie with the Watch button"></td>
<td width="25%"><img src="docs/img/calendar.png" alt="Release calendar"></td>
<td width="25%"><img src="docs/img/list.png" alt="Shared list asking whether you watched a movie too"></td>
<td width="25%"><img src="docs/img/shared.png" alt="The list as someone you invited sees it"></td>
</tr>
<tr>
<td align="center"><b>Watch</b><br>Everything about a title</td>
<td align="center"><b>Calendar</b><br>When does it come out?</td>
<td align="center"><b>Lists</b><br>Keep track together</td>
<td align="center"><b>Invited</b><br>Join without an account</td>
</tr>
</table>

And more: film collections (every James Bond in order), requests to Radarr and Sonarr, ratings from IMDb and Rotten Tomatoes, recaps of what you already watched, and notifications on Android.

### Works on what you already have

WhatshIT is a website, so there is nothing to install. Open it in a recent version of Safari, Chrome, Edge or Firefox.

| Device | How you use it | Good to know |
| --- | --- | --- |
| **iPhone and iPad** | In Safari. Choose Share, **Add to Home Screen** and it behaves like an app | All features of the website. **Watch** opens Plex, Jellyfin or the streaming service as a web page; you play IPTV with VLC |
| **Mac, Windows, Linux** | In your browser | All features of the website |
| **Android** (8 or newer) | In your browser or with the app | The app opens Plex, Jellyfin and streaming apps directly and gives notifications |
| **Android TV** and Google TV | With the app | Everything with the arrows of your remote. Or choose on your phone and open on the TV, also from an iPhone |
| **Apple TV** and other TVs | No app of its own | With **Kodi** on your TV you start movies and series from your phone, with **Watch on TV**, or open your lists in Kodi itself with the add-on. Or open a stream from your IPTV or file server in **VLC** on your phone and send it from VLC to the TV, with AirPlay or Chromecast |

Notifications outside the page only exist in the Android app. On other devices you see them as soon as you open WhatshIT. More about Apple is in the [handbook](docs/handbook.md#on-an-iphone-or-ipad).

**The server** runs on anything with Docker (NAS, mini PC, server, Raspberry Pi with a 64-bit system) or on Proxmox.

![WhatshIT on the TV](docs/img/tv.png)

## Installing

You do not need any keys or addresses yet. WhatshIT asks for them later.

### 1. Start the server

**With Docker** (NAS, mini PC or server):

```
git clone https://github.com/onneau/WhatshIT.git
cd WhatshIT
cp .env.example .env
docker compose up -d --build
```

**With Proxmox:** paste this in the Shell of your node. The script creates a small container by itself. Pressing Enter everywhere is fine.

```
curl -fsSL https://raw.githubusercontent.com/onneau/WhatshIT/main/proxmox/whatshit-lxc.sh -o whatshit-lxc.sh
bash whatshit-lxc.sh
```

### 2. Create your account

Get the setup code:

```
docker logs whatshit                                          # Docker
pct exec CONTAINER-ID -- journalctl -u whatshit -n 30         # Proxmox
```

Open `http://IP-OF-YOUR-SERVER:8686`, enter your name and the code and choose a password. You are now the admin.

### 3. Go through the steps

<img src="docs/img/guide.png" alt="Step 1: the TMDB key" width="260" align="right">

After you log in, WhatshIT takes you along. Every field says where to find it, and every connection is tested right away. Only step 1 is needed.

1. **TMDB** (needed, free): titles, posters and where to watch something.
2. **What you have at home**: Plex, Jellyfin or Kodi.
3. **Who you are**: so WhatshIT knows whose watch status it is.
4. **Requests**: Radarr and Sonarr.
5. **Extras**: ratings, streaming apps and IPTV.
6. **Done**: fetch your library and add housemates.

Skipped something? Everything is also under **Settings**, **Connections**, with the button **Go through it step by step**.

<br clear="right">

## Connections

Pick what you use and leave the rest empty.

| Connection | What you get | What you fill in | Where to find it |
| --- | --- | --- | --- |
| **TMDB** (needed) | Search, posters, calendar, streaming services | Key | Free account at [themoviedb.org](https://www.themoviedb.org), Settings, API. Both the long and the short key work |
| **Plex** | Your library, and watched status the same on both sides | `http://IP:32400` and your token | Plex Web: open a movie, ⋯, Get Info, View XML. The token is at the end of the address, after `X-Plex-Token=` |
| **Jellyfin** (up to six) | The same as with Plex, each server with a name of its own | `http://IP:8096` and an API key | Jellyfin: Dashboard, API Keys, new key |
| **Kodi** (up to six) | The same, plus **Watch on TV** | `http://IP:8080`, username and password | Kodi: Settings, Services, Control, **Allow remote control via HTTP** |
| **Radarr** | Request movies with one tap | `http://IP:7878` and API key | Radarr: Settings, General |
| **Sonarr** | Request series with one tap | `http://IP:8989` and API key | Sonarr: Settings, General |
| **OMDb** | Ratings from IMDb, Rotten Tomatoes and Metacritic | Key | Free at [omdbapi.com](https://www.omdbapi.com/apikey.aspx). Click the link in the email first |
| **Streaming links** | Streaming apps open on the title itself | Key | [rapidapi.com](https://rapidapi.com): search for **Streaming Availability** and choose the free plan |
| **IPTV** | Movies and series from your provider | Address with port, username and password | In the details from your provider (Xtream) |

Always use the IP address of the service, never `localhost`: inside a container that points to the container itself.

## After that

- **Housemates**: Settings, Users, Add user. You get a code; with it your housemate chooses their own password.
- **Android app**: open WhatshIT on your phone and go to Settings, Android app. For the TV, see the [handbook](docs/handbook.md#on-an-android-tv).
- **Sharing with people outside your home**: open a list and choose **Invite**. This is how you put [only your shared lists on the internet](docs/handbook.md#only-shared-lists-over-the-internet); the rest stays at home.
- **Updating**: `git pull && docker compose up -d --build`, or on Proxmox `bash whatshit-lxc.sh update`. Your data is kept.
- **Backup**: copy the `data` folder. It also contains your keys, so keep it safe.

## Learn more

All features, settings, the API and solutions to problems are in the [handbook](docs/handbook.md). If a connection does not work, look under [Troubleshooting](docs/handbook.md#troubleshooting) first. Found a security problem? See [SECURITY.md](SECURITY.md).

## License

WhatshIT is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, the license requires you to offer its users the source code of your version; see the license for the exact terms.

## Sources

This product uses the TMDB API but is not endorsed or certified by TMDB. Information about streaming services comes from [JustWatch](https://www.justwatch.com), via TMDB. The titles and posters in the pictures are invented. The fonts Bricolage Grotesque and Instrument Sans (SIL Open Font License) are in `public/fonts`, together with their licences.
