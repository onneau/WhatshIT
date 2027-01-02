# WhatshIT: handbook

This is the full handbook. A short introduction to installation and configuration is in the [README](../README.md).

A fast, self-hosted tracker for movies and series, for the whole household. Everyone keeps their own watchlist and watch history, including where you left off. It is synchronised both ways with Plex and Jellyfin. A release calendar shows when a new season starts or a movie appears on a streaming service, with the services in the Netherlands, the United Kingdom and the United States. You can fill Sonarr and Radarr straight from it.

**WhatshIT is meant to keep track of what you watch, from any source:** Plex, Jellyfin, Kodi, IPTV, a streaming service, the cinema or a DVD. Where WhatshIT can see it (Plex, Jellyfin, Kodi and VLC) it keeps track of what you watched and where you left off itself; with any other source you tick the title off yourself, or WhatshIT asks you afterwards (*Finished watching?*). That way everything you watch is in one place, even if the title is in no library at all. WhatshIT is not a media player: it operates the players and apps you already have.

Everything you see comes from a local database. That is why it is fast: with 5000 titles and three users, the library, calendar and history come out of the database in about 20 milliseconds (measured with `node test/perf.js`).

## What it does

- **Multiple users.** Each person has their own watchlist, watched status and resume point. The library, Sonarr and Radarr are shared.
- **Writing back.** Marking a movie or episode as watched in WhatshIT also marks it on Plex, Jellyfin and Kodi, for that person. The same goes for the place where you left off.
- **Release calendar.** New seasons, next episodes and movies (digital, and in the cinema for one country), with for each title on which streaming service in which country. Everyone has a calendar of their own lists; the calendar of the whole house is a permission that the admin gives.
- **What shall I watch?** A suggestion by type (movies, series or documentaries), genre, theme and the language you like. See *A suggestion* below.
- **Themes.** At **What shall I watch?** you can also choose a theme: true crime, history, based on a true story, nature, biographies, World War II, space, sports, music, food and cooking, travel, politics, heists, mafia, time travel, dystopia, superheroes and zombies, for movies, series or both. You choose documentaries under **Type**, and you can combine them with any theme and any genre. What you have already handled is left out, as elsewhere in Discover.
- **Where to watch.** For every title you see the services per country: streaming, free, with ads, rent and buy. Your own country is open; the other countries are folded, also under **Watch**.
- **Watch.** The **Watch** button finds out where you can start a movie or episode: in your own Plex or Jellyfin, or on a streaming service. For a series, WhatshIT picks the episode where you left off, or the next one. In the **Android app** that button opens Plex, Jellyfin or the streaming app straight away. At the top you choose under **Watch on** where it should happen: on this device or on a TV. After that, every source shows only what is possible there. With **Watch on TV**, the movie or episode starts on your Kodi, at the place where you left off (see Kodi below). The options appear per source as soon as they are there: what is known immediately (the streaming services, the episode) is shown at once, and Plex, Jellyfin, Kodi, your IPTV provider and the direct links join in as they respond. A source that does not respond does not hold up the rest: after a few seconds there is a message. Clicking **Watch** (and Lists, Trailer or Recap) jumps straight to the panel that opens. If there is a resume point, the button shows where you left off, for example *continue at S01E03 · 10:00*.
- **IPTV.** If you have an IPTV subscription with an Xtream login, WhatshIT reads your provider's movie and series list and shows on a title that it is there (label **In IPTV**). With **Watch** you play it on Kodi or in a video player on your phone (see IPTV below). The IPTV from Settings belongs to the admin; each user can add their own Xtream login or m3u list next to it, which only they see.
- **Discover, Watchlist, Lists, Calendar**: search via TMDB and everything from Plex, Jellyfin, Kodi, Sonarr and Radarr. Under **Watchlist** are your standard lists, each answering one question, as tabs in a second row under the main tabs, with the count behind each tab. They no longer overlap, so a filter is no longer needed to tell them apart:
  - **Personal**: your watchlist, what *you* want to watch. You put titles on it yourself (or request them, see below). When you watch a title, it drops off your watchlist by itself and you find it under Watched; if you then put it back on your watchlist, it stays. Every user has their own watchlist.
  - **In progress**: what you are in the middle of: movies you started and series of which you saw part. If WhatshIT knows how far you got (from VLC, Kodi, Plex or Jellyfin, or from the minute you fill in yourself at *Finished watching?*), the title is here right away and can no longer be found in Discover, also on the screen you were just looking at.
  - **Library**: what you have at home, meaning what **is present as a file**: in Plex, Jellyfin or Kodi, or already downloaded in Radarr or Sonarr. A title without a file does not count (see *What counts as present* below). Here you can filter on **Still to watch** (nothing seen, or a series you saw part of) and on source (Plex, Jellyfin, Kodi). This is shared by the whole household.
  - **Requested**: requested in Radarr or Sonarr with nothing downloaded yet (so it is being downloaded). As soon as there is a file, it moves to the library. Also shared by the whole household. The filter there hides what you have already watched yourself (**Still to watch**), or shows only that: **Watched, waiting for more** (series you watched completely and that are still running according to TMDB) and **Watched, and it has ended** (series that have ended or were cancelled according to TMDB, and films).
  - **Watched**: what you watched, as titles or **By day** (the former History).
  - **Not interested**: what you hid in Discover. With the plus you put a title back.
  - **Lists** (a tab of its own) are your own lists, such as *Watching with a friend* or *Movie night*, which you can share and fill together. A title may be on several lists at once.
  Above each list is one line of explanation. Old links (`#library`, `#watchlist`, `#wanted`, `#history`, `#mine/gewenst`) still work: they go to the right list under Watchlist.
