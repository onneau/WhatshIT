# WhatshIT

A fast, self-hosted tracker for movies and series, for the whole household. Everyone keeps their own watchlist and watch history, which is synchronised both ways with Plex, Jellyfin and Kodi. A release calendar shows when a new season or movie comes out, and with Radarr and Sonarr you request a title straight away.

Everything you see comes from a local SQLite database, so it is fast. WhatshIT runs on Node 22 without any npm packages. The interface is in English, with Dutch as a translation (set `LANGUAGE=nl`); other languages can be added as a JSON file in `public/locales`.

WhatshIT is a **web application**: you use it in the browser of your phone, tablet or computer, without installing anything, and the page adapts to the screen. All features are in the website. The Android app is a **complement**, not a requirement (see [On phone and tablet](#on-phone-and-tablet)). Anyone with an iPhone, iPad or Mac simply uses WhatshIT in Safari or another browser and does not miss any feature of WhatshIT itself.

## What it does

- **Multiple users** with their own watchlist, watched status and resume point. The library is shared.
- **Lists that each answer one question:** WhatshIT (what *you* want to watch), In progress, Library (what you have at home), Requested (being downloaded), Watched and Not interested. In addition, your own lists, which you can share with users and complete together, or share with anyone through a secret link (with suggestions that you approve).
- **Writing back.** Marking a title as watched also marks it on Plex, Jellyfin and Kodi, with the place where you left off.
- **Release calendar and where to watch.** New seasons and movies, with the streaming services in the countries you choose (by default the United States, the United Kingdom and the Netherlands, via TMDB).
- **Watch button.** Finds out where you can watch (Plex, Jellyfin, Kodi, IPTV or a streaming service) and picks the right episode for a series. In the Android app it opens the right app straight away, in a browser the web page of the source.
- **Requests** to Radarr and Sonarr, **trailers**, spoiler-free **recaps** and **ratings** from IMDb, Rotten Tomatoes and Metacritic (optional).
- **IPTV (optional).** Xtream or m3u sources, for the admin and for each user separately.
- **Android app (complement)** for phone and Android TV, with arrow-key control on the TV. On other devices you use the website.

The full description of all features, Kodi, IPTV, the TV app and the API is in the [handbook](docs/handbook.md).

## Installation

You need a free **TMDB key**: create an account at [themoviedb.org](https://www.themoviedb.org), go to Settings, API, and copy the "API Read Access Token" (long text) or the "API Key" (short text). Then pick one of three ways.

### Docker (recommended)

```
git clone https://github.com/onneau/WhatshIT.git
cd WhatshIT
cp .env.example .env
nano .env                         # fill in TMDB_API_KEY
docker compose up -d --build
```

Then open `http://IP-OF-YOUR-SERVER:8686`. The database goes in the `data` folder.

### Proxmox (own LXC container)

Run this on the Proxmox host:

```
curl -fsSL https://raw.githubusercontent.com/onneau/WhatshIT/main/proxmox/whatshit-lxc.sh -o whatshit-lxc.sh
bash whatshit-lxc.sh
```

The script asks a few questions (Enter picks the default), creates a Debian container (512 MB, 8 GB disk) with Node 22 and WhatshIT, checks your TMDB key and shows the address at the end. You can update later with `bash whatshit-lxc.sh update`, or inside the container with `whatshit-update`; that first makes a copy of the database and rolls back if the start fails.

### Without Docker

You need Node 22.13 or newer.

```
git clone https://github.com/onneau/WhatshIT.git
cd WhatshIT
cp .env.example .env              # fill in TMDB_API_KEY
node --env-file=.env server.js
```

Run it as a service (for example with systemd) and set `DATA_DIR` to a fixed folder, otherwise the database lives in `./data`.

### Logging in for the first time

WhatshIT has its own accounts. On the first start there is a **setup code** in the server log (Docker: `docker logs whatshit`, Proxmox: `pct exec CONTAINER-ID -- journalctl -u whatshit -n 30`, otherwise the terminal). Open WhatshIT in the browser, enter that code and choose your password (at least 10 characters). That makes you the admin. Then choose **Sync** at the top right; the first sync can take a few minutes with a large library.

### Updating

Docker: `git pull` and `docker compose up -d --build`. Proxmox: see above. Your `.env` and the `data` folder are kept; the database is converted on startup, even if you skip versions.

## Configuration

### Connections in the app

Only `TMDB_API_KEY` is required. Everything else you set as admin under **Settings, Connections**: pick a service, enter the address and key and choose **Save and test**. WhatshIT checks straight away whether it works, no restart is needed, and keys are never shown again. What you enter there takes precedence over `.env`.

| Connection | What for | What you need |
| --- | --- | --- |
| TMDB | Search, posters, streaming services, calendar (required) | Free key from themoviedb.org |
| Plex | Read and write back library and watch history | Address and the owner's token; each user enters their own token under Settings, Account |
| Jellyfin | Same | Address and an API key (Dashboard, API keys) |
| Kodi | Library, watch status and playing on the TV; up to six Kodis (TV, tablet, Shield), each with its own name | Address, user and password; turn on "Allow remote control via HTTP" in Kodi |
| Radarr, Sonarr | Request titles and see what has arrived | Address and API key (Settings, General) |
| OMDb | Ratings from IMDb, Rotten Tomatoes, Metacritic | Free key from omdbapi.com |
| Streaming links | The Watch button opens a streaming app on the title itself | RapidAPI key for "Streaming Availability" (free plan) |
| IPTV | Movie and series list from your provider | Xtream address (up to and including the port), user and password |

For addresses, use the service's IP address with the port, for example `http://192.168.1.10:8989`, not `localhost`: inside a container that points to the container itself.

### Settings in `.env`

The full list with explanations is in [`.env.example`](.env.example). You can only set these values there, because a mistake makes the server unreachable or weakens security:

| Variable | Purpose |
| --- | --- |
| `PORT` | Port of the server (default 8686) |
| `DATA_DIR` | Folder for the database and logos (default `./data`; in Docker `/data`) |
| `SYNC_INTERVAL_MINUTES` | How often to sync automatically (default 60; 0 = manual only) |
| `DEFAULT_USER` | Name of the first user |
| `TRUST_PROXY` | Set to `1` if WhatshIT is behind a reverse proxy |
| `ALLOWED_ORIGINS` | Public address, if your proxy changes the `Host` |
| `PUBLIC_URL` | Public address for the links with which you share lists (for example `https://whatshit.example.com`) |
| `SHARE_PORT` | Port on which only shared lists exist, once you switch that on in the app (default the port of the server plus 1: 8687) |
| `SHARE_LINKS_ALLOW_PRIVATE` | `1` allows fetching a list from a link at an address on your own network (two installations in the same network) |
| `TRUSTED_USER_HEADER` | Let a proxy such as Authelia handle logging in (for example `Remote-User`) |
| `TV_PROFILES` | "Who's watching?" on the TV (1 = on, 0 = off) |
| `IPTV_USER_SOURCES` | Number of own IPTV sources per user (default 3; 0 = admin only) |
| `IPTV_MAX_STREAMS` | How many IPTV titles your subscription allows at the same time (0 or empty = not watched); can also be filled in under Settings |
| `IPTV_REFRESH_AT` | Time of day (server time) of the daily IPTV update (default 16:00); can also be filled in under Settings |

### Users

An **admin** manages users, connections and server settings; a **user** has their own watchlist, history and own IPTV. Watching through the admin's Kodi and requesting from Radarr and Sonarr are switched on or off by the admin per person. You add someone under **Settings, Users**: WhatshIT creates a one-time code that you pass on, and that person chooses their own password. Lost a password? Create a new code for that user, or for the admin on the server: `docker exec whatshit node server.js --code`.

### Over the internet

Only put WhatshIT on the internet **behind https**: a reverse proxy (Nginx Proxy Manager, Caddy, Traefik) with a valid certificate, `TRUST_PROXY=1`, and WhatshIT itself not directly reachable. Passwords are stored as a hash, sessions are `HttpOnly` and `SameSite=Strict`, and too many wrong attempts cause a temporary lockout. Kodi talks without encryption: only make Kodi reachable on your own network, with a password. More details are in the handbook under "Safely over the internet".

### Backup

Copy the `data` folder (it contains `whatshit.db`). A backup also contains the keys of your connections, so keep it as carefully as your `.env`.

## On phone and tablet

WhatshIT is a website: open the address of your server in the browser. On an **iPhone or iPad** that works in Safari (or another browser) with all features of WhatshIT: lists, calendar, synchronisation and write-back, requests, accounts, the Watch button and **Play on the TV** (Kodi). If you want it as an app on your home screen, choose Share, **Add to Home Screen**: it gets its own icon and opens without an address bar. Outside your own network you put WhatshIT behind https (see [Over the internet](#over-the-internet)).

A browser cannot do a few things that the Android app can: open the app of Plex, Jellyfin or a streaming service directly, and choose a player on the device. On an Apple device the Watch button therefore opens the web page of the source (and, with a key for Streaming links, the page of the title at the streaming service). An iPhone does not play MKV files in the browser, so next to **Open stream here** an IPTV stream has the buttons **Open in VLC** and **Open in Infuse**. You install those apps yourself from the App Store. Or choose **Play on the TV** (Kodi).

## Android app

The Android app is a **complement** to the website, not a replacement. The `android` folder contains a thin app (only the Android framework) for your own WhatshIT, for phone and Android TV. It opens the right player or streaming app with one tap, has a quit button, a wifi-only switch and can update itself from your own server (Settings, Android app). How to install and build it is in [`android/README.md`](android/README.md) and in the handbook.

## Troubleshooting

Open **Sync** at the top right: it shows per source whether it worked and what went wrong. The admin finds more under **Settings, Log**. Most problems are a wrong address (use the IP address with the port, not `localhost`) or an invalid key. The handbook has a table of messages and solutions.

## Development

```
node --env-file=.env server.js     # start
node test/run.js                   # the test suite against fake versions of TMDB, Plex, Jellyfin, Sonarr, Radarr, Kodi and IPTV
node test/perf.js                  # speed test
```

The code is in `server.js` and `src/` (server), `public/` (website, no build step), `android/` and `proxmox/`.

## License

WhatshIT is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, the license requires you to offer its users the source code of your version; see the license for the exact terms.

## Sources

This product uses the TMDB API but is not endorsed or certified by TMDB. Information about streaming services comes from [JustWatch](https://www.justwatch.com), via TMDB. The fonts Bricolage Grotesque and Instrument Sans (SIL Open Font License) are in `public/fonts`, together with their licences.
