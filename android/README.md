# WhatshIT for Android

A thin app (only the Android framework, no extra libraries) around your own WhatshIT website. See the main README for installing and using it.

- `app/src/main/java/app/whatshit/MainActivity.java`: the WebView, remembering your server address and the bridge `window.WhatshITApp` through which the website opens Plex, Jellyfin and streaming apps.
- `app/src/main/assets/setup.html`: the screen where you enter the server address (also works with a TV's remote control).
- Link `whatshit://join?server=…&name=…[&code=…]` (from app version 1.9.0, `handleLink` in `MainActivity.java`): opens the app on the invitation or the login screen. The app has `launchMode="singleTop"` and the manifest an `intent-filter` for only this address. The name (40 characters) and the code (letters, digits and a dash, 20 characters) are cleaned up. The server address from the link is never taken over without a tap: if it is not the address that the app is connected to already, `setup.html?server=…` shows the address with a question to check it, and `saveServerUrl` only attaches the invitation if the address stayed the same.
- Link `whatshit://kodi` (from app version 1.9.3, `startKodiLink` in `MainActivity.java`): only starts Kodi (`org.xbmc.kodi`) and keeps the app itself out of sight. The server lets the TV open this address to start Kodi on the TV, because since August 2026 the Play Store on many TVs no longer starts apps through `market://launch`. The address carries nothing and never opens any other app; if Kodi is not there, the app simply opens. The manifest has its own `intent-filter` for it.
- `app/src/main/res/drawable-*/banner.png`: the banner on the Android TV home screen (own design, 320x180 px and larger), next to the ordinary icon. The manifest registers the app with `LEANBACK_LAUNCHER` and does not require a touch screen.
- `app/build.gradle.kts`: signs the release build with a fixed key, so a new version can be installed over the old one. The key itself is never in the repository (see Signing below).

## Building

GitHub does that for you (`.github/workflows/android.yml`). You can also build it yourself with JDK 17 or newer and the Android SDK (platform 36):

```
cd android
./gradlew assembleRelease
```

The APK is then in `app/build/outputs/apk/release/`.

**Signing.** The release build is signed with a key of your own, so a new version can be installed over the old one (your server address is kept). The key is never kept in the repository. Create one once (`keytool -genkeypair -v -keystore whatshit.keystore -alias whatshit -keyalg RSA -keysize 4096 -validity 36500`), keep the file and its passwords safe, and give the workflow these repository secrets (Settings, Secrets and variables, Actions): `ANDROID_KEYSTORE_BASE64` (the keystore file as base64, for example `base64 -w0 whatshit.keystore`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. For a local build set `ANDROID_KEYSTORE_FILE` (the path to the file) and the other three as environment variables. Without a key the build is signed with Android's debug key: fine for trying it out, but an app signed with another key can only be replaced by uninstalling it first.

The workflow also puts the built APK in `dist/WhatshIT.apk` in the repository, with `dist/WhatshIT.json` (version, checksum, size) next to it. That way the ordinary update of the server includes the newest app and the app can update itself. With every change to the app, raise `versionCode` (and `versionName`) in `app/build.gradle.kts`, otherwise the app sees no newer version. After such a build step there is an extra commit from GitHub on `main`: fetch it (`git pull --rebase`) before you push again yourself.

**The build tools stay up to date by themselves.** Every week GitHub (Dependabot) looks for new versions of Gradle, the Android plugin and the parts of the workflow. A proposal is first tried out by building the app with it, and merged only if that works. If it does not, the proposal stays open and nothing changes. Only a new major version of `actions/checkout` has to be merged by you (Pull requests, Merge): GitHub may not change a workflow by itself.

## The bridge to the website

The website asks for `window.WhatshITApp` and only uses it if it exists, so the same website also works in a browser.

| Call | What it does |
| --- | --- |
| `open(json)` | Opens an app or link. `{"url": "https://…"}` opens the browser. `{"name", "packages", "deep_link": {"uri", "extras"}, "fallback_url"}` looks for the app (first by package name, then by the app's name), tries the `deep_link`, otherwise starts the app, and otherwise opens `fallback_url`. Response: `ok`, `launched`, `web`, `missing` or `error:…`. `{"video_url": "https://…"}` opens a video (http or https) in a video player on the phone; without a player the response is `error:…`. |
| `vlcReady()`, `vlcPlay(json)`, `vlcResult()` | VLC for Android (`org.videolan.vlc`) can say, when it is closed, how far you got. `vlcReady()` is `true` if VLC is on the device (for that the package is listed in `<queries>` in the manifest). `vlcPlay({"video_url", "title", "position_ms"})` starts the player screen itself (`org.videolan.vlc.gui.video.VideoPlayerActivity`) with `startActivityForResult`, with the extras `position` (milliseconds) or `from_start`, and falls back to an ordinary start of VLC if Android does not allow that (it plays then, but there is no answer). Answer like `open`: `ok`, `missing`, `wifi` or `error:…`. `vlcResult()` gives VLC's answer once, as `{"code", "position", "duration"}` (milliseconds, -1 = not given), or an empty text. After VLC is closed the app also calls `window.whatshitVlcResult()` if the page is there; otherwise the website asks by itself on starting and on coming back. Since app 1.6.0. |
| `installed(json)` | The package name of a service's app, or an empty text if it is not on the phone. |
| `getServerUrl()`, `saveServerUrl(url)`, `changeServer()` | Read, save and change the server address. |
| `version()`, `versionCode()` | The version name (for example `1.4.1`) and the app's version number (an integer that goes up with every new version). |
| `network()` | `wifi` (a connection without a data limit, also a cable on the TV or a VPN over wifi), `mobile` (mobile data or a network that Android sees as metered) or `none`. Needs `ACCESS_NETWORK_STATE`. |
| `wifiOnly()`, `setWifiOnly(on)` | The **Wifi only** switch (on by default), kept in the app. |
| `dataAllowed()` | `true` if heavy things are allowed now: no switch, or wifi. The website uses this for refreshing and streams; `open({"video_url"})` also checks it itself and otherwise responds `wifi`. |
| `updateApp()` | Fetches the newest app from your own server (`/api/app` and `/api/app/download`, with the WebView's login), checks the checksum and lets Android install it. Response: `started`, `busy`, `wifi` or `permission` (first allow "Install unknown apps"; the app opens that screen itself) or `error:…`. |
| `updateState()` | `{"state", "percent", "message"}` with state `idle`, `checking`, `downloading`, `installing`, `confirm`, `done`, `current` or `error`. |
| `notifyState()`, `setNotify(on)`, `inboxSeen(json)` | Notifications about lists (`Notifier.java`, a `JobService` that asks for `/api/inbox` about every 15 minutes). `notifyState()` is `none` (TV), `ask` (never chosen yet), `on`, `off` or `blocked` (on here, but Android does not allow it). `inboxSeen` reports what the website has already shown, so that no notification comes for that any more. After Android's question the page gets the event `notifychange`. Since app 1.7.0. |
| `exit()` | Quits WhatshIT completely, also from the list of recent apps (`finishAndRemoveTask`). Since app 1.5.0; the website only shows the **Quit** button if the app can do this. |
| `isTv()` | `true` on an Android TV. The website then turns on TV mode (`public/tv.js`): arrows, OK and Back of the remote control, a larger display and a clear focus border. |
| `showKeyboard()`, `hideKeyboard()` | Show and hide the on-screen keyboard. On a TV that does not happen by itself; the website only does it after OK on an input field and hides it again when you leave the field. |
| `coldStart()` | `true` the first time the website asks after a real start of the app. After a restore of a closed app (for example after a trip to Kodi) it is `false`. On `true` the TV first shows "Who's watching?". |

The page can offer `window.whatshitBack()` itself. If the user presses Back, the app calls that first: if it returns `true`, something was closed (a panel or menu) and Back does nothing else; otherwise the app goes a step back in the history and then closes. On the TV the OK button (`DPAD_CENTER`) is also sent to the page as an ordinary Enter. The app also finds apps that are only for the TV (leanback launcher icon), and for Netflix, Prime Video, Jellyfin and YouTube it knows the TV package name next to the phone package name (`TV_VARIANTS`).

What has to be opened (which package names, which links) is decided by the server in `src/sources.js`. That way you can change it without building a new app.

Also in `MainActivity`: a video link (**Open in player**) always goes through Android's chooser (`Intent.createChooser`), so there is no "just once or always" that fixes a choice. On a TV a YouTube link opens the YouTube app for TV (`com.google.android.youtube.tv`, then SmartTube) with the address `vnd.youtube://<id>` (with two slashes; without those slashes, as up to app 1.4.1, the TV app only opened the home screen), and otherwise the browser. The WebView's state is saved (`onSaveInstanceState`) and restored if Android closed the app in the background.