- **Requesting puts the title on your watchlist.** If you request a movie or series at Radarr or Sonarr, it also goes on *your* watchlist, so you do not lose track of it until it arrives. Under Requested it is shown to everyone, so the same title is then on your watchlist and under Requested: the watchlist is what *you* want to watch, Requested is what is still being downloaded.
- **Discover only shows what has not been dealt with yet.** In Trending, Popular movies and Popular series, WhatshIT automatically leaves out what is already in your library (Plex, Jellyfin or Kodi), what is at Radarr or Sonarr (requested or arrived), what is on your watchlist or in one of your own lists, what you already watched or started watching and what you hid. If a page is nearly empty as a result, WhatshIT keeps looking by itself, up to 10 pages. Search always shows everything, with each title's status.
- **Back to top.** Once you have scrolled a long way down, a round button with an upward arrow appears at the bottom right: one tap and you are back at the top. It is not there on the TV.
- **Not interested and already watched.** In Discover you hide a title with the cross on the card, for yourself only. With the tick under the cross you mark a title you had not tracked as watched (for a series: all episodes). Both work immediately: the card disappears at once and the message has a button to undo it (or look under **Watchlist**, **Not interested**: everything you hid is there). The tick only appears on titles you have not seen anything of yet, because undoing it would otherwise wipe your progress.
- **Several titles at once.** Hold a card in Discover (on the TV: hold **OK**) and choose **Select**. That card then has a tick, and a tap on another card puts one there too, and with the bar at the bottom you mark everything you chose as **Watched** or **Not interested** in one go, up to 100 titles. The message has an undo button again. On a TV, **OK** puts the tick, **Back** takes you to the bar and **Back** once more stops choosing.
- **New on streaming.** In Discover, choose **New on streaming** under **Filter** and, if you like, one service, such as Netflix or Videoland. The well-known services come first; **Show all** also shows the smaller ones that TMDB knows for your country and where you can watch without paying per title. You always see 30 titles at a time, at every service; **Load more** adds another 30. What you have already watched, what is on your watchlist or in a list of your own and the languages you hide are already left out of that. KIJK, NLZIET and Ziggo GO are only there if TMDB knows them. With a key for **Streaming links** (Settings, Connections) you see what the services added last, with the date and also new seasons. WhatshIT asks for that at most once a day per choice. After that the list goes on with the newest titles that the service has. Without a key you see the newest titles that a service has, by the date they came out: TMDB does not know since when a title has been there.
- **Hiding languages in Discover.** If you do not want to see Korean movies, for example, tap **Filter** in Discover and open **Hide languages**. Tap every language you do not want to see; they are saved together. At the top you choose whether that applies to movies and series, movies only or series only. It also applies to **New on streaming**. Holding a card in that language works too. It is about the language something was made in. It only applies to you; searching still finds everything, and your library and lists do not change.
- **Search for an actor.** Type a name in the search field and choose the actor at the top of the results. You then see all movies and series with that actor and the role, the best known first. With **Filter** you choose movies or series, what you still have to watch or another order. If you tap an actor on the page of a title, you get to the same page. Talk shows and other appearances as themselves are not included. This comes from TMDB.
- **Film collections.** If a movie belongs to a collection (such as James Bond or Austin Powers), its page has a row with all parts, in the order in which they came out. **Show all** opens the collection itself, with how many parts you watched, what is at home and what is requested. There you put everything, or only what is missing, on your watchlist in one go, or request what is missing from Radarr. WhatshIT asks for confirmation first and mentions the number of movies. If you search for the name, the collection is at the top. This comes from TMDB and only exists for movies.
- **Long press: quick processing.** Hold your finger on a card (in Discover, under Watchlist, in one of your own lists or in the search results) for half a second and a menu opens to process the title without opening it: **Mark as watched** (or unwatched), **Add to your watchlist** (or remove it), **Add to a list…** (choose one or more of your own lists, the menu then stays open), **Not interested** (or interested again), **Request at Radarr or Sonarr** (only for those who may, and if the title is not there yet; it then also goes on your watchlist) and **Open details**. At the top it shows what has already been done with the title. The card adapts at once and disappears when it no longer belongs in the view (in Discover what has been dealt with, on the watchlist what has been removed, under In progress what is no longer half watched, in a list what has been taken out, or with a filter). Every choice reports what happened, with **Undo** where that is safe. For a title you were already halfway through, the menu first asks for confirmation when marking as watched, and there is no undo, because that would wipe your progress. It works in the Android app (no new app needed), in the browser with a right click, and on a TV by **holding OK** (half a second) or with the **menu key** of the remote; a short OK opens the title as always. Scrolling with your finger or letting go before that half second opens nothing.
- **Menu on the phone.** Discover, Watchlist, Lists and Calendar are at the bottom of the screen. Your profile picture at the top right takes you to **Settings**. On a computer, tablet and TV all parts are at the top.
- **One button Filter.** Above every list is one row, the same on every tab, also for search results, Lists and the log. With **Filter** you choose type, status, source and order, and look for a title within the list, and you see at once how many titles are left. What is on stays visible, and the cross takes it off. What you choose in Discover, Watchlist, your own lists and the calendar (type, status, source, order) is remembered per user on that device, also when you close the app. Only the text you look for is empty again afterwards.
- **Actors.** For a movie or series, the main actors (name, role and photo, from TMDB) are shown in a row under the description.
- **Buttons.** In the detail screen, **Watch** spans the full width. Below it are **Watched**, **Watchlist**, **List** and **More**. Under **More** you find the episodes (for a series: it jumps to the season you are in), the trailer, the recap, clearing the resume point, requesting from Radarr or Sonarr, Watched together and Not interested. When you tap **Watch**, the streaming services are in that panel and not a second time below it.
- **Trailer and recap.** Under **More**, a title has a **Trailer** (the best YouTube video, in your language if there is one, otherwise in English or in the language of the title itself) with **Share link**, and for a series you partly watched **Recap**: a short summary of the last episodes you saw, without spoilers, plus a search for a recap video. Both are always there: if TMDB has no trailer, or it is a movie or a series of which you have not watched anything yet, WhatshIT searches on YouTube. A recap video can contain spoilers then. Only what still has to come out has no recap.
- **Settings in submenus.** At the top of Settings is a bar with sections: **Account** (name, password, PIN, profile picture, Plex token), **View** (cards per row, and for the admin the logos), **IPTV** (the provider of the household, your own sources and who is watching), **Kodi and TV** (everything about TVs and Kodi in one place, with for each part who it is for: for the admin your TVs with their status, your Kodi's, the add-on and the devices that know you; for everybody linking a TV with your phone), **Android app** (wifi, updating, server address; only in the app or if there is an app to download), and for the admin **Users** and **Connections**, and **About**. Each section has its own address (for example `#settings/koppelingen`), so Back and refresh bring you to the same section again.
- **Logos.** Under Settings, View, Logos you choose a logo for IMDb, Rotten Tomatoes, Metacritic and Kodi yourself (svg, png or webp, at most 300 kB). The ratings and the Kodi buttons then show that logo; without a logo a rating shows the name of the service. WhatshIT contains no logos itself. For Kodi and VLC, and for Plex, Jellyfin, Sonarr and Radarr if you use them, your server fetches the icon from their website and keeps it. You see them on the buttons and at the labels on the page of a title; if that fails, you see the first letter. The files are in the `logos` folder in your data folder (so also in your backup). Choosing files works in your phone's browser, not in the Android app.
- **Inviting people to a list.** You invite someone by name, with a link of their own and a one-time code. That person sees the list, adds titles and marks what they watched. If they have WhatshIT of their own, the list stays the same on both servers (see [Inviting people to a list](#inviting-people-to-a-list)).
- **Switching users.** Tap your name or picture at the top right and choose who is watching. The first time you log in on that device with name and password; after that switching is one tap. If you do not want everyone on that device to be able to choose your profile, set a **PIN** of four digits under Settings, Account. After five wrong attempts the profile disappears from that device and you log in there with your password again. The admin always needs a PIN or a code.
- **Film collections on your watchlist.** If two or more films of the same collection (such as James Bond) are on your watchlist, they are one card together with the number on it. It opens the whole collection. Rather have them apart? Choose **Filter**, **Film collections**, **Separately**. If you look for a title within the list, you always see the films separately. Films that were already on your watchlist are grouped after the next synchronisation.
- **Where is it?** The page of a title shows at once whether it is at a streaming service in your country, and whether it is in Kodi, Jellyfin, Plex, on your file server or with your IPTV. **Watch** keeps the same order: first the official streaming service, then Kodi, Jellyfin and Plex, then your file server and IPTV last.
- **Profile picture.** Every user has a picture next to their name: by default a coloured letter, or pick one from a set of drawings in six colours, or upload a picture of your own (see [Choosing a profile picture](#choosing-a-profile-picture)).
- **Extra sources besides TMDB.** Ratings from IMDb, Rotten Tomatoes and Metacritic (via OMDb, free key, optional) and the air time and channel of the next episode (via TVmaze, no key). If a description is missing in your language, WhatshIT shows the English one, with a note.
- Your own API (see below) for your own scripts.

## Installing

You need Docker (for example Container Manager on a Synology). You enter keys and addresses in the app afterwards.

1. **Prepare a folder.** Fetch WhatshIT with `git clone` (or download and unzip the zip) into, for example, `/volume1/docker/whatshit`.
2. **Create a TMDB key (later is fine too).** Create a free account at themoviedb.org and go to Settings, API. Copy the "API Read Access Token" (long text) or the "API Key" (short text). WhatshIT asks for it after you log in.
3. **Settings file.** Copy `.env.example` to `.env`. The file has to be there, but you do not have to fill in anything.
   ```
   cd /volume1/docker/whatshit
   cp .env.example .env
   ```
   If you do fill in something, use the IP address of your server for the addresses, for example `http://192.168.1.10:8989`, not `localhost`.
4. **Start.**
   ```
   sudo docker compose up -d --build
   ```
   Or in Container Manager: Project, Create, and choose the `whatshit` folder.
5. **Open it.** Go to `http://IP-OF-YOUR-SERVER:8686`. You need the setup code from the log (`docker logs whatshit`). After that WhatshIT walks you through the rest, see [Setting up step by step](#setting-up-step-by-step).

The first sync can take a few minutes with a large library, because the posters, details and streaming services of every title are fetched from TMDB. After that it is fast.

### Installing on Proxmox (without Docker)

If you run Proxmox, `proxmox/whatshit-lxc.sh` creates an LXC container itself (Debian, 512 MB, 8 GB disk), puts Node 22 and WhatshIT in it, and starts the service. You may press Enter at every question; you go through the connections in the app afterwards.

1. **Fetch the script.** On Proxmox open the Shell (node, Shell) and paste:
   ```
   curl -fsSL https://raw.githubusercontent.com/onneau/WhatshIT/main/proxmox/whatshit-lxc.sh -o whatshit-lxc.sh
   ```
   If you use your own copy (fork) or a private repository, replace `onneau/WhatshIT` with your `owner/name` (and set `WI_REPO=owner/name` for the script). A private repository additionally needs a GitHub token with read access (*Fine-grained token*, only that repository, **Contents: Read-only**); give that to the script with `WI_GH_TOKEN=...`.
2. **Start.**
   ```
   bash whatshit-lxc.sh
   ```
   The script asks a few questions (Enter picks the default), checks your TMDB key and the addresses of Plex, Jellyfin, Radarr and Sonarr, and shows the address at the end. If something fails after the container has been created, it offers to remove it again.
3. **Updating.** Later run `bash whatshit-lxc.sh update`. That first makes a copy of the database, fetches the latest version, and if the start fails puts the previous version and the database back. In the container it also works with `whatshit-update`.
4. **Update by itself every night.** Run `bash whatshit-lxc.sh auto` once on the Proxmox host. The container then updates Debian, Node and WhatshIT every night around half past four. If a new version of WhatshIT does not work, the previous one comes back, just like when you update yourself. Read the report in the container with `journalctl -u whatshit-autoupdate`. Turn it off with `bash whatshit-lxc.sh auto off`.

You fill in the connections (Plex, Jellyfin, Radarr, Sonarr) afterwards in the app, under Settings, Connections. The file `/etc/whatshit/whatshit.env` in the container (`pct enter CONTAINER-ID`, then `nano`, and `systemctl restart whatshit`) keeps working for what you already have in it. The database is in the container under `/var/lib/whatshit`; make a backup of the whole container via Backup in Proxmox. You can also fill in all questions beforehand, for example `WI_CTID=120 WI_IP=192.168.1.60/24 bash whatshit-lxc.sh`; the names are at the top of the script.

### Without Docker

You need Node 22.13 or newer.

```
git clone https://github.com/onneau/WhatshIT.git
cd WhatshIT
cp .env.example .env              # filling in is optional
node --env-file=.env server.js
```

Run it as a service (for example with systemd) and set `DATA_DIR` to a fixed folder, otherwise the database lives in `./data`.

### Setting up step by step

After you create your admin account, WhatshIT opens a step-by-step guide by itself: TMDB, Plex, Jellyfin and Kodi, who you are there, Radarr and Sonarr, and the extras. Only TMDB is needed; you may skip every other step. Under every field, **Where do I find that?** tells you how to get the address or the key, and **Save and test** says right away whether it works. At the end you fetch your library and add housemates. With **Do this later** you close the guide. You open it again under **Settings**, **Connections**, **Go through it step by step**.

### Updating from version 1

Unpack the new files over the old ones (your `.env` and the `data` folder stay) and run `sudo docker compose up -d --build`. On the first start your existing watch history and watchlist are automatically given to the first user. That is the `DEFAULT_USER` from `.env`, otherwise the name of `JELLYFIN_USER`, otherwise "Me".

**First make a copy of the `data` folder.** The database is converted and can no longer be read by version 1 afterwards.

## Filling in connections in the app

You do not have to put Plex, Jellyfin, Radarr and Sonarr in `.env`. Go to **Settings** and under **Connections** choose a service, then **Set up** (or **Edit**). Enter the address and the key and choose **Save and test**. WhatshIT checks straight away whether the connection works and says what is wrong if it does not. No restart is needed.

- **What you enter there takes precedence over `.env`.** If you empty a field, what is in `.env` applies again. Each field shows whether the value comes from `.env`.
- **Keys and tokens are never shown again.** You only see whether they are set and the last four characters. Leave the field empty to keep the key, or choose **Clear key**.
- **For Radarr and Sonarr** the test shows which quality profiles (with their number) and root folders there are. If you enter nothing, WhatshIT uses the first profile and the first folder.
- **The Plex token** you enter here is the server owner's. It also becomes the first user's token, if they do not have one yet. You enter every other person's token for that person.
- **An address without a port.** If you type only an IP address without a port, for example `http://192.168.2.10`, WhatshIT adds the usual port itself when you save and tells you: Plex `32400`, Jellyfin `8096`, Kodi `8080`, Radarr `7878` and Sonarr `8989`. This only happens for `http` with an IP address and without a path. A name (`http://plex.home`), `https`, a path and a port you type yourself (also `:80`) stay as you typed them, because that may be a reverse proxy. WhatshIT also leaves the address for your phone and that of your IPTV provider alone. An address without a port in a `.env` file is not changed.
- **Sync automatically** is there too: the number of minutes between two syncs, or 0 for manual only.
- Everything stays in the database (`data/whatshit.db`), so also after an update or restoring a backup.

Only an admin sees and changes these settings (see Logging in and users below). A few things stay in `.env` only, because a mistake there makes the server unreachable or weakens security: `PORT`, `DATA_DIR`, `TRUSTED_USER_HEADER`, `TRUST_PROXY`, `ALLOWED_ORIGINS` and `DEFAULT_USER`.

### Checking your folders

Under **Settings**, **Connections**, below **Check your folders**, WhatshIT compares the folders on your file server with Plex, Jellyfin, Kodi, Radarr and Sonarr. You see which folders have no video, where a series is between the films, and what is missing on a server. For an empty folder that Radarr or Sonarr follows, you can have it search again right away. WhatshIT only reads the names of folders and files and changes nothing, so mounting read-only is enough.

**Playing from your file server.** If a folder with a video is on none of your servers, or there is a series between the films, choose **Choose title** with that folder. A folder may belong to a film or to a series; for a series you also give the season, for files with only an episode number (`Episode 3`). The title comes into the library (badge **F**) and under **Watch** you play the file on Kodi, in VLC or in another player. WhatshIT passes the file on as it is: it is not converted, so the player must be able to handle the format. VLC on Android reports where you stopped by itself; with other players WhatshIT asks afterwards whether you finished it, as with IPTV. The address of a file works for a day and only for that one file. You can undo a link under **Played from your file server**.

WhatshIT looks below `/media` itself for a folder such as `movies` or `films` and a folder such as `series` or `tv`. If they have other names, enter them under **Folders on your file server** (or with `MEDIA_MOVIES_DIR` and `MEDIA_SERIES_DIR` in `.env`; separate several folders with a comma). In an LXC container on Proxmox you mount a storage of Proxmox like this, in the Shell of the node (`mp0` must still be free, check with `pct config CONTAINER-ID`):
```
pct set CONTAINER-ID -mp0 /mnt/pve/STORAGE,mp=/media,ro=1 && pct reboot CONTAINER-ID
```

### More than one Jellyfin server

Do you have Jellyfin on more than one server (at home and at your parents', for example)? Set up each server as its own Jellyfin. You can connect up to **six**, each with a name of its own.

1. **Set up.** Under Settings, Connections there is a card **Jellyfin 2** below Jellyfin, and as soon as that is filled in, **Jellyfin 3**, and so on. For each server enter the address and the API key and choose **Test connection**. Give each server a **name** (for example *Parents*): you see it in the library, under Watch and under Users. Without a name they are called Jellyfin, Jellyfin 2, and so on. With `.env` you use `JELLYFIN2_URL`, `JELLYFIN2_API_KEY`, `JELLYFIN2_PUBLIC_URL` and `JELLYFIN2_NAME` (and the same names with `JELLYFIN3_` up to `JELLYFIN6_`).
2. **Who you are on which server.** Every server has its own users. So under Settings, Users, Edit you choose per server who that person is there. If someone is not linked on a server, nothing is read from that server or written to it for that person, and only an admin can play through that server.
3. **Library per server.** Every server has its own numbers for the same film, so WhatshIT remembers per server what is there. A title gets the **J** badge as soon as it is on at least one Jellyfin. If you remove a server (empty its address), its titles also leave the library at the next sync.
4. **Keeping them equal.** At every sync WhatshIT reads someone's watch status on all servers where that person is linked, merges it (watched is watched; for a resume point the most recent change wins) and writes the result back to the servers that have that title. A server that does not answer keeps its library and its waiting changes; the other servers carry on as usual.
5. **Watch.** Under **Watch** every server that has the title gets a row of its own with its name, with its own buttons *Play in Jellyfin* and *Jellyfin Web*. Playing goes to the open Jellyfin app that is connected to *that* server.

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
| `IPTV_MAX_STREAMS` | How many IPTV titles your subscription allows at the same time (empty = one as soon as more people of the household use it, 0 = not watched); can also be filled in under Settings |
| `IPTV_REFRESH_AT` | When the IPTV list is read, in server time (default `16:00`). More times: `07:00,19:00`; only on some days: `16:00/67` (1 = Monday); never by itself: `off`. Can also be chosen under Settings |

## Logging in and users

WhatshIT has its own accounts. Without logging in you cannot get in; only the login screen and `/health` are open. There are two kinds of users:

| | Admin | User |
| --- | --- | --- |
| Own watchlist, history, resume points and lists | yes | yes |
| Search, discover, calendar, Watch button (Plex, Jellyfin, streaming apps) | yes | yes |
| Watching via the admin's Kodi | always | only if the admin switches it on (on by default for a new account) |
| Requesting movies and series at Radarr and Sonarr | always | only if the admin switches it on (off by default for a new account) |
| The IPTV from Settings | yes | no, that stays with the admin |
| Adding an own IPTV (Xtream or m3u) under Settings, IPTV | yes | yes, by default at most 3 sources, visible only to yourself |
| Users, connections, logos and server settings | yes | no |
| Own name, password, Plex token and logging out | yes | yes |

The first user becomes admin, also when updating from an older version. The last admin cannot be demoted, disabled or deleted.

### Logging in for the first time

At the first start nobody has a password yet. WhatshIT then puts a **setup code** in the log of the server. Get it, open WhatshIT in the browser, enter your name and the code and choose your password:

```
pct exec CONTAINER-ID -- journalctl -u whatshit -n 30 --no-pager
```

(With Docker: `sudo docker logs whatshit`.) Look for the line with `setup code`. The code works until a password has been chosen; after that it no longer exists. The password is at least 10 characters; a sentence you can remember is better than a short password with digits.

### Adding a user

Choose **Settings**, **Add user** and enter the name. WhatshIT creates a **one-time code** (valid for seven days) that you see only once, together with an **invitation link and a QR code**. You pass them on with the button **Copy with instructions** (the text starts with the link), or the user scans the QR code with the camera of their phone. The link opens WhatshIT with the name and the code already filled in: the user only has to choose a password. If the link does not work, the old way still does: open WhatshIT, choose **I received a code** and enter the name and the code. You never see a password, and the code works only once.

If somebody opens the link or the QR code on an **Android phone** that does not have the app yet, a box **Install the WhatshIT app first** appears above the form, with a button to download the newest app and a button **Open the app** for afterwards. The invitation itself is the proof: the APK otherwise stays behind the login, but whoever shows a valid invitation gets a download address that works for 15 minutes (only in the memory of the server). The code stays valid too; nothing is used up. Without the app the user can ignore the box and choose a password under it to use the website. If no app is ready on the server, the box is not there. On an **iPhone or iPad** no app is needed: the web client does everything. There the box is replaced by a short explanation: choose a password, then tap the Share button of Safari and choose **Add to Home Screen**. In the welcome screen, Apple devices get VLC and Infuse (the players that WhatshIT knows on an iPhone) instead of the Android selection.

In the link, the name and the code are behind a `#`. That part never goes to the server, so it is not in any log either, and WhatshIT removes it from the address bar at once. At home on wifi the ordinary address of your server is enough (for example `http://192.168.1.10:8686`); you do not have to set `PUBLIC_URL` for this. The website draws the QR code itself; nothing is sent to another service.

### Getting started: the welcome screen

Whoever chose their password with an invitation lands on **Welcome**. That is a short list. **VLC** is needed: as long as it is not there, you get no further than this screen. The rest you can skip. After that comes a tour of the menus. You open the list again later with **Get started: app, apps and TV** under **Settings**, **Account**; the tour is there too, and under **Settings**, **Android app**. The tour explains what every menu is for: what the cross (*Not interested*) and the tick (*Already watched*) on a poster in Discover do, what the six parts of **Watchlist** are (with the bar of parts lit) and what you can do with **Lists**: share a list with your household or with a link, let others suggest titles, and follow a list that somebody sent you.

1. **The app on your phone.** In an Android browser there is a button to download the app and a button **Open the app**; it opens the app with the address of this server already filled in. On an iPhone it explains how to put WhatshIT on the home screen. On a computer there is a QR code with the address. If you are using the app already, this tick is set already. If nothing happens after **Open the app** (the app is not there yet, or it is an older version that does not know this button), a note appears after a few seconds with what you can do.
2. **VLC.** In the Android app WhatshIT sees by itself whether VLC is there. A browser cannot see that: there you tap **VLC is installed**.
3. **Who you are in Plex and Jellyfin.** Per server you see whether you are linked. An admin can fill this in under **Settings**, **Users**; you can also enter a Plex token yourself under **Account**.
4. **Apps that are good to have.** A selection of apps that go well with WhatshIT: Plex, Jellyfin and Kodi if they belong to your WhatshIT. In the app you see which ones are installed already and you can open the rest in the Play Store; on other devices there is a link to the official download page.
5. **Your TV.** If you belong to the household, you see the TVs that others there already use. Tap **Use this TV** and you are listed at **Who's watching?**, without a code. The admin decides under **Users** who belongs to the household, and gives a TV a name there with **Change name**. Everybody who uses the TV can then choose you there; a PIN prevents that. An admin without a PIN still needs a code on the TV. A TV is called what it calls itself (*Android TV*). If the same TV has also been paired under **Open on the TV** (Settings, Kodi and TV), WhatshIT shows the name you chose there as soon as the TV has opened WhatshIT; it recognises the TV by its address on the network, which is never shown and never goes into the log. A name that the admin gave with **Change name** goes first. For another TV: see **Log in with your phone** below. This is only there if you have TV profiles switched on (`TV_PROFILES`).

For each person you also fill in:

| Field | What |
| --- | --- |
| Name | What that person is called in WhatshIT. Also the name they log in with (capitals do not matter). |
| Plex token | That person's own token, so WhatshIT reads and writes their own Plex history. See below. A user can also fill this in themselves under **Settings, Account**. |
| Jellyfin user | Choose the user from the list. No password or token is needed for that. |
| Write back | On: changes also go to Plex and Jellyfin. On by default. |
| Permissions | Admin, may watch via my Kodi, may request, belongs to the household (IPTV and TVs), sees the calendar of the house, disable account. |
| Begin with a copy of | Only for a new user: choose an existing user to start from (default **Nobody, start empty**). |

With **Test connection** you check per person whether Plex and Jellyfin work.

**A new user as a copy of another one.** Under **Begin with a copy of**, choose an existing user, for example to make a second account with everything of your first. The new user then gets a copy of their own of: watched status, resume points, watchlist, Not interested, own lists (with their titles), lists that were shared with the original user, the profile picture and the own IPTV sources. The settings and connections come along too: the Plex token, the linked Jellyfin user, write-back and the right to request. What does not come along: the password (the new user gets a code of their own), sessions, what is still waiting to be written back, lists that the original user shared with others, and the **link with Kodi**. The watched status of Kodi stays with one user (and so does this right). The new user is an ordinary user, unless you tick Administrator under Rights; the original user stays as they were. Note: if two users share one IPTV login, your provider counts that as two connections. After that the two accounts are independent: what one does afterwards changes nothing for the other.

### Choosing a profile picture

Next to your name at the top right is your profile picture. By default it is a coloured circle with the first letter of your name. Under **Settings, Account, Profile picture** you choose from four kinds, each in the same way: **Letter**, **Icon** (twenty drawings of our own, each in six colours), **Poster** (what is trending now, the films and series with the most votes, the best-known cartoons, or search for a title) or **Photo** (upload your own picture). Tap a poster and it becomes your picture. The server fetches that one poster from TMDB once and keeps it itself, like an upload (so the poster is also visible on the login screen of a TV). Your browser first shrinks an uploaded picture to 256 pixels; the server only accepts png, jpeg and webp (no svg), at most 200 kB and 1024 pixels. You cannot upload on a TV; choose an icon or a poster there, or upload the picture on your phone. The administrator can change someone else's picture under **Users, Edit**. A picture is only visible to logged-in users (and on a TV to the profiles of that device), not to visitors of a share link.

**Forgot your password?** Under that user choose **New code (forgot password)**. The code works for a day. Whoever uses the code is logged out on all other devices. If you are the admin yourself and can no longer get in, create a code on the server. This is the command for Proxmox (it is run as the user `whatshit`, so the database stays with that user):

```
pct exec CONTAINER-ID -- bash -c 'cd /opt/whatshit && runuser -u whatshit -- env DATA_DIR=/var/lib/whatshit NODE_NO_WARNINGS=1 node server.js --code'
```

Without a name this creates a code for the first admin; with a name after it (`--code Anna`) for that person. With Docker: `sudo docker exec whatshit node server.js --code`. Then choose **I received a code** on the login screen.

**Disabling a user** (under **Edit**, Disable account) logs them out everywhere at once and stops them logging in; nothing is deleted. **Deleting** takes the watch history, watchlist and resume points with it.

**Finding a person's Plex token.** Log in to Plex Web as that person, open a movie or episode, choose ⋯ and then "Get Info", then "View XML". The address contains `X-Plex-Token=...`. Everything after the = sign is the token. The server owner's token is already in `.env` (`PLEX_TOKEN`) and applies to the first user. Tokens are never shown to the website or returned through the API. Enter the token at **Settings, Account** (for someone else at **Settings, Users, Edit**) and never paste it into a chat or an email: it gives access to the Plex account. If `X-Plex-Token` is not in the address, it cannot be found this way in your version of Plex Web; see the Plex page *Finding an authentication token / X-Plex-Token*.

### Safely over the internet

WhatshIT is made to also be reachable over the internet, but only **behind https**. So put a reverse proxy in front of it (for example Nginx Proxy Manager, Caddy or Traefik) with a valid certificate, and set `TRUST_PROXY=1` in `.env`. What WhatshIT itself does:

- Passwords are only stored as a scrypt hash (never the password itself). An unknown name costs as much computing time as a known one, so you cannot tell which names exist, and the message on a failure is always the same.
- Too many wrong attempts cause a temporary lockout: 8 per name and 30 per address, then 15 minutes. That also applies to guessing codes.
- A session is a random number in a cookie that scripts cannot read (`HttpOnly`), that does not go along to other sites (`SameSite=Strict`) and that over https only travels over https (`Secure`). Only its hash is in the database. A session expires 30 days after last use and always after 90 days; at most 20 per person. Disabling a user, a new password via a code or **Log out on other devices** ends sessions immediately.
- Requests that change something must come from the site itself (the `Origin` check). Behind a proxy that changes the `Host`, pass `X-Forwarded-Host` along; or put the public address in `ALLOWED_ORIGINS` (for example `https://whatshit.example.com`).
- The page only loads its own scripts and only images from TMDB (`Content-Security-Policy`), cannot be put in a frame and sends `Strict-Transport-Security` over https.

What the proxy must do: handle https, pass on `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` and not rewrite the `Host`. Only set `TRUST_PROXY=1` if WhatshIT is not directly reachable, otherwise someone can make up their own address and get around the lockout. Without `TRUST_PROXY`, all visitors behind a proxy look like one address and one person can trigger the lockout for everyone.

Kodi and IPTV: Kodi talks without encryption. Only make Kodi reachable on your own network (never open to the internet) and choose a password for it. Whoever presses "Watch on TV" in WhatshIT controls your Kodi; so only give that right to people you trust.

**Behind Authelia (or another proxy with login).** Set `TRUSTED_USER_HEADER=Remote-User` in `.env`. Then your proxy decides who is watching (the login name must equal the name in WhatshIT), there is no login screen of its own and WhatshIT creates no codes. Permissions (admin, Kodi, requesting) are still kept in WhatshIT. This is only safe if WhatshIT is not directly reachable, because otherwise anyone can send that header themselves.

## Writing back to Plex and Jellyfin

WhatshIT is where everything comes together. Every sync and every action in the site keeps WhatshIT, Plex and Jellyfin equal, per user:

- **Marking as watched in WhatshIT** (movie, episode, season or whole series) writes to both servers. Only what differs is written. For a whole series this concerns the episodes that have aired. WhatshIT leaves specials (season 0) alone.
- **Marking as unwatched in WhatshIT** also removes the mark from both servers.
- **Where you left off.** The place where someone left off (for example 30:00 of 2:16:00) is read from Plex and Jellyfin. If it differs, the most recent change wins, and it is written to the other server. You see it as "Keep watching" on the title, with a button to go on from there, and as a partly filled box on an episode. With **More**, **Clear resume point** you remove it everywhere.
- **Watched on Plex or Jellyfin** arrives in WhatshIT and is passed on to the other server.
- **If writing fails** (server off, token invalid), you see a message at once and the change is already in WhatshIT. The change waits in a queue and is tried again on every sync. The Sync panel shows what is still waiting. A failed change is never reverted by a sync.

Things to know:

- **You mark as unwatched in WhatshIT.** If you remove something on Plex or Jellyfin yourself, it comes back at the next sync, because WhatshIT still knows it as watched. Sync only adds and removes nothing from WhatshIT.
- **Plex has no watch date when marking.** An episode that WhatshIT marks as watched on Plex gets the moment of writing there. Jellyfin does get the real date.
- **The first sync after linking updates everything.** What someone watched on Plex or Jellyfin is written to the other server. With a large library that is a lot of changes. If you want to see first what comes in, switch Write back off under Settings, sync, and switch it on afterwards.
- **Only titles that are on the server** are updated there. A movie that is not on Jellyfin is skipped there.

## Watching and the Android app

WhatshIT is a web application: all features are in the website and work in the browser of any device, including an iPhone, iPad or Mac. The Android app is a complement that makes opening the right app and player easier (see also [On an iPhone or iPad](#on-an-iphone-or-ipad)).

Every movie and episode has a **Watch** button. It shows where you can start the title:

- **Plex.** In the Android app, **Open in Plex** opens the movie or episode in the Plex app and starts playing it, at the place where you left off. There is also **Plex Web** for the browser.
- **Jellyfin.** If the title is in your Jellyfin and your account is linked to a Jellyfin user (the administrator does not need that), there is **Play in Jellyfin**. WhatshIT then tells an open Jellyfin app, through your Jellyfin server, what to play: exactly this movie or episode, from where you left off. In the Android app or on a TV, WhatshIT first starts the Jellyfin app and then picks the session of that device; in the browser it picks the Jellyfin app that you used most recently. This only works if the Jellyfin app can be started on that device and is logged in as your user. Some Jellyfin apps for TV ignore the start position and then start from the beginning. There is also **Jellyfin Web** for the browser. If playing fails, WhatshIT says why (for example that Jellyfin is not open), and you can still search for the title in the app yourself. If your account is not linked to a Jellyfin user, the old **Jellyfin app** button stays (start the app, search yourself).
- **Streaming services.** Per country the services where the title can be watched are listed. In the app, a tap opens the matching app if it is on your phone (services you have come first). Without extra setup that app opens on the home page and you search for the title yourself, because TMDB only knows the service and not the address of the title there. If you fill in a key for **Streaming links** under Settings, Connections, the app opens straight on the page of the movie or episode (see below). If the app is not on your phone, the title's page opens in the browser. Without a key that is the website of the service itself (for services with a search page straight away with the title filled in, otherwise the home page), and otherwise the page with all options. In a regular browser a service can then be tapped too. Apple TV, HBO Max and the TV versions of Paramount+, Hulu, Prime Video, Netflix and YouTube are recognised when they are installed on your device.
- For a series, the panel shows which episode it is. If you want another, tap the number in the list of episodes and choose **Watch**.

If WhatshIT cannot find the episode in Plex or Jellyfin (for example because it has not been imported yet), it opens the series.

**Your server's address.** A phone cannot use `localhost` or a Docker address. If the address of Plex or Jellyfin only works inside your server, also fill in the address "for your phone" (under Settings, Connections, or `PLEX_PUBLIC_URL` and `JELLYFIN_PUBLIC_URL` in `.env`) with the address your phone can reach (for example `http://192.168.2.10:32400`).

### Straight to the movie or episode in a streaming app

Under Settings, Connections there is **Streaming links**. With it WhatshIT fetches the title's address at the service, and a tap on, for example, Netflix or Disney+ opens the page of that movie or episode straight away, in that service's app. In the browser the services are then ordinary links to that page.

1. Create a free account at [rapidapi.com](https://rapidapi.com).
2. Search for **Streaming Availability** (by Movie of the Night) and choose **Subscribe** on the free plan. That is 100 requests a day and needs no payment card.
3. Copy the value of `X-RapidAPI-Key` and paste it under Streaming links in WhatshIT. Choose **Save and test**.

- It is optional. Without a key, or if the service does not respond or the daily number is used up, everything works as before: the streaming app opens on its home page. WhatshIT then says why in the panel.
- WhatshIT only sends the title's TMDB number and the country to this service, and remembers every answer for a day. A next episode of the same series therefore costs no extra request.
- **Services that TMDB does not know.** Sometimes TMDB misses a service, for example **NPO Start** for a title that is on it. With a key for Streaming links, WhatshIT adds those, per country, under Where to watch and in the Watch panel, with the link to the title right away. Only services where you watch at no extra cost are added (subscription or free), not renting or buying. If the service does not know a title under its TMDB number (a film that NPO Start has as a series, say), WhatshIT searches for it by name. That only counts for the same name and about the same year, and then costs one extra request. If there is no certain match, nothing is added. Without a key the additions from Streaming links are missing. If WhatshIT finds nothing in a country, it also looks at the same title as the other kind by itself: for a film at the series, for a series at the film (same name, at most a year apart). It then says **Offered as a series** (or **as a film**), with a button to that title. This also works without a key, with what TMDB knows.
- **Search Dutch services yourself.** Not every service passes on what it has; KIJK, for example, is in neither of the two lists. That is why the **Watch** panel also has buttons for NPO Start, KIJK, Videoland, NLZIET, Pathé Thuis, SkyShowtime, Viaplay, Ziggo GO and CineMember, without the services that were already found. On the website NPO Start and Pathé Thuis search for the title right away; with the others the app or the front page opens and you search yourself. This block is only there when the Netherlands is one of your countries (`REGIONS`). Pathé Thuis and CineMember are only there for films. The logos come from TMDB. If TMDB does not know a service (such as KIJK), your own server fetches the icon from the website of that service once and keeps it in the data folder. If that does not work, you see the first letter.
- **Your own watch link.** Do you know where to watch a title yourself, but no list knows it? Open the **Watch** panel, choose **Add your own link** and paste the address of the page, for example `npo.nl/start/serie/…` (without `https://` is fine too). A button **Open NPO Start** (or the name of the site, or a name you give it yourself) appears under Watch and under Where to watch. Every user sees the link; whoever added it and the administrator can remove it with ×. A title can have at most eight own links. The server only keeps the address and never opens it itself; only `http` and `https` without a user name in the address are accepted. If you have a film and a series with the same name (a nature documentary that exists as a film and as a series, say), those are two titles: a link belongs to one of them. If there is nothing, the Watch panel explains why (no key for Streaming links, or that service does not know the title either).
- For a series WhatshIT uses the episode's page, otherwise the season's, otherwise the series'. The service gives no numbers, only an order. If the number of seasons or episodes does not match TMDB, WhatshIT does not guess and opens the series.
- Whether an app opens a particular address itself is up to the app. If that fails, WhatshIT opens the app on its home page.

### Finished watching?

WhatshIT does not know what you watched in an IPTV stream or in a streaming app (HBO Max, Videoland, Netflix and the like). So it asks afterwards, and only this: **Finished watching?**

- **Yes, finished** puts the movie or episode on Watched.
- **No** lets you enter the minute you got to (**Minutes watched**). That minute is then kept as the point where you stopped, and the title shows under In progress. For an IPTV stream a guessed number is already filled in (see below): change it if it is not right. If you leave the field empty or choose **Skip**, nothing is recorded. A title that is already on Watched gets no minute: mark it unwatched first.
- If you close the window with Escape (or Back), nothing is recorded and WhatshIT does not ask again.

When the question comes:

- **IPTV** (played in Kodi, or a stream in a player on this device): the video passes through WhatshIT, so WhatshIT sees it stop. If it plays on Kodi, WhatshIT asks Kodi whether it has really stopped, and the question comes within a few seconds. With another player it takes about ten seconds (a player asks again for a moment when you seek). If you come back to WhatshIT on the same device, the question comes at once, also on the TV: there is no need to start the app again for that. If it is only paused, choose **Later**: the question comes back when you have watched on. The question comes, as soon as you have WhatshIT open or go back to it. If the stream lasted less than a minute, nothing was watched and no question follows. If the provider cuts the connection because you paused, WhatshIT waits one minute before asking (or until Kodi says that it has stopped). What WhatshIT remembers lives only in the memory of the server: after a restart it no longer asks.
- **IPTV, watched to the end.** If the file was sent to the player all the way to its end and the viewing lasted long enough (at least half of what was left to watch from the starting point, and twenty minutes if the running time is not known), WhatshIT knows you watched it to the end. It then puts the movie or episode on Watched by itself, with Kodi too (where an old resume point disappears) and also when WhatshIT is not open, and shows a message as soon as you open it again. No question follows. A player that takes in the whole file within a few minutes, or only reads the end to see the index, does not count. If the provider cuts the connection after the last byte, it does not wait longer than usual.
- **IPTV, the estimated minute.** WhatshIT does not know what the player shows on screen, but it does know how much of the file was sent to the player. That part of the running time is the estimated minute. It is an estimate: a player reads a little ahead, and a film is not the same size everywhere, so expect it to be some minutes off. If the player did not seek and took everything in within a short time, the estimate does not go further than the time the stream was open. Without a known running time or file length (a stream without an end) there is no estimate.
- **Streaming apps:** these do not go through WhatshIT, so it cannot see you stop. WhatshIT remembers on the device itself that you opened the app from Watch and asks as soon as you come back **at least three minutes later**. For a series it is about the episode that Watch was showing.
- **YouTube on the TV.** WhatshIT first asks whether you want to choose a profile in YouTube. If you do, YouTube opens without a video. Choose an account (or your profile picture at the top left; as a guest YouTube asks you to log in), go back to WhatshIT with Back and start the video. YouTube does not tell other apps how far you watched. If you open a title with your own YouTube link, WhatshIT therefore asks **Finished watching?** afterwards, and how many minutes. On a phone and computer the video starts there the next time; on a TV you see at which time you were.
- **NPO Start on the TV.** The TV app of NPO Start first asks who is watching and then forgets which title was asked for: you end up on its front page. That happens inside that app, WhatshIT cannot change it. If you go back to WhatshIT within three minutes, it asks whether to **open** the title **again**. The profile has then already been chosen.
- **Plex, Jellyfin and Kodi** from your library are outside this: WhatshIT reads the watch status there itself.

### Opening on the TV

Choose a title on your phone, tablet or computer (also on an iPhone) and open it on a Shield or another TV with Android TV or Google TV. Nothing has to be installed on the TV: WhatshIT talks to the TV the way the remote in the Google TV app does.

1. **Pairing (admin, once per TV).** Switch on the TV and go to **Settings**, **Kodi and TV**, **Your TVs**. Enter a name and the IP address of the TV. The TV shows six characters (digits and the letters A to F); type those in WhatshIT. Reserve the address of the TV in your router, so that it stays the same.
2. **Who may do it?** Only the admin, until you give someone **May open titles on the TV** under **Users**.
3. **Opening.** Choose **Watch** at a title and then the TV under **Open on**. Tap a streaming service, Plex or Jellyfin and it opens on the TV. WhatshIT remembers your choice on that device.

**Overview per TV.** Each paired TV (Settings, Kodi and TV, Your TVs) shows what belongs to it: that it is paired, which Kodi runs on it (a Kodi with the address of the TV), and whether the WhatshIT app has been seen on the TV and when it was last used. **Test Kodi** tries that Kodi at once. If the app is not there, a warning says so: without the app, Kodi is started through the Play Store, and that no longer works on many TVs.

If the TV is off, WhatshIT switches it on first. **Watch on TV** also starts Kodi itself when Kodi is not running: if the TV is paired here and has the same address as your Kodi (or it is the only TV with your only Kodi), WhatshIT switches the TV on and starts Kodi. It preferably does that through the WhatshIT app on the TV (from version 1.9.3, with a link of its own that starts Kodi), because since a Play Store update the old way (asking the Play Store to start Kodi) only opens the Play Store itself on many TVs. If the app is not there or is older, WhatshIT tries the old way. Then WhatshIT waits until Kodi answers (at most 90 seconds), then until Kodi has its home screen and has been quiet for a few seconds, and then plays. Kodi answers before its screen is ready, and playing at that moment gives a frozen or black picture. That can therefore take half a minute to a minute and a half (a TV that was off is slow); after 18 seconds the app says that Kodi is still busy. If Kodi does not start within 90 seconds, WhatshIT says so and you can open Kodi yourself and try again. The Log (Kodi) shows what the TV said, for example that it opened the Play Store instead of Kodi. If no TV is paired, the error message says that you can do that under Settings, Kodi and TV. With a key for **Streaming links** a service opens on the title itself, if the app on the TV supports that; otherwise the app opens and you see what to search for there. It only works in your own network: your server and the TV have to be able to reach each other. A device only sends which title and which service you choose, never an address of its own. For an Apple TV or an LG TV this does not exist yet.

### Play in VLC (Android)

If **VLC** is on your Android phone or TV and you have the WhatshIT app from version 1.6.0, IPTV shows the button **Play in VLC** first when **Watch on** is set to this device: before **Choose a player…**. VLC always plays on the device you are using. It starts VLC directly, from the point where you left off, and when VLC is closed it reports how far you got and how long the video is. Then WhatshIT has nothing left to ask:

- From 90% of the video (as in Kodi) the film or episode is put on Watched.
- Stopped earlier, from one minute on: that point is kept and the title shows under In progress. Next time VLC starts there.
- If the title was already on Watched and you watch it again, nothing changes.

If VLC reports nothing back (for example because of another version of VLC or of Android, or because the movie has ended), everything works as with any other player: WhatshIT sees the stream stop. If it was read to the end, the title is put on Watched by itself; otherwise WhatshIT asks **Finished watching?**, with the estimated minute. VLC has to be the regular version from Google Play or F-Droid (`org.videolan.vlc`). On an Android TV the app starts VLC separately from itself, because newer versions of VLC can otherwise close again at once there (app 1.8.0). VLC then cannot report where you stopped, so there WhatshIT estimates it from the stream and saves it at once (it can be a few minutes off). If you saw a black screen after VLC: app 1.8.1 starts the player of VLC directly, so that no empty screen of VLC stays behind. If the screen of WhatshIT stays black after you closed VLC, app 1.9.2 makes the page draw itself again as soon as you are back (not tried on a real TV yet). If the picture is black while VLC starts, VLC may be waiting for the provider: under Settings, Log switch on **Verbose logging**, start the film and look for the line *playing …: first data after …*. If that says more than a few seconds, it is the provider and not WhatshIT or VLC. For **Choose a player…** (the choice list) there is no way to hear where you stopped: other players, such as Samsung Video or players based on ExoPlayer, as far as is known do not report that back. See [Finished watching?](#finished-watching).

### On an iPhone or iPad

Open the address of your WhatshIT in Safari (or another browser). Everything WhatshIT does itself works there: lists, calendar, synchronisation, write-back, requests, accounts, the log and the API. If you want it as an app on your home screen, choose Share, **Add to Home Screen**: it gets its own icon and opens without an address bar. Outside your own network you need https (see [Safely over the internet](#safely-over-the-internet)). This is how Watch works in a browser:

- **Plex and Jellyfin.** **Plex Web** and **Jellyfin Web** open the page of the title in the browser.
- **Streaming services.** You see per country which services have the title. With a key for **Streaming links** they are links to the page of the title at the service, and services that TMDB misses (such as NPO Start) are added.
- **Kodi.** **Watch on TV** works too (choose the TV under **Watch on**), because the server sends the command to Kodi.
- **IPTV.** Safari only plays formats that Apple knows, and MKV is not one of them. That is why the iPhone has the button **Open in VLC**: it hands the address of the stream (with the signature that every stream address has) to that app, which you install yourself from the App Store. When you close the stream in VLC you go straight back to WhatshIT (not to the main menu of VLC), where the question **Finished watching?** follows. VLC on an iPhone cannot start at a given place: the button shows where you were (for example *resume at 30:00*), and you go there yourself. Or choose **Watch on TV**, which does carry on where you left off. In a browser on a computer **Open stream here** opens the stream in the browser.

Only in the Android app: opening the app of Plex, Jellyfin or a streaming service directly, choosing a player on the device, the wifi-only switch, updating itself, the quit button and the controls for Android TV.

### Installing the app

The app is in the `android` folder. It is a shell around your own WhatshIT website, with the extras a browser does not have: it remembers your server's address and can open Plex, Jellyfin and streaming apps.

1. **Let GitHub build it.** The `android` folder and the workflow `.github/workflows/android.yml` are in this repository. On every change in `android`, GitHub builds the app. You can also start it yourself: **Actions**, **Build Android app**, **Run workflow**.
2. **Fetch the APK.** The easiest way is through your own WhatshIT: open it in your phone's browser (not in the app), choose **Settings**, **Android app** and tap **Download the Android app**. The build step also puts the newest APK in the repository's `dist` folder, and your normal server update takes that along. It also works through GitHub: go to **Releases** and download `WhatshIT.apk` from the release **WhatshIT Android (latest build)** (logging in to GitHub is needed if the repository is private).
3. **Install.** Tap the downloaded file. Android asks once whether you allow this source to install apps. Turn that on.
4. **Enter the server.** On first opening, the app asks for the address of your WhatshIT, for example `http://192.168.1.10:8686`. Later you can change it under **Settings** in Android app.

**Through a link (from app version 1.9.0).** Buttons such as **Open the app** in the welcome screen use a link that starts with `whatshit://join`. If the app is connected to this server already, it opens at once on the login screen with your name filled in (or, with an invitation code, on the invitation). If the app has no server yet, or another one, it opens the screen for the server address with the address from the link filled in and a short question to check it; only after a tap on **Connect** does it go to that server. So a link never changes the address of the app by itself, not even if someone sends you a misleading link.

You simply install a new version over the old one; your server address is kept.

**The app updates itself (from app version 1.3.0).** If you change something in `android`, GitHub builds the app and puts the APK, with a small description (version and checksum), in `dist`. Then you update WhatshIT on the server as always (`whatshit-update`). An app with an older version than the server then shows a message at the top, and under **Settings**, **Android app** there is an **Update** button. The app then fetches the file from your own server, checks the checksum and hands it to Android; Android still asks for confirmation and refuses anything that is not signed with the same key. The first time you must give WhatshIT permission to install apps ("Install unknown apps"). The address comes from the app's own setting; the website therefore cannot send the app to another server. You only see the APK after logging in. If you want to keep `dist` somewhere else, set `APP_DIST_DIR` in `.env`.

**Quitting.** In the app (from version 1.5.0) there is a button with a power sign in the header. Tap it and WhatshIT asks "Quit WhatshIT?" with the choices **Quit** and **Cancel**. The question stays until you choose (it does not disappear by itself): choose **Quit** to close the app completely. With Back or Escape you choose **Cancel**. On a TV you do the same with the arrows and OK. If the app does not quit, WhatshIT says so and you can close it with the Home button or from the list of recent apps. In the browser or in an older app the button is not there.

**Logo.** The logo is a bookmark with a play button in it. It is in the website's header, on the login screen, as tab icon, on the TV banner and as the app icon of the Android app (on a dark background, and also as a themed icon).

**Wifi only.** In the app, **Wifi only** is on by default (Settings, Android app; on a phone with mobile data or a hotspot that counts as "mobile"). Then three things wait until you are on wifi: fetching a new app version, refreshing data (the **Sync now** and **Refresh now** buttons for your IPTV) and playing a stream in a video player (**Choose a player…**). Simply browsing WhatshIT always works, and so does playing on a TV (**Watch on** a TV): that goes through your server at home and costs your phone no data. Plex, Jellyfin and streaming apps that WhatshIT opens have their own setting for mobile data. If you turn the switch off, nothing is blocked.

**Away from home.** The app works as long as your phone can reach your server. At home that is your wifi. Away from home you need a VPN, for example WireGuard or Tailscale. Over the internet is also possible, behind https (see Safely over the internet); the app remembers your login.

**Honest about what cannot be done.**
- Plex and streaming services' apps can change their links with an update. If **Open in Plex** no longer goes straight to the title after an update, the app opens Plex itself, and if that fails too, the web version opens. Report it, and the link can quickly be changed on the server (see `src/sources.js`), without a new app.
- A streaming service always opens the app, not the title. No service offers a public link for that. If the app is not there, the website of the service opens. Those search addresses can change too; that can be adjusted on the server (`src/sources.js`), without a new app.
- The app must recognise the service. Known apps are in `STREAMERS` in `src/sources.js`; in addition the app searches your installed apps for the service's name.

### On an Android TV

The same app runs on Android TV (Google TV, Chromecast with Google TV, Nvidia Shield, most TVs with Android). It then appears with its own banner on the TV's home screen.

1. **Installing.** A TV has no GitHub login to download easily. So fetch `WhatshIT.apk` on your phone or computer (see above) and put it on the TV. That can be done with `adb` (on the TV, under Settings, About, tap *Build* five times and then under Developer options turn on **Network debugging**; then `adb connect <ip-of-the-tv>` and `adb install -r WhatshIT.apk`), with a USB stick and a file manager app on the TV, or with an app such as *Send Files to TV*. On the TV, under Security, turn on installing from unknown sources for that app.
2. **Server address.** On first opening, the app asks for your server's address. Press **OK** on the input field for the on-screen keyboard, type the address (for example `http://192.168.1.10:8686`) and confirm on the keyboard. That connects at once; or go down with the arrow to **Connect** and press OK. Tapping is not needed on a TV; a keyboard also works (via the *Google TV* app on your phone).
3. **Controlling.** The **arrows** jump to the nearest card, button or field in that direction and first stay within their own part of the page (header, tabs, sections or content): so the up arrow takes you to the previous section, and only at the top of the content to the chosen section, then to the current tab and then into the header. **OK** opens or presses, and **Back** first closes the open panel (or the sync menu), then goes a step back and then closes the app. The display is larger, with a coral border around what is selected, so you can see it from a distance; the tabs (Discover, Watchlist, …) are on a bar of their own with the chosen tab raised; under Watchlist and Settings a second bar below it holds the sections (the down arrow from a main tab first goes to the chosen section, then to the content); they always all sit side by side, on a narrow screen with smaller letters. The **Sync** menu opens with focus on **Sync now**; the arrows then stay in that menu until you press **Close** or Back. In the detail panel of a movie or episode the description comes first and then the buttons, and the buttons are smaller. **Input fields** are "locked" on a TV until you press OK: you simply walk past them with the arrows (for example through Settings) and the on-screen keyboard only appears after OK. If you leave the field, the keyboard disappears again. How many cards sit side by side you choose under **Settings**, **View** (automatic, or 3 up to 8; that applies only to that device). Scrolling is smooth and moves only as far as needed.
4. **Watching.** On the TV, **Watch** opens the TV version of Plex, Jellyfin, Netflix, Prime Video or YouTube if installed (the app knows their package names), and otherwise the app with the same name. **Watch trailer** opens the TV's YouTube app and plays the video (or SmartTube if that is on the TV), and otherwise the browser. The YouTube TV app expects the address `vnd.youtube://<id>`; earlier WhatshIT passed `vnd.youtube:<id>`, after which the app only opened its home screen. That was fixed in app version 1.5.0. With **Choose a player…** (IPTV) you choose from the players on the TV every time (for example Kodi or VLC); WhatshIT never remembers that choice.
5. **Kodi on the same TV.** If Kodi runs on the TV itself, it does not have to be running: **Watch on TV** starts Kodi, waits until Kodi is ready and plays it. If you press **Stop** in Kodi, WhatshIT cuts off the IPTV stream that Kodi used, Kodi quits itself and you are back in WhatshIT at the item you started. If you want Kodi to stay open, set `KODI_QUIT_ON_STOP=0` in `.env`. A stream you watch in another player (for example VLC) is left alone. If Android closed the app in the background while you were watching in Kodi (a TV with little memory does that), WhatshIT returns on the page where you were.

The cross and the tick on the cards in Discover are missing on the TV: you choose there with an arrow, so something that small cannot be hit. Hold **OK** on a card (or press the menu key) for the menu with **Watched**, **Watchlist**, **Lists**, **Not interested** and requesting; a short OK opens the title.

#### Who's watching? on the TV

As soon as the app has been restarted (not after a trip to Kodi), WhatshIT on the TV first asks **Who's watching?**. WhatshIT logs the TV out first for that, so the selection screen is a real gate.

- **First time.** Choose **Other user** and log in once with your name and password. The TV then remembers you: next time you only choose your profile, without a password. What the TV remembers is a random number in a cookie of that TV; only its hash is in the database.
- **Log in with your phone.** The easiest way for everybody: on the TV choose **Use your phone** (or on the login screen **Log in with your phone**). The TV shows a code of 6 digits and a QR code. Scan the QR code with your phone, or open WhatshIT on your phone and enter the code under **Settings**, **Kodi and TV**, **Log in on a TV with your phone**. Your phone first shows which TV it is ("Log in on this TV?"); only after your **Yes** does the TV log in, as yourself, and it remembers your profile. That way you do not have to type a password on the TV. The code works once and for five minutes; per user and per address there are only a few attempts. A code from a TV can only be used by somebody who is logged in themselves, and they first see which TV it is. So only confirm it for a TV that you are looking at yourself. Here too the code is only in the memory of the server, never in the database or the log.
- **Admin.** The admin never simply picks themselves. The easiest way is a PIN: set it under Settings, Account, and on a device that already knows you those four digits are all you need. Without a PIN it goes with a code. Choose your profile (or **Other user** and then **Admin: log in with a code from my phone**) and the TV asks for a code. Open WhatshIT on your phone as admin: within a few seconds **A TV wants to log in** appears at the top. Tap **Show code** and enter the 6 digits on the TV, with the keys on the screen or with the remote's number keys. Only after your tap does a code exist; it works once, for five minutes, and after five wrong attempts it is gone. A visitor from outside can therefore not make a code appear that they could guess. The code is only in the server's memory, never in the database or the log. If you refuse the request, or do not recognise the address, it disappears.
- **Forgetting.** A new password, a recovery code or disabling an account removes that person from all TVs: next time the TV asks for a password again. Under **Settings**, **Kodi and TV** (at the bottom, under **Devices that know you**) you see which TVs have profiles and remove a profile or a whole TV.
- **Turning off.** `TV_PROFILES=0` in `.env` turns this off; the TV then simply shows the login screen. With `TRUSTED_USER_HEADER` (logging in through your proxy) it is also off.

The selection screen only shows profiles if the TV sends this device's cookie along. An unknown visitor therefore sees no name at all.

You can also test the TV display in an ordinary browser: put `?tv=1` after the address (`http://192.168.1.50:8686/?tv=1`) and use the arrow keys and Enter. That is remembered; `?tv=0` turns it off again.

## Kodi

WhatshIT controls Kodi through its built-in JSON-RPC interface. That needs nothing extra in Kodi. If you want to open your lists in Kodi itself, or if several people use the same Kodi, install the [add-on](#the-add-on-for-kodi) as well.

1. **Set up Kodi.** In Kodi go to Settings, Services, Control and turn on **Allow remote control via HTTP** (port 8080). Choose a username and password. Give the device with Kodi a fixed IP address in your router.
2. **In WhatshIT.** Under Settings, Kodi and TV enter Kodi's address (for example `http://192.168.1.20:8080`), username and password and choose **Test connection**. If Kodi has no password, leave that field empty.
3. **Whose watch status?** Kodi remembers one watch status, not users. That is why Kodi belongs to one person: under Settings, Users, Edit you turn on **Kodi's watch status belongs to this person**. The first user is linked automatically. Whoever takes Kodi over takes it away from the other.

What WhatshIT does with Kodi:

- **Library.** Movies and series from Kodi appear in the library (badge **K**). Kodi must know the titles with a TMDB, IMDb or TVDB number, which Kodi's ordinary scrapers do. WhatshIT **checks** those numbers: the title (and year) from Kodi must match what TMDB has under that number. If it does not (for Tour of Duty Kodi gave a number that is a completely different series at TMDB), WhatshIT tries the TVDB and IMDb number, then a search on title and year. If it finds nothing that matches, it skips that title instead of showing a wrong one. What was previously set on that wrong title from Kodi (watched episodes, resume points) is removed; what you marked yourself or came from Plex or Jellyfin stays. The Kodi sync's message names the titles that were fixed or skipped (a few by name; the full list is in the server log: `journalctl -u whatshit`). Many series in Kodi have a TVDB number in the TMDB field; WhatshIT fixes that again at every sync, so the message keeps naming those titles as long as it is like that in Kodi.
- **Watch status and where you left off.** What the linked person watched or half watched in Kodi arrives in WhatshIT, and what is watched or half watched in WhatshIT arrives in Kodi. This happens at every sync, as with Plex and Jellyfin. Set the sync interval smaller (for example 15 minutes) if you use Kodi a lot.
- **Where does it play?** At the top of **Watch** is **Watch on**, with a choice per place: **This device** (on a TV: **This TV**) and every TV you paired under Settings, Kodi and TV. That one choice decides everything below it, IPTV included: there is no second choice per source. WhatshIT remembers it per device. Without a TV or Kodi there is nothing to choose and no choice is shown. Every button of a source (IPTV, Kodi, Plex, Jellyfin) has the same shape as a streaming service: the logo of the app, the name and a green border:
  - **A TV** (or a Kodi that does not belong to a paired TV, such as a tablet). Streaming apps, Plex and Jellyfin open on that TV, and IPTV and the Kodi library play in the Kodi that runs there. WhatshIT sends the play command through Kodi's web connection (Settings, Kodi and TV) to that Kodi. It plays on that Kodi, with your place, and the video goes through your server at home. If Kodi is not started, the button says **starts Kodi first**, and WhatshIT starts Kodi itself if needed. For a Kodi without a paired TV, only what Kodi can play is shown; Plex, Jellyfin and streaming apps do not open there, and the explanation says so.
  - **This device** (on a TV this is called **This TV**). The video opens in a player on the device where you use WhatshIT (VLC or another player you choose). If Kodi is also on this device, **Open Kodi here** opens that app. That is a different Kodi with its own library: WhatshIT cannot play or track anything there. In the TV app, the Kodi on that TV belongs to **This TV**, and **Watch on TV** is there too.
- **Watch on TV.** WhatshIT first sets the place where you left off in Kodi and then starts the movie or episode, which then continues. For a series that is the episode where you left off or the next one. Another person starts at the beginning, so the linked person's place does not change.
- **A Kodi that does not respond** (for example on a TV that is off) does not hold up **Watch**: after six seconds it says "Kodi is not responding", and for the next twenty seconds WhatshIT does not wait for it again.
- **A slow IPTV provider** does not hold up the rest of **Watch** either. For a series WhatshIT asks your provider for the episodes, and the first time that can take up to 45 seconds; until then IPTV says "One moment…". If nothing comes, it says that the provider is not responding. The answer that arrives after all is kept, and trying again waits for it instead of asking the provider once more.

Note: WhatshIT talks to Kodi over the network, without encryption. Only use it within your own network or VPN and set a password in Kodi.

### The add-on for Kodi

With the add-on you open your own lists in Kodi 21 with the remote control, and Kodi keeps track of what is watched per person. It works on every Kodi in which you can install add-ons, so also on an Apple TV, a Shield, an Android TV and an Android phone.

1. **Allow unknown sources.** In Kodi: Settings, System, Add-ons, **Unknown sources** on.
2. **Add your server as a source.** In Kodi: Settings, File manager, **Add source**, **Browse**, **Add network location**. Choose **Web server directory (HTTP)** as the protocol, the IP address of your server as the server address, `kodi` as the remote path and `8686` as the port; the user name and password stay empty. Choose OK, select the new address in the list and choose OK again. What exactly to fill in is in WhatshIT under **Settings**, **Kodi**. On a phone you can also download the file there.
3. **Install.** In Kodi: Settings, Add-ons, **Install from zip file**, choose the source and the file.
4. **Link.** Open WhatshIT under the video add-ons. On your phone a request appears: for the admin under **Settings**, **Kodi and TV**, for somebody else also under **Settings**, **Kodi and TV**. Tap **Show code** and enter the 6 digits in Kodi. Everybody in the house links their own account this way.

What you do with it then:

- **Open your lists.** Continue watching, your watchlist and your own lists. Kodi plays a title from its own library, from your file server or from your IPTV provider, from the point where you left off. With every title you see the description, genres, rating and length, and above that where it is available. If there is more than one possibility, you choose; per source you see the category or the size, and what the name tells (such as 4K or HDR). If Kodi cannot play a title, you see which streaming services have it.
- **Who is watching?** If several accounts are linked, Kodi asks once, and again when nothing happened for four hours. You can switch in the add-on.
- **Up to date at once.** At a pause, at stop and every two minutes the point goes to your account; from 90% the title is marked as watched. That also holds for what you simply start from Kodi's library. If your server is off for a while, Kodi keeps it and sends it later.
- **The watch status of Kodi stays with one person.** If it belongs to somebody else (see step 3 above), the add-on puts back what Kodi had after you have watched. What you watch does not count for the other person.

There is no password in Kodi, only a key that belongs to your account and only opens these functions. You can unlink on your phone or in the add-on. If you have linked several Kodi's, give each one a name of its own under Settings, **Kodi** with **Change name**. Use it in your own network; the add-on does not work through the port for shared lists.

### Several Kodis

Is Kodi on more than one device (the TV in the living room, a tablet, an Nvidia Shield)? Then set up each device as its own Kodi. You can connect up to **six**. WhatshIT is then the central point: it keeps what you watched and where you stopped equal on all Kodis, and under **Watch** you choose which Kodi plays.

1. **Set up.** Under Settings, **Kodi**, choose **Add a Kodi**, or go to Connections yourself. Under Settings, Connections there is a card **Kodi 2** below Kodi, and as soon as that one is filled in, **Kodi 3**, and so on. For each Kodi enter the address, user and password as for the first one and choose **Test connection**. Give each Kodi a **name** (for example *Living room* or *Tablet*): you see it under Watch. Without a name they are called Kodi, Kodi 2, and so on. With `.env` you use `KODI_NAME`, `KODI2_URL`, `KODI2_USER`, `KODI2_PASSWORD`, `KODI2_NAME` (and the same names with `KODI3_` up to `KODI6_`).
2. **Library per Kodi.** Each Kodi has its own numbers for the same movie, so WhatshIT remembers per Kodi what is in it. A title gets the badge **K** as soon as it is in at least one Kodi.
3. **Keeping them equal.** Whoever links several Kodis links them to the same person: the watch status of all Kodis belongs to the user who is ticked for Kodi under Settings, Users. At every sync WhatshIT reads all Kodis, merges (watched is watched; for a resume point whatever changed last wins) and writes the result back to the other Kodis. A Kodi you just added cannot overwrite newer data with an old library.
4. **Watch.** Under **Watch** there is a row for each Kodi with its name and the button *Watch on TV* (with the name of that Kodi next to it). Right before playing, WhatshIT asks all Kodis where this title stands now, so you carry on where you last stopped, even if that was on another Kodi a moment ago with no sync in between. Without a choice (for example through the API) the first Kodi plays.
5. **Kodi on this device.** If one of your Kodis runs on the device where you use WhatshIT (the TV app on a Shield, for example), choose under Settings, Kodi and TV, **Kodi on this device** which one it is. Only that Kodi then belongs to **This TV**, with the button to start Kodi itself; the other Kodis are choices of their own under **Watch on**. This choice only applies to the device where you make it, and you only see it in the Android app.

Good to know:

- **A Kodi that is off** is not an error. A Kodi on a phone or tablet only answers while the Kodi app is open, and a TV Kodi only when the TV is on. WhatshIT skips a Kodi that does not answer, reports that at the sync ("Tablet did not answer") and keeps changes for that Kodi in the queue until it is on again.
- **It goes per sync.** What you watch on the tablet only reaches the other Kodis and WhatshIT after the next sync (every hour by default, or right away with **Sync**). Only the title you are about to play is fetched just before.
- **Undoing does not count.** If you set a movie back to *not watched* in one Kodi, it stays watched in WhatshIT and comes back in that Kodi, just like with Plex and Jellyfin.
- **The same settings help.** WhatshIT looks up titles at each Kodi by their TMDB, IMDb or TVDB number. If your Kodis have the same sources and scrapers (for example the same file server), WhatshIT recognises the same titles everywhere.

## IPTV

If you have an IPTV subscription with an **Xtream** login (a server, a username and a password), WhatshIT can show which movies and series your provider has and play them for you. Live TV is not part of it: only movies and series.

1. **In WhatshIT.** Under Settings, IPTV enter the server's address (for example `http://example.com:8080`, up to and including the port), your username and your password and choose **Save and test**. The test shows whether the login is right, until when your subscription runs and how many connections you may have at the same time. Do you only have an m3u link? It contains `username=` and `password=`; copy those values into the two fields. The address itself may not contain a `?`: a link with your login in it is refused.
2. **The list.** Right after saving, WhatshIT reads the list, in one request per kind (movies and then series, compressed and processed on the way, so even a list of hundreds of thousands of titles takes little memory). If your provider does not give the whole list in one go (too large, timeout, interrupted or a failure on its side), or it seems incomplete (empty, more than a fifth smaller than last time), WhatshIT reads per category, two at a time; that is slower and is shown behind the result under Sync.

   **At set times, not with Sync.** A provider blocks whoever asks too often. That is why IPTV is not part of the **Sync** button (nor of Sync now or the scheduled sync): WhatshIT reads the list at the times you choose, by default every day at **16:00** server time. You choose the days and up to four times a day, or **Only with the button**, under Settings, IPTV (*Update the IPTV list*). For a source of your own you do that under Settings, **IPTV**, **Change**. If the server was off at that moment, the update follows as soon as it runs again. A list that has been read since that time (also with the button) is not read again. A failed attempt counts as an attempt and is only repeated at the next time, also after a restart or update (under Sync it then says *Last attempt on … failed*). The time is server time: if the container is on UTC, set the time zone right (`timedatectl set-timezone Europe/Amsterdam` in the container). If the provider says no (HTTP 401, 403, 429 or another 4xx), the attempt stops at once and WhatshIT does not ask per category; if five categories in a row fail, it stops as well. If you want to update sooner yourself, use the **Update IPTV now** button under Settings, IPTV (or a sync with only `iptv` through the API): that is not possible within half an hour of the previous attempt. If you save the IPTV details under Settings again, that is a new provider and WhatshIT reads the list once straight away. Categories for adults are skipped. The result is shown under Sync, for example *7 movies and 2 series in the catalogue*. Nothing from the provider goes into your library: a list of tens of thousands of titles would make it unusable.
3. **Finding.** On a movie or series the label **In IPTV** appears if your provider has it. WhatshIT first searches on the TMDB number the provider usually supplies. If that is missing, it searches on the same title, with the same year (a year more than one year off does not count). Country tags and quality in the name (`NL - `, `|NL|`, `[NL]`, `4K`, `FHD`) do not count then. If the provider has more than one version, they are all listed, with the name the provider gives it.
4. **Playing.** The **Watch** button has an IPTV row per version. If VLC is on your Android device, **Play in VLC** comes first. If Kodi is set up, **Watch on TV** (with **Watch on** set to the TV) starts the movie or episode on Kodi. With **Watch on** set to this device, **Choose a player…** (Android app) or **Open stream here** (browser) opens the video in a video player such as VLC or MX Player. In Chrome on Android there is also **Open in VLC**: it starts VLC with the stream, even if the browser cannot play it (MKV, for example). If VLC is not there, Chrome offers it in the Play Store. WhatshIT gives VLC the place where you were; it is also shown next to the button (for example *resume at 30:00*), in case VLC starts at the beginning anyway and you want to wind forward yourself. The address of a stream stays the same for half a day for the same title, so VLC can remember by itself where you stopped, if VLC is set to resume played videos. Afterwards WhatshIT asks whether you finished watching, because VLC cannot report where you stopped. For a series, WhatshIT picks the next episode, or the episode you chose.

**Your login stays on the server.** The provider knows your password, you only type it into WhatshIT. Kodi and your phone never get your provider's address, but an address of WhatshIT itself (`/iptv/...`), with a signature that only WhatshIT can make. WhatshIT then fetches the video from the provider itself and passes it on, also when you rewind. The password is nowhere in WhatshIT's responses, the log or the messages. If you change the password, old addresses stop working.

Good to know:

- **Language of the versions.** Many providers have one title in ten languages. Under Settings, IPTV you choose under **Language of the versions** what comes first: **Dutch, then English** (the default on a Dutch installation), Dutch only, **English, then Dutch**, English only or **No preference**. WhatshIT recognises the language from the name or the category of the version (such as `NL - …`, `|EN|` or `[NL]`; a version with subtitles does not count). Under **Watch** the versions in your language are at the top; the rest is under **Other languages**, which you open. If your provider has nothing in your language, everything stays as it was. The choice is per user.
- Many providers allow only **one or two connections at a time**. Close a stream before you start the next. Some players open a stream twice for a moment; then check in the test how many connections you have. WhatshIT can help with this: see *Not too many streams at once* below.
- WhatshIT cannot see an IPTV stream **by itself**, but asks afterwards: see *Finished watching?* under Watching and the Android app. That way what you watch via IPTV ends up on your list too.
- The connection is built on the Xtream protocol and tested with a fake provider. If your provider does something odd, look under Sync at what it says and what the titles are called there.
- The address `/iptv/...` is protected with a signature and works for **24 hours**, but anyone with such an address can see the video in that time (it is deliberately without login, so that Kodi and video players can open it). The address names the source, so an address from one source does not work with another. If you put a proxy with its own login in front of WhatshIT, let `/iptv/` through there without login.

### Not too many streams at once

If your subscription allows only one stream at a time, a second stream breaks the first or shows a black screen. So under Settings, IPTV, fill in at **Streams at the same time** how many titles your subscription allows at once (usually `1`). Empty means: one as soon as more people of the household use it, and not watched if you are alone. `0` means: never watch.

- **A second title is refused.** If a title is already playing through WhatshIT and you start another, WhatshIT shows the message *IPTV is already in use* instead of opening the stream at your provider. The same title in two places for the same person, or seeking within a title, counts as one. If two people watch the same title, those are two connections.
- **Watch on TV asks what you want.** If IPTV is in use, the button asks whether the other stream may be stopped. If you say yes, WhatshIT closes that stream, waits a moment for your provider to release the connection and then starts the new one on Kodi.
- **The list is not read while a stream is playing.** The daily update and the button also leave IPTV alone then and try again later (the daily update every minute, until the stream is done). This applies to every source, also users' own IPTV, and does not count as an attempt.
- **The limit of WhatshIT.** WhatshIT only sees what plays through WhatshIT. If you watch in another app with the same login at the same time (IPTV Smarters, IBO Player and the like), WhatshIT does not notice. Use a separate login per app for that, or close the other app first. For a source of your own or a shared one you set the number under Settings, **IPTV**.
- If a stream passes nothing on for two minutes (for example when paused), WhatshIT closes it itself and the place is free again. A stream that stays open for more than twelve hours no longer counts.

### Sharing IPTV with the household

Everybody in the house can use the same IPTV and the same Kodi's. WhatshIT only keeps track of who is watching, so that there are not too many people on one subscription at the same time.

1. **Who belongs to it.** Under Settings, Users, **Edit**, tick **Belongs to the household**. That person then sees the provider from Settings, Connections and every shared source. An admin always belongs to it. Watching via Kodi is a separate tick.
2. **More sources.** As an admin, add every next subscription under Settings, **IPTV** (up to ten), with **The whole household may use this source** ticked. At **Streams at the same time**, enter what the subscription allows.
3. **Changing by itself.** If a subscription is in use, WhatshIT looks for the same movie or episode at another source that has room, and plays it there. You then see *plays through …*. That only happens at the start: who is already watching stays at their source.
4. **Going first.** If there is no room anywhere, you see who is watching. If you have the tick **Goes first at IPTV**, WhatshIT asks whether that stream may stop. First a stream of your own goes, then one of somebody who does not go first, and last one of somebody who also goes first. The other person gets a message about it in WhatshIT. Without this tick you have to wait. With the update to this version admins were given this tick.
5. **Watching now.** Under Settings, **IPTV** you see who is watching, through which source and since when, without the title. You can stop your own stream there, and if you go first also somebody else's.

WhatshIT counts per login: if the same subscription is in the list twice, it counts as one. Nobody sees the login itself, also not with a shared source.

### Users' own IPTV

Every user (and the admin) can add their own source under **Settings, IPTV**. That can be done in two ways:

- **Xtream**: the server's address (with the port), a username and a password, just as under Settings.
- **m3u**: the link to an m3u list. WhatshIT only uses movies and episodes from it. We skip live channels, adult categories and addresses that are not http(s). You recognise a movie by `/movie/` in the address or by a file type such as `.mkv` or `.mp4`; an episode by `S01E02` (or `1x02`) in the name. Episodes of the same series become one series. If your m3u's link contains `username=` and `password=` (a `get.php` link from an Xtream provider), WhatshIT makes an Xtream source of it itself and requests the list the ordinary way.

When adding, WhatshIT checks at once whether the login or the list is right; if not, nothing is saved and it says why. After that it reads the list in the background, and then once a day at the daily update (also after a failed attempt), or sooner with **Refresh now** (not within half an hour of the previous attempt, also not for the admin). A list with more than 400,000 entries is cut off.

What a user adds is **theirs alone**, unless an admin shares their source with the household: other users do not see it, and neither does the admin (during synchronisation they only see a number, such as "2 sources of users refreshed"). The login and the links never go back to the screen, the API, the log or a message; Kodi and phones only get an address of WhatshIT. They are, like your other keys, in the database (`whatshit.db`); that is only readable by the service. It is used for **Watch** as with the admin's IPTV. **Watch on TV** works with an own source for whoever may watch via the admin's Kodi. Disabling a user stops the refreshing and the playing of their addresses; if you delete them, their sources and lists disappear.

**Security.** A user types in an address themselves, and WhatshIT goes there. Without precautions you could in this way reach your router, Plex, Proxmox or a cloud's metadata through WhatshIT. That is why:

- Only `http://` and `https://`, without a username or password in the address itself.
- The address must point to the **public internet**. Addresses on your own network (`192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`), `localhost`, `169.254.x.x` (also clouds' metadata), `100.64.x.x`, IPv6 addresses such as `::1`, `fe80::` and `fc00::`, and IPv4 addresses wrapped in IPv6 are refused.
- WhatshIT looks up the address for a name itself and checks the address it actually connects to. A name that has several addresses, one of which points to your own network, is refused. A name that changes address between the check and the use therefore achieves nothing.
- WhatshIT follows redirects itself, at most three times, and each step is checked again. Such a check also applies when playing: an m3u list that makes a movie point to an address on your own network fetches nothing there.
- Responses are limited in size and time. A video always gets a video or audio type (never html) plus `nosniff` and `Content-Security-Policy: sandbox`.
- A user can add or change a source that opens a connection at most 12 times per 10 minutes, so WhatshIT does not become a way to probe other servers.

Two settings in `.env`, only there because a wrong value opens your network:

| Variable | What |
| --- | --- |
| `IPTV_USER_SOURCES` | How many sources each user may have (default 3, at most 10). `0` turns it off for users; the admin keeps their own room. |
| `IPTV_USER_ALLOW_PRIVATE` | `1` also allows addresses on your own network. Only if you deliberately want to let users use a provider on your own network. |

For the admin nothing changes: the provider they enter under Settings may also be on the own network.

## Inviting people to a list

You invite someone by name, also if that person has no account with you. Open the list, choose **Invite** and enter a name. WhatshIT then prepares two messages: the invitation with the link, and the code. You can still change the text, and you send them with **Share** or **WhatsApp**.

- **Send the code another way** than the invitation. Whoever only has the link sees nothing, not even the name of the list. Whoever only has the code can do nothing with it.
- **The code works once**, on one device, and expires after 7 days or after 5 wrong tries. After that the device is remembered. For a second device you make a **New code**.
- **You see who has access** and withdraw it per person. That works at once, on all their devices. As soon as someone opens the list you get a notification.
- **What someone you invited can do:** look at the list, tap a title for information (description, cast, trailer and where it streams), add titles, take out their own titles and mark what they watched. Every title says who added it. If you want to approve titles first, switch off **Changes go straight into the list** for that person.

### Keeping the list the same on two servers

Does the other person have WhatshIT or WhatshIT too (version 3.25.0 or newer)? Then they choose **Add from a link** under **Lists** and enter the link and the code. From then on the list is the same on both sides: adding and removing go back and forth by themselves. The latest change counts. If a server was off for a while, it catches up afterwards. Only your server has to be reachable from outside; the other one asks for changes every 5 minutes, and at once when someone opens or changes the list. Nothing else crosses over than this list and what was watched of these titles.

### Who watched what, and Watched together

A title says **Watched by Anna**, or how far she is in a series. Your own status never changes because of that. If you watched together, choose **More**, **Watched together** on the page of the title (for a series with the season and the episode). For you it counts at once, and the others are asked whether they watched it too. Only with **Yes, watched** does it change for them. If you do not want others to see what you watched, switch off **The others see what I watched of this list** (behind the three dots) in the list. For housemates with whom you share a list at home it is off until they switch it on themselves.

### Only shared lists over the internet

For people outside your home WhatshIT has a second port (8687 by default) on which only invitations exist. Logging in, your other lists, settings, IPTV and Kodi are not there. Whoever has no valid link only gets "Not found" and cannot see what is running. The port is closed until you switch it on.

1. Switch it on under **Settings**, **Connections**, **Sharing lists over the internet**, with your public address, for example `https://list.yourname.synology.me`.
2. Let your reverse proxy forward that address (https, port 443) to `http://IP-OF-WHATSHIT:8687`. On a Synology: **Control Panel**, **Login Portal**, **Advanced**, **Reverse Proxy**. After that choose the certificate for this address under **Security**, **Certificate**, **Settings**.
3. In your router, forward only port 443 to the reverse proxy. Never port 8686, 8687, 5000 or 5001.
4. Choose **Check the address**. WhatshIT warns you if the address leads to the whole app by accident.

If you use Docker, publish port 8687 as well (`-p 8687:8687`).

## Sharing lists with a link without a code

This older way only works where WhatshIT itself can be reached, not through the port for the internet. You share one of your own lists with people who have no account on your WhatshIT (or no WhatshIT at all) with a secret link. Unlike **Share** (with users of your own WhatshIT), no login is needed here.

**Making the link.** Open the list and choose **Invite**, **Link without a code (only at home)**, **Make a link**. You get an address like `https://your-address/s/…` with a long secret code, plus the buttons **Copy link** and (on a phone) **Send…** to put it straight into Signal, WhatsApp or another messenger. **New link** makes a different code, after which the old one stops working at once; **Switch off the link** turns the link off completely. Whoever has the link can do everything listed below, so only send it to people you trust. A list has at most one link.

**The address must be reachable.** The link contains the address with which you opened WhatshIT yourself. If you open WhatshIT through an address on your own network (such as `192.168.1.20:8686`), people outside it cannot open the link, and WhatshIT warns you about that. Set `PUBLIC_URL` in `.env` to the public address of your WhatshIT (for example `https://whatshit.example.com`, see [Safely over the internet](#safely-over-the-internet)); the links then always use that address. A link only works as long as your WhatshIT is reachable.

**What a visitor sees and can do.** Whoever opens the link sees, without logging in, a page with the name, the description and the titles of that one list, and a box to search for a title and suggest it (button **Suggest**). A thank-you follows, with the question whether that was it or whether there is another title. Nobody has to enter a name: a personal invitation already has one, and with this link without a code you see **suggested by someone**. A suggestion never ends up in the list by itself: it waits at the top of the list until you add or decline it. A visitor sees nothing else of your WhatshIT (no other lists, no users, no watch history) and cannot change or delete anything. The page is not included by search engines. To limit abuse, each visitor is limited in the number of requests, in wrongly guessed links (after which that address is refused for a while) and in suggestions per hour, and at most 50 suggestions can wait per list.

**Where do you see that something is waiting?** You see a suggestion from someone else, or a change in a list that you follow through a link, in four places: a number on the **Lists** tab, a coloured label with the list itself, a box at the top of that list with the buttons **Add** and **Decline** (or **Ignore**), and once a message on the screen with the button **Have a look**. While WhatshIT is open, it checks every minute.

**Notification on your phone.** From version 1.7.0 the Android app also gives a notification when it is closed. As soon as you have a list with a link to share (or follow one), Android asks once whether that is allowed. After that you can switch it on or off under **Settings**, **Android app**. The app asks your own server about every 15 minutes, without a service from Google or anyone else; when your phone is asleep, Android sometimes waits longer. If your server can only be reached at home, the notification comes when you are home again. On a TV, in a browser and on an iPhone or iPad there is no notification outside the page; there you see the number and the message as soon as you open WhatshIT.

**Do you have WhatshIT yourself?** Under **Lists**, choose **Add from a link** and paste the link; leave the field for the code empty. You get a list of your own with what is in it now (with the name of the sender mentioned). That list stays yours: you can put titles in it or take them out and share it with people of your own WhatshIT. What the sender adds or removes afterwards does not arrive by itself: WhatshIT checks the link every half hour (if automatic sync is on) and immediately with **Check now**, and shows the changes, after which you choose per title, or **Accept all**, **Add** (or **Remove**) or **Ignore**. An ignored change does not come back. Titles that you put in such a list yourself go back to the sender as a suggestion, which they approve in turn; removing does not go back. If the link is switched off or the server cannot be reached, the list says so and everything stays as it was.

**Security.** The link only works for that one list and without your password. A list that you received through a link cannot be shared again through a link by you. The address in a link that you paste yourself is checked in the same way as the addresses of IPTV providers: an address on your own network or a reserved address is refused. If the two installations are in the same network (for example at two family members' homes), set `SHARE_LINKS_ALLOW_PRIVATE=1` in the recipient's `.env`. The link itself is not in the log and not in answers of the server to anyone but the owner. Keeping two lists fully in sync in both directions is not (yet) part of it: you always decide for yourself what you take over.

## A suggestion

In **Discover** tap **What shall I watch?** Under **Type** choose movies, series, documentaries, or movies and series together, a theme if you like, a genre and the language you like (the language something was made in). You then see one title with a short description; **Something else** gives you the next one. Your choice is kept with your account, so it also applies on your TV.

- Genres and themes are sorted by name and do not overlap: documentaries are a type, history and music are themes. You choose one genre and one theme, and a title has to fit both (for example the genre *Comedy* with the theme *Time travel*, or *Documentaries* with the theme *True crime*).
- With **What I watch a lot** WhatshIT takes the three genres you watched most. If you choose a theme or documentaries, it is not offered: the theme or the type is your choice, and a genre that you choose with it counts as well.
- The cross at the top right of the big title closes the suggestion and takes you back to Discover; on the TV the button **Close** is among the other buttons. More titles are shown below the big one (twenty-four at first), and **Load more** adds twenty-four.
- You get everything that fits your choice, the most popular first: also lesser-known titles and titles without a score. Only what still has to come out is left out. TMDB gives at most 10,000 movies and 10,000 series per choice; choose a genre, theme or language to get further.
- What you watched or started, what is on your watchlist or in a list and what you hid is not in it. What the house has and you did not watch yet is: that you can watch right away.
- The titles come from TMDB. TMDB has some genres, such as horror and thriller, only for movies.

## Release calendar

Choose **Calendar**. You see per day what is coming and what came out in the past week. There are two calendars:

- **My calendar**, for everyone: only what is on your own lists. Those are your watchlist, your own lists, lists shared with you and what you are in the middle of. Movies you have already watched are not in it. What is only in the library or with Sonarr and Radarr is not either.
- **The calendar of the house**, for admins and for whoever has that permission (under **Users**, **Edit**). With **Filter** you can also choose **Only my lists** there.

The calendar of the house has:

- **Season starts** and **episodes**, for series on your watchlist, series of which you saw something, titles you are halfway through and everything Sonarr follows.
- **Movie digital** per country (by default US, UK, NL) and **in cinemas** for one country (by default the US), for movies on your watchlist, in Radarr (not arrived yet) or that you are halfway through.
- On every line the **streaming services** with the countries where that title is on that service, and for series the original channel ("Originally: HBO"). If it says "No streaming service known yet", JustWatch has nothing for it yet.
- Filters: **For me** or **Everything in library**, movies or series, and a particular streaming service.

All services TMDB knows are shown, with no list to maintain. In the calendar this concerns streaming, free and with ads. Renting and buying are on the title itself under "Where to watch".

Things to know:

- **For series the date is the first broadcast** (TMDB's dates). On a streaming service a new season may appear on another day, or later in another country. TMDB has no date per country and per service for series.
- **For movies the date is per country.** TMDB has the digital date per country. We only show the cinema date for the cinema country (by default the US). Which countries and which cinema country you see is set with `REGIONS` and `CINEMA_REGION` in `.env` (country codes such as `US,GB,NL`; the cinema country is the first country by default).
- **Streaming data comes from JustWatch, via TMDB.** The offering changes regularly. WhatshIT refreshes the titles someone follows at every sync that is due: new or running series every day (more often just before a broadcast), finished titles at most once every two weeks.
- The calendar looks 180 days ahead.

### Where to find the keys

| What | Where |
| --- | --- |
| Plex token (server) | The same as above, logged in as the server's owner. |
| Jellyfin key | Dashboard, API keys, new key. |
| Sonarr and Radarr | Settings, General, API key. |
| OMDb (ratings, optional) | omdbapi.com/apikey.aspx, choose FREE. First click the activation link in the email. |
| Kodi | Settings, Services, Control, Allow remote control via HTTP. You choose the username and password there yourself. |

When adding, WhatshIT uses the first quality profile and the first root folder that Sonarr or Radarr knows. If you want others, enter the profile's number or the folder's path under Settings, Connections (or in `.env`: `RADARR_QUALITY_PROFILE_ID`, `RADARR_ROOT_FOLDER`, and the same for Sonarr). The test under Save and test shows which numbers exist.

## Good to know

- **Logging in is required.** Only an admin can manage users, connections and logos; requesting at Sonarr and Radarr and watching via Kodi are permissions the admin gives per person.
- **What Sonarr and Radarr follow applies to everyone** who sees the calendar of the house, also under "For me".
- **Deleting a user** takes their watch history, watchlist and resume points with it. The last user cannot be deleted.
- **Titles without a TMDB link.** If Plex, Jellyfin or Kodi passes on no usable number, WhatshIT searches by name and year itself (exactly the same name, at most a year apart, and only one candidate). If that does not work, the title is under **Settings**, **Connections**, below **Not recognised**. There the administrator chooses the right film or series with **Choose title**. That choice counts for all your servers and is kept. A film on your server can only be linked to a film, and a series only to a series.
- **Titles that disappear from your media server** also disappear from the library, but the watch history stays.
- **What counts as present.** The library only holds titles that have a file. A movie or series that exists in Plex, Jellyfin or Kodi but has nothing downloaded is not in the library: a movie in Kodi without a file, a series without a single episode (Kodi and Plex), an announced series that Jellyfin marks as *virtual* and a series in Jellyfin of which no episode is present as a file (for example a folder that Sonarr made with only a `tvshow.nfo`). If that title is in Radarr or Sonarr, it is listed under **Requested** until the first file arrives. It moves by itself at the next sync. The sync message names the titles that were skipped. A series for which Sonarr already has part of the episodes stays in the library.

## Your own API

Everything the site does can also be done through JSON. Always send `Content-Type: application/json` with POST and PUT. You must log in: `POST /api/login` with `{"name":"Anna","password":"…"}` gives a session cookie (`wi_session`) that you send along with every call (with curl: `-c jar` when logging in and `-b jar` afterwards). All data belongs to the logged-in user; choosing another user through a header is no longer possible. Requests with an `Origin` from another site are refused. For admin calls (`/api/users`, `/api/server-settings`, `/api/log`, logos) you must be admin.

| Call | What it does |
| --- | --- |
| `GET /api/log?area=&level=&q=&before=&limit=`, `GET /api/log/export`, `DELETE /api/log`, `PUT /api/log/settings` | Log (admin only): list, text file, clear, turn verbose logging on or off |
| `GET /api/library?list=library\|watchlist\|busy\|wanted\|seen&type=movie\|tv&status=unseen&source=plex\|jellyfin\|kodi&q=&sort=&limit=&offset=` | A standard list: `library` (at home, the default), `watchlist` (your watchlist), `busy` (in progress), `wanted` (requested) or `seen` (watched). `status` and `source` mainly apply to the library |
| `GET /api/library/counts` | Counts per standard list (`watchlist`, `busy`, `library`, `wanted`, `seen`, `dismissed`), for the tabs under Watchlist |
| `GET /api/title/{movie\|tv}/{tmdbId}` | Details, actors, status, resume point, streaming services and release dates of one title |
| `POST /api/watched` with `{"type":"tv","tmdb_id":1399,"season":1,"episode":2,"watched":true}` | Mark as watched or revert, also on Plex and Jellyfin. Without `episode` the whole season applies, without `season` the whole series. Optional `watched_at` (date). The response contains `writeback` with what failed. |
| `POST /api/progress` with `{"type":"movie","tmdb_id":603,"position_seconds":2700}` | Set a resume point (`position_ms` also works). For a series also `season` and `episode`. A position of 0 clears it. |
| `POST /api/watchlist` with `{"type":"movie","tmdb_id":603,"on":true}` | Watchlist on or off |
| `POST /api/add` with `{"type":"movie","tmdb_id":603}` | Add to Radarr (movie) or Sonarr (series); the title also goes on the requester's watchlist |
| `GET /api/calendar?scope=lists\|mine\|all&type=movie\|tv&from=2026-11-01&to=2026-12-31` | Release calendar with streaming services. Without the permission for the calendar of the house it is always `lists` |
| `GET /api/suggest?type=movie\|tv\|doc&genre=drama&theme=heist&lang=nl&page=1`, `GET /api/suggest/genres` | A suggestion by type, genre, theme and language. Without `type` movies and series, with `doc` documentaries (movies and series); without `genre` what you watch a lot (not with a `theme` or `doc`), with an empty `genre` everything; without `theme` no theme. `GET /api/suggest/genres` gives the genres sorted by name |
| `GET /api/tv/household`, `POST` and `DELETE /api/tv/household/{id}` | The TVs of the household, and putting yourself on one or taking yourself off |
| `GET /api/search?q=` and `GET /api/discover?kind=trending\|movies\|tv` | Search and discover via TMDB |
| `POST /api/bulk` with `{"action":"watched"\|"dismiss","on":true,"items":[{"type":"movie","tmdb_id":603}]}` | Several titles at once to watched or not interested (`on: false` undoes it); answers with `done` and `failed` |
| `GET /api/person/{id}` | An actor from TMDB, with the movies and series and the roles |
| `GET /api/collection/{id}`, `POST /api/collection/{id}` with `{"action":"watchlist"\|"request","ids":[603]}` | A film collection from TMDB, and putting parts of it on your watchlist or requesting them from Radarr |
| `GET /api/sources/{movie\|tv}/{tmdbId}?season=&episode=` | Where you can watch this: Plex, Jellyfin and streaming services, with the addresses to open. Without `season` and `episode` the next episode. Without `part` everything in one response; the website asks in pieces: `part=base` (title, episode, streaming services and in `parts` which sources are still to come) and then `plex`, `jellyfin`, `kodi`, `iptv` and `links` each separately. |
| `GET /api/history` | Watch history per day |
| `GET /api/session` | Whether there is a session, and how this server logs in (`accounts` or `header`). Open without logging in. |
| `POST /api/login`, `POST /api/redeem` with `{"name","code","password"}`, `POST /api/logout` | Log in, exchange a code for your own password, log out |
| `GET /api/me`, `PUT /api/me`, `PUT /api/me/password` with `{"current","password"}`, `POST /api/me/logout-others` | Your own account |
| `GET /api/me/iptv`, `POST /api/me/iptv` with `{"kind":"xtream"\|"m3u","url","label","username","password"}`, `PUT /api/me/iptv/{id}`, `DELETE /api/me/iptv/{id}`, `POST /api/me/iptv/{id}/refresh` | Own IPTV sources. The API never returns addresses or logins, only name, kind, server, counts and status |
| `POST /api/iptv/play` with `{"type","tmdb_id","ext_id","source_id","season","episode"}` | Start a movie or episode from an IPTV source on Kodi |
| `GET /api/users`, `POST /api/users`, `PUT /api/users/{id}`, `DELETE /api/users/{id}`, `POST /api/users/{id}/code` | Manage users (admin only). A new account returns a one-time `code`. The Plex token and passwords are never returned. |
| `POST /api/users/{id}/test` | Checks Plex and Jellyfin for that user |
| `POST /api/sync` with optional `{"sources":["plex","sonarr","watch"]}` and `GET /api/sync` | Start and follow a sync. Sources: `plex`, `jellyfin`, `radarr`, `sonarr`, `watch` (watch status of all users) and `writeback` (queue to Plex and Jellyfin). |
| `GET /api/lists` (with `?type=movie&tmdb_id=603` you also get `has` per list), `POST /api/lists` with `{"name":"Movie night","description":"…"}` | Fetch your own lists and those shared with you (with `role`: `owner`, `edit` or `view`, and `owner`) or create a list (name max. 60 characters, description max. 500, name unique per owner, ignoring capitals) |
| `PUT /api/lists/{id}/shares` with `{"shares":[{"user_id":2,"can_edit":true}]}` and `POST /api/lists/{id}/leave` | Share a list (owner only; the whole list of people at once, at most 50) or let go of a list that was shared with you. `GET /api/people` gives the names to choose from. |
| `GET /api/lists/{id}?type=&status=&q=&sort=listed\|title\|year\|rating&limit=&offset=`, `PUT /api/lists/{id}`, `DELETE /api/lists/{id}` | The titles in a list, rename a list or delete a list (the titles themselves remain) |
| `POST /api/lists/{id}/items` with `{"type":"movie","tmdb_id":603,"on":true}` | Add a title to a list (`on: false` removes it) |
| `GET /api/lists/{id}/link`, `POST /api/lists/{id}/link` with optionally `{"renew":true}`, `DELETE /api/lists/{id}/link`, `POST /api/lists/{id}/suggestions/{sid}` with `{"accept":true}` | View, make (or renew) or switch off the secret share link of a list, and approve or decline suggestions (owner only) |
| `GET /api/inbox` | What is waiting for your approval in your lists: `items` with `key`, `list_id`, `name`, `count`, `mark` (goes up with every new suggestion) and `text`, plus the total `count` |
| `POST /api/lists/subscribe` with `{"url":"https://…/s/…"}`, `GET` and `POST /api/lists/{id}/updates` with `{"action":"accept"\|"ignore","ids":[…]}`, `POST /api/lists/{id}/refresh` | Add a list from someone else's link, approve or ignore its changes, and check now |
| `GET /api/share/{token}`, `GET /api/share/{token}/search?q=` and `POST /api/share/{token}/suggest` with `{"type","tmdb_id","who"}` | Without login, for whoever has the link: view the list, search for a title and suggest it (with limits per visitor) |
| `POST /api/jellyfin/play` with `{"type","tmdb_id","season","episode","device":"tv"\|"phone"}` | Have a title played in an open Jellyfin app (see Watching) |
| `PUT /api/users/{id}/avatar` with `{"kind":"default"}`, `{"kind":"icon","icon","color"}` or `{"kind":"image","data":"<base64>"}`, `GET /api/avatar/{id}` | Choose a user's profile picture (yourself, or the administrator for others) and fetch it |
| `GET /api/avatar-picks?group=trending\|films\|series\|cartoons`, `PUT /api/users/{id}/avatar` with `{"kind":"poster","poster":"/abc.jpg"}` | Posters to choose from as a profile picture; the server fetches the chosen poster once |
| `POST /api/title-links` with `{"type","tmdb_id","url","label"}`, `DELETE /api/title-links/{id}` | Add or remove your own watch link for a title (also in `GET /api/title/…` and `GET /api/sources/…` as `own_links`) |
| `GET /api/logos`, `PUT /api/logos/{imdb\|rottentomatoes\|metacritic\|kodi}` with `{"ext":"svg","data":"<base64>"}`, `DELETE /api/logos/{name}` | Manage services' logos; the file appears at `/logos/{name}.{svg\|png\|webp}` |
| `GET /api/export` | What the user watched, the watchlist, their own lists (with whom you share them) and the resume points as JSON |

Example:

```
curl -c jar -X POST http://IP:8686/api/login -H 'Content-Type: application/json' -d '{"name":"Anna","password":"YOUR-PASSWORD"}'
curl -b jar -X POST http://IP:8686/api/progress -H 'Content-Type: application/json' \
  -d '{"type":"movie","tmdb_id":27205,"position_seconds":1800}'
```

## Maintenance

- **Updating**: fetch the latest version (`git pull`, or unpack the new files over the old ones; your `.env` and the `data` folder stay) and run `sudo docker compose up -d --build`.
- **Backup**: copy the `data` folder (it contains `whatshit.db`). `GET /api/export` also gives a readable export. A backup also contains the addresses and keys of your connections, so keep it as carefully as your `.env`.
- **Proxmox: daily backup of the container.** If the backup storage is on a network drive (NFS or SMB, for example a Synology), **first** set a local temporary folder in `/etc/vzdump.conf` on the Proxmox host. WhatshIT runs in an unprivileged container, and that backup is made as an ordinary user (number 100000) who usually may not write on a network drive. Without this line the backup fails with `tar: ….tmp: Cannot open: Permission denied` and `exit code 2`:
  ```
  grep -q '^tmpdir:' /etc/vzdump.conf && sed -i 's|^tmpdir:.*|tmpdir: /var/tmp|' /etc/vzdump.conf || echo 'tmpdir: /var/tmp' >> /etc/vzdump.conf
  ```
  The archive itself still goes on the backup storage; the temporary folder only holds a few small files. After that this creates a job for container CONTAINER-ID on storage `STORAGE` (every night at 03:00, keeping the last 7 days, 4 weeks and 3 months):
  ```
  pvesh create /cluster/backup --id whatshit-daily --vmid CONTAINER-ID --storage STORAGE --schedule 03:00 --mode snapshot --compress zstd --prune-backups keep-daily=7,keep-weekly=4,keep-monthly=3 --enabled 1
  ```
  Test it straight away with `vzdump CONTAINER-ID --storage STORAGE --mode snapshot --compress zstd`. The storage must have the content *VZDump backup file* under Datacenter, Storage.
- **Proxmox: testing whether a backup can be restored.** A backup is only good if it can also be restored. `proxmox/backup-hersteltest.sh` really restores the newest backup of every container under a free number (from 990), starts it, checks that it comes up and throws it away again. Your own containers keep running. The copy gets no network, no linked folders of the host and no devices, so it cannot change anything in your real environment. On the Proxmox host, take the script out of the WhatshIT container and start it:
  ```
  pct pull CONTAINER-ID /opt/whatshit/proxmox/backup-hersteltest.sh backup-hersteltest.sh
  bash backup-hersteltest.sh
  ```
  With `bash backup-hersteltest.sh auto` this happens by itself every Sunday at 06:00 (switch it off with `auto off`). The report is mailed to root of Proxmox, so through the notifications you have set up there, and is in `journalctl -u backup-hersteltest`. A backup that is older than 8 days or missing also counts as failed. What it does not test: virtual machines, and what is outside the container (linked folders are not in a backup of Proxmox).
- **Memory and disk.** WhatshIT uses little: about 50 MB of working memory at rest and a good 120 MB with 5000 titles (measured), so 512 MB is enough. The database grows mainly through the TMDB cache (about 40 kB per title, so 200 MB at 5000 titles) and at every update the last 5 copies of the database are kept. With 8 GB of disk you have plenty of room; 4 GB may get tight. You enlarge an existing container with `pct resize CONTAINER-ID rootfs 8G` (possible while it is running).
- **Lost the admin's password**: see Logging in and users, Forgot your password.
- **Logs**: `sudo docker logs whatshit`. On Proxmox: `pct exec CONTAINER-ID -- journalctl -u whatshit -n 50 --no-pager`.
- **Log in WhatshIT.** The admin finds under Settings, **Log** what WhatshIT did and what went wrong: syncing per source, reading your IPTV provider (with address, the provider's response, how long it took, how much came in and why WhatshIT stopped or continued per category), playing through WhatshIT, logging in and accounts, Kodi, changes under Connections and errors. You can filter by area and level (*Normal*, *Problems*, *Detail*), search, expand lines for the technical details, copy the lines or save them as a file (to show someone) and clear everything. **Verbose logging** also writes down every individual request to your provider and to WhatshIT itself; only turn it on to investigate something. The log is in the database, keeps the last 10,000 lines or 30 days and is cleaned up automatically. What never goes in: passwords, keys and codes (everything WhatshIT knows as secret is replaced, and in an address only the server remains), the name someone typed at a failed login attempt (it might contain a password), and what someone watches. A user's IPTV source only shows *that* and *how* it went, without address or counts, because it is theirs alone. Warnings and errors are also in the server log.
- **Skipping an update is fine.** An update always fetches the latest complete version (never just the difference with the previous one), and an older database is converted at startup based on what is in it, not on which version it was last time. So if you skip one or more versions, you get them all. The Android app updates itself with the latest complete APK. If you want to see it yourself, `node test/upgrade.js 3.5.1=839e13e,3.4.0=3b73ca8` starts an old version from the git history, puts data in it, starts the current version on the same database and compares the result with a fresh database.

## Troubleshooting

Open **Sync** at the top right: it shows per source whether it worked and what went wrong. Under Settings, **Test connection** shows per person what does not work. While it synchronises you see for each source whether it is done, busy or still waiting. **Close** or the cross closes the panel; synchronising then simply goes on.

On an error the reason is also in the message after the sync. For **TMDB** it says how many titles were not fetched, per reason (for example `HTTP 429` or `HTTP 500`) with an example title. A number that TMDB does not know (`404`, often a wrong number in Radarr, Sonarr or Kodi) is not a malfunction: it appears as a note on a successful sync, with the numbers. Look such a number up at themoviedb.org and fix it in Radarr, Sonarr or Kodi. The same text is also in the server log.

| Message | Fix |
| --- | --- |
| `unreachable` or `fetch failed` | The address is wrong or the server cannot be reached from the container. Use the IP address, not `localhost`, and add the port: every service has its own address and port (usually Plex `32400`, Jellyfin `8096`, Radarr `7878`, Sonarr `8989`). If a service runs behind a VPN container, use the address and port on which that container exposes it. |
| `access refused (401)` for Plex | That person's Plex token is wrong or has been revoked. Enter a new token under Settings. |
| Plex: `This address answers, but not like Plex` | The address does answer, but the answer does not come from Plex: for example a web page or another service on port 80. Check the address and the port (Plex usually uses `32400`). Open `http://IP-ADDRESS:32400/web` in a browser: if Plex does not open there, Plex runs on another address or another port. |
| Plex: `Connected, but this token sees no libraries` | The address is right, but this token sees no library. Under **Settings, Connections** use the token of the **owner** of the server (not of a guest or a managed account), and check in Plex itself that there are libraries. How to find the token is under *Finding a person's Plex token*. |
| Streaming links: `access refused` | WhatshIT shows what RapidAPI itself says. "Invalid API key": the key was not copied correctly. A RapidAPI key usually has 50 characters and WhatshIT says how many characters yours has; under Edit it shows what it ends with. "You are not subscribed to this API": choose Subscribe on the free plan of Streaming Availability, with the same application as the key. |
| Streaming links: `today's free number of requests is used up` | The free plan has 100 requests a day. Tomorrow it works again; until then the apps open on their home page. |
| Proxmox backup: `tar: ….tmp: Cannot open: Permission denied` | The backup storage is on a network drive and the unprivileged container may not write there. Set `tmpdir: /var/tmp` in `/etc/vzdump.conf` on the Proxmox host (see Maintenance). |
| Kodi: `unreachable` | Is Kodi on, and is **Allow remote control via HTTP** turned on under Settings, Services, Control? The address must be the IP address of the device with Kodi, with port 8080 (or the port you chose in Kodi). |
| Kodi: `access refused (401)` | The username or password does not match what you chose in Kodi. |
| Kodi sync: "wrong number fixed from Kodi" or "Skipped because the number from Kodi belongs to another title" | The number Kodi has for that title (usually a TVDB number stored as a TMDB number) belongs to another title at TMDB. WhatshIT fixed it itself or skipped the title. In Kodi choose the title, Information, Refresh with the right series, or fix the number in the NFO, and run Sync again. |
| Kodi: "is not in your Kodi library" | Kodi does not know the title or has no TMDB, IMDb or TVDB number for it. Refresh the title in Kodi and choose Sync in WhatshIT. |
| IPTV: `does not accept this username or password` | The login does not match what your provider gave. Watch for capitals and spaces, and that the address contains the port. |
| IPTV: `This address points to your own network` | A user may only add providers on the public internet (see Users' own IPTV). If your provider really is on your own network, set `IPTV_USER_ALLOW_PRIVATE=1` in `.env`, or enter it as admin under Settings. |
| IPTV: `This is not an m3u list` | The address does not give an m3u file (it does not start with `#EXTM3U`). Open the address in a browser: if there is a web page or an error message, it is the wrong link. |
| IPTV: `This is not an Xtream server` | The address or port is wrong, or your provider does not use Xtream. Only put the address up to and including the port in the address field, without `/get.php` or whatever follows it. |
| IPTV: under Sync it says *The provider refuses access* or *too many requests* (HTTP 403 or 429), while your login is right | Your provider is temporarily holding you back because it was asked too often (for example by an earlier, older version of WhatshIT or by testing over and over). Wait until the block is over (often a day; otherwise ask your provider) and leave WhatshIT alone in the meantime: it only tries again a day after the last attempt. After that you can update straight away with **Update IPTV now** under Settings, IPTV. |
| IPTV: playing gives `refuses this (HTTP 403)` or the video does not start | Your subscription has expired, or you are already at the number of connections you may have at the same time. Close other streams, or fill in the number of streams at the same time under Settings, IPTV, and WhatshIT refuses a second stream itself. If your provider refuses programs it does not know, set `IPTV_USER_AGENT` in `.env` to the name of a known player. |
| IPTV: a title is there, but WhatshIT does not find it | The name at your provider differs too much from the title at TMDB (another language, or a year that is wrong). WhatshIT searches on the same title and the same year; a different translation is only found through the TMDB number the provider supplies. |
| `access refused (401)` for Jellyfin | The API key is wrong. Fix it under Settings, Connections. |
| "changes are still waiting for Plex or Jellyfin" | Writing failed. Usually the server is off or the token is invalid. As soon as that works again, it goes along at the next sync by itself. |
| A user is not linked to Jellyfin | Under Settings, Users, Edit choose the Jellyfin user. If that user is called something else in `JELLYFIN_USER` than on Jellyfin, that is corrected at the first sync. |
| Adding a series fails with "no TVDB id" | TMDB has no TVDB number for this series, so Sonarr cannot find it. Add it manually in Sonarr. |

## Development

WhatshIT needs no npm packages, only Node 22.13 or newer.

```
TMDB_API_KEY=... node server.js     # start
node test/run.js                    # 115 steps against fake versions of TMDB, Plex, Jellyfin, Sonarr, Radarr, Kodi and an IPTV provider
node test/perf.js                   # speed with 5000 titles, 3 users and 40,000 watch lines
node test/upgrade.js 1.0.0=<commit>  # convert an old version from git to the current one (see Maintenance)
```

The fonts Bricolage Grotesque and Instrument Sans (SIL Open Font License) are in `public/fonts`, together with their licences.

## Sources

This product uses the TMDB API but is not endorsed or certified by TMDB. Information about streaming services comes from [JustWatch](https://www.justwatch.com), via TMDB.
