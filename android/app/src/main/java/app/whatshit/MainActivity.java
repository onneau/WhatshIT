package app.whatshit;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

/**
 * The app for Android: a thin shell around the website of your own server.
 *
 * The app does two things that an ordinary browser cannot:
 *  - it remembers the address of your server (the first time it asks for it);
 *  - it opens Plex, Jellyfin and streaming apps from a movie or episode. The website calls
 *    window.WhatshITApp for that (see Bridge below). What has to be opened is decided by the server.
 *
 * The same app also runs on Android TV. The website recognises that through Bridge.isTv() and then switches to operation with the arrows
 * and the OK button of the remote control (public/tv.js).
 */
public class MainActivity extends Activity {
    private static final String PREFS = NetGuard.PREFS;
    private static final String KEY_URL = "server_url";
    private static final String SETUP = "file:///android_asset/setup.html";

    // Some services have a different app for the TV than for the phone. The server gives the phone package name; below, each package name
    // has its TV variant. If an app is not among them, we still search by name.
    private static final String[][] TV_VARIANTS = {
            {"com.netflix.mediaclient", "com.netflix.ninja"},
            {"com.amazon.avod.thirdpartyclient", "com.amazon.amazonvideo.livingroom"},
            {"org.jellyfin.mobile", "org.jellyfin.androidtv"},
            {"com.google.android.youtube", "com.google.android.youtube.tv"},
    };

    private WebView web;
    private boolean tv = false;
    /* true until the website has asked for it once; only after a real start (not after a restore). */
    private boolean coldStart = false;
    private SharedPreferences prefs;
    private volatile boolean wipeHistory = false;
    /* The page to go back to when Android stopped the part that draws it (onRenderProcessGone). */
    private static String pageBack = null;

    // VLC for Android tells, when it is closed, how far it got. The website fetches that (vlcResult) when it is back; until then it is kept here.
    private static final String VLC = "org.videolan.vlc";
    private static final String VLC_PLAYER = "org.videolan.vlc.gui.video.VideoPlayerActivity";
    private static final int REQ_VLC = 41;
    private static final int REQ_NOTIFY = 42;
    private volatile String vlcPending = null;

    // List of apps that have a launcher icon, kept for a moment so that the interface can ask for it quickly.
    private List<String[]> launcherCache = null; // { pakketnaam, genormaliseerde naam }
    private long launcherCacheAt = 0;
    // Invitation of a link for a server that the app is not connected to yet: the address and the page that follows after Connect.
    private String pendingServer = null;
    private String pendingPage = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        // The server lets the TV open whatshit://kodi (the TV's remote service does that) to start Kodi on this TV: nothing else to do then.
        if (savedInstanceState == null && startKodiLink(getIntent())) {
            finish();
            return;
        }
        tv = detectTv();
        coldStart = savedInstanceState == null;

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B1416);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        // On a TV there is no touch screen: the remote control sends keys to the view that has focus.
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        setContentView(web);
        web.requestFocus();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        // Without this, Android puts the focus on the first part of the page at every requestFocus (also that of the keyboard): the logo.
        // The website decides itself where the focus goes (public/tv.js).
        s.setNeedInitialFocus(false);
        s.setDomStorageEnabled(true);
        // You stay logged in: the session of the app is in a cookie. Only cookies of the app itself, none from third parties.
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);
        s.setUserAgentString(s.getUserAgentString() + " WhatshITApp/" + versionName());

        web.addJavascriptInterface(new Bridge(), "WhatshITApp");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient());
        // Downloads (for example the export) we leave to the browser.
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> openWeb(url));

        // If Android has closed the app in the background (a TV with little memory does that, for example while you are watching in Kodi),
        // it comes back here on the page where you were, instead of on the start screen.
        String url = serverUrl();
        if (!tv) Notifier.schedule(this);
        if (savedInstanceState != null && url != null && web.restoreState(savedInstanceState) != null) return;
        String back = pageBack;
        pageBack = null;
        if (savedInstanceState == null && handleLink(getIntent())) return;
        if (url == null) loadSetup(null);
        else if (back != null && isOwn(Uri.parse(back))) web.loadUrl(back);
        else web.loadUrl(savedInstanceState == null ? url + Notifier.page(getIntent()) : url);
    }

    // A tap on a notification while the app is still open: go to that list.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (startKodiLink(intent)) return;
        if (handleLink(intent)) return;
        String page = Notifier.page(intent); // only "/#lists/<number>" or nothing, so it can safely be put in the script
        if (web != null && !page.isEmpty()) web.evaluateJavascript("location.hash='" + page.substring(2) + "'", null);
    }

    /* ------------------------------ invitation link ------------------------------ */

    // What goes behind the "#" of the website for a link whatshit://join?server=...&name=...&code=...: the invitation
    // (#join) if there is a code, otherwise the login screen with the name filled in (#login). Only plain text of a limited length and
    // only the characters of a code, so that nothing from a link ends up in the page as a command.
    static String joinHash(Uri link) {
        String name = cleanName(link.getQueryParameter("name"));
        String code = cleanCode(link.getQueryParameter("code"));
        if (!code.isEmpty()) return "#join?name=" + Uri.encode(name) + "&code=" + code;
        if (!name.isEmpty()) return "#login?name=" + Uri.encode(name);
        return "";
    }

    static String cleanName(String raw) {
        if (raw == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < raw.length() && b.length() < 40; i++) {
            char c = raw.charAt(i);
            if (c >= 32 && c != 127) b.append(c);
        }
        return b.toString().trim();
    }

    static String cleanCode(String raw) {
        if (raw == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < raw.length() && b.length() < 20; i++) {
            char c = raw.charAt(i);
            if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') b.append(c);
        }
        return b.toString();
    }

    // The same server? Compares the kind of address, the name, the port and the path.
    static boolean sameServer(String a, String b) {
        if (a == null || b == null) return false;
        Uri x = Uri.parse(a);
        Uri y = Uri.parse(b);
        String px = x.getPath() == null ? "" : x.getPath().replaceAll("/+$", "");
        String py = y.getPath() == null ? "" : y.getPath().replaceAll("/+$", "");
        return x.getScheme() != null && x.getScheme().equalsIgnoreCase(y.getScheme())
                && x.getHost() != null && x.getHost().equalsIgnoreCase(y.getHost())
                && portOf(x) == portOf(y) && px.equals(py);
    }

    /**
     * A link whatshit://kodi starts Kodi (the app itself stays out of sight). The server uses it to start Kodi on the TV: the Play Store,
     * which the TV's remote service otherwise asks to start an app, no longer does that on many TVs (since August 2026). The link carries
     * nothing: it only opens Kodi, and not a different app. Returns true if Kodi was started.
     */
    private boolean startKodiLink(Intent intent) {
        if (intent == null) return false;
        Uri link = intent.getData();
        if (link == null || !"whatshit".equals(link.getScheme()) || !"kodi".equals(link.getHost())) return false;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false; // opened again from the recent apps
        Intent i = launchIntent("org.xbmc.kodi");
        if (i == null) return false; // no Kodi here: the app opens as usual
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(i);
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * A link whatshit://join?server=http://192.168.1.10:8686&name=Anna[&code=...] opens the app on the invitation. A link never changes
     * the server that the app is connected to by itself: if the app has no server yet, or another one, the setup screen opens with the
     * address filled in and the invitation follows only after a tap on Connect. Returns true if the intent was such a link.
     */
    private boolean handleLink(Intent intent) {
        if (intent == null || web == null) return false;
        Uri link = intent.getData();
        if (link == null || !"whatshit".equals(link.getScheme()) || !"join".equals(link.getHost())) return false;
        // Opened again from the recent apps: Android then gives the old intent once more, but nobody tapped the link.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        String hash = joinHash(link);
        String page = hash.isEmpty() ? "" : "/" + hash;
        String server = normalise(link.getQueryParameter("server"));
        String saved = serverUrl();
        pendingServer = null;
        pendingPage = null;
        if (saved != null && (server == null || sameServer(server, saved))) {
            web.loadUrl(saved + page);
        } else if (server == null) {
            loadSetup(null);
        } else {
            pendingServer = server;
            pendingPage = page;
            web.loadUrl(SETUP + "?server=" + Uri.encode(server));
        }
        return true;
    }

    // The answer to Android's question whether the app may show notifications: the settings page shows it.
    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == REQ_NOTIFY) tellNotify();
    }

    private void tellNotify() {
        if (web != null) web.evaluateJavascript("dispatchEvent(new Event('notifychange'))", null);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    // Back (on the TV: the Back button of the remote control): first the page itself is asked to close whatever is open (a detail panel or
    // the sync menu), after that it goes one step back in the history, and only then the app closes.
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript(
                "(function(){try{return typeof window.whatshitBack==='function'&&window.whatshitBack()===true}catch(e){return false}})()",
                value -> {
                    if ("true".equals(value)) return;
                    if (web != null && web.canGoBack()) web.goBack();
                    else super.onBackPressed();
                });
    }

    // The OK button of a remote control is "DPAD_CENTER" for Android. We give the page an ordinary Enter for it, so that a button, a link
    // or an input field always responds to it, regardless of how the WebView version converts this.
    @Override
    public boolean dispatchKeyEvent(KeyEvent ev) {
        if (tv && ev.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER) {
            KeyEvent enter = new KeyEvent(ev.getDownTime(), ev.getEventTime(), ev.getAction(), KeyEvent.KEYCODE_ENTER,
                    ev.getRepeatCount(), ev.getMetaState(), ev.getDeviceId(), ev.getScanCode(), ev.getFlags(), ev.getSource());
            return super.dispatchKeyEvent(enter);
        }
        return super.dispatchKeyEvent(ev);
    }

    // Is the app running on an Android TV (or a device that reports itself as one)?
    private boolean detectTv() {
        try {
            UiModeManager um = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
            if (um != null && um.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        } catch (RuntimeException e) {
            // no UiModeManager: then we look below at the properties of the device
        }
        PackageManager pm = getPackageManager();
        return pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK) || pm.hasSystemFeature("android.software.leanback_only");
    }

    // Android only writes cookies to disk after a while. When the app is moved away we do that right away, so that you stay logged in even
    // after closing the app (or a restart of the phone).
    @Override
    protected void onPause() {
        Notifier.visible = false;
        CookieManager.getInstance().flush();
        super.onPause();
        if (web != null) web.onPause();
    }

    /* true once the app has been moved out of sight (to VLC or Kodi, for example): then the page is drawn again when it comes back. */
    private boolean wasAway = false;

    @Override
    protected void onStop() {
        wasAway = true;
        super.onStop();
    }

    // Back from VLC: let the website know that there is an answer to fetch (it also looks for itself when it starts and when it is shown).
    @Override
    protected void onResume() {
        super.onResume();
        Notifier.visible = true;
        if (web != null) {
            web.onResume();
            if (wasAway) redrawAfterAway();
        }
        wasAway = false;
        tellVlc();
        tellNotify();
    }

    // After a player the page can stay black on some TVs until something makes it draw again (the background of the view is nearly black, so
    // an undrawn page looks like a black screen). So the view is asked to draw itself, the remote control gets its focus back, and shortly
    // after, when the screen is really there again, the page is asked to paint itself once more.
    private void redrawAfterAway() {
        final WebView w = web;
        if (w == null) return;
        if (tv && !w.hasFocus()) w.requestFocus();
        w.invalidate();
        w.postDelayed(() -> {
            if (web != w) return;
            w.invalidate();
            w.evaluateJavascript("(function(){try{var d=document.documentElement;var r=function(){d.style.opacity=''};d.style.opacity='0.999';"
                    + "requestAnimationFrame(function(){requestAnimationFrame(r)});setTimeout(r,1000)}catch(e){}})()", null);
        }, 300);
    }

    private void tellVlc() {
        if (vlcPending == null || web == null) return;
        web.evaluateJavascript("(function(){try{if(typeof window.whatshitVlcResult==='function')window.whatshitVlcResult()}catch(e){}})()", null);
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int code, Intent data) {
        super.onActivityResult(request, code, data);
        if (request != REQ_VLC) return;
        try {
            JSONObject o = new JSONObject();
            o.put("code", code);
            o.put("position", extraLong(data, "extra_position"));
            o.put("duration", extraLong(data, "extra_duration"));
            vlcPending = o.toString();
        } catch (JSONException e) {
            vlcPending = null;
        }
        tellVlc();
    }

    // A number from VLC's answer (milliseconds), or -1 if it is not there. VLC may give it as int or as long.
    @SuppressWarnings("deprecation")
    private static long extraLong(Intent data, String key) {
        if (data == null || data.getExtras() == null) return -1;
        Object v = data.getExtras().get(key);
        return v instanceof Number ? ((Number) v).longValue() : -1;
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface("WhatshITApp");
            web.destroy();
        }
        super.onDestroy();
    }

    /* ------------------------------ server address ------------------------------ */

    private String serverUrl() {
        String u = prefs.getString(KEY_URL, null);
        return (u == null || u.isEmpty()) ? null : u;
    }

    // Turns "192.168.1.10:8686" into a usable address. null = not a valid address.
    static String normalise(String raw) {
        if (raw == null) return null;
        String u = raw.trim();
        if (u.isEmpty()) return null;
        if (!u.contains("://")) u = "http://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        Uri p = Uri.parse(u);
        String scheme = p.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return null;
        if (p.getHost() == null || p.getHost().isEmpty()) return null;
        return u;
    }

    private void loadSetup(String error) {
        web.loadUrl(error == null ? SETUP : SETUP + "?error=" + Uri.encode(error));
    }

    private static int portOf(Uri u) {
        int p = u.getPort();
        if (p != -1) return p;
        return "https".equals(u.getScheme()) ? 443 : 80;
    }

    // Pages of its own (the server and the settings screen) stay in the app, everything else goes to the browser.
    private boolean isOwn(Uri u) {
        if (u == null) return false;
        if ("file".equals(u.getScheme())) {
            return u.getPath() != null && u.getPath().startsWith("/android_asset/");
        }
        String base = serverUrl();
        if (base == null) return false;
        Uri b = Uri.parse(base);
        return b.getScheme() != null && b.getScheme().equals(u.getScheme())
                && b.getHost() != null && b.getHost().equalsIgnoreCase(u.getHost())
                && portOf(b) == portOf(u);
    }

    private String versionName() {
        try {
            PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
            return p.versionName == null ? "" : p.versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    @SuppressWarnings("deprecation")
    private int versionCode() {
        try {
            PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? (int) p.getLongVersionCode() : p.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    private class Client extends WebViewClient {
        // Android can stop the part that draws the page while a player needs the memory. Without this the app closes or stays black; now it
        // starts again on the page where it was.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web) return true;
            pageBack = view.getUrl();
            web.removeJavascriptInterface("WhatshITApp");
            web.destroy();
            web = null;
            recreate();
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (isOwn(u)) return false;
            openWeb(u.toString());
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            if ("file".equals(request.getUrl().getScheme())) return;
            loadSetup("@connect_failed|" + request.getUrl().getScheme() + "://" + request.getUrl().getAuthority() + "|" + error.getDescription());
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            // After saving the address, "back" should not go to the settings screen.
            if (wipeHistory && url != null && !url.startsWith("file:")) {
                wipeHistory = false;
                view.clearHistory();
            }
        }
    }

    /* ------------------------------ opening apps and links ------------------------------ */

    private boolean start(Intent i) {
        try {
            startActivity(i);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    // A video file or stream (http or https) goes to a video player such as VLC or MX Player. If the phone does not choose one itself,
    // Android shows the choice. If there is no player, the website gets a message. You get the choice every time (for example Kodi or VLC)
    // and cannot choose "always": an ordinary choice list of Android remembers nothing, unlike the default screen with "Just once" and
    // "Always".
    private String openVideo(String url, String title) {
        Uri u = Uri.parse(url);
        String scheme = u.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return "error:@no_video_url";
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(u, "video/*");
        @SuppressWarnings("deprecation")
        List<ResolveInfo> players = getPackageManager().queryIntentActivities(i, 0);
        if (players.isEmpty()) return "error:@no_player";
        if (tv) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); // see openVlc
        return start(Intent.createChooser(i, title == null ? "Play with" : title)) ? "ok" : "error:@no_player";
    }

    private boolean vlcInstalled() {
        try {
            getPackageManager().getPackageInfo(VLC, 0); // visible through <queries> in the manifest
            return true;
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return false;
        }
    }

    private boolean startForResult(Intent i) {
        try {
            startActivityForResult(i, REQ_VLC);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    // Plays a stream in VLC, from the point where you left off, and asks VLC to say where it stopped (see onActivityResult). VLC only gives an
    // answer when the player screen itself is started; if Android does not allow that, VLC is started in the ordinary way: it plays, but
    // there is no answer (the website then asks afterwards, as with any other player).
    private String openVlc(String json) throws JSONException {
        JSONObject o = new JSONObject(json);
        String video = str(o, "video_url");
        Uri u = video == null ? null : Uri.parse(video);
        String scheme = u == null ? null : u.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return "error:@no_video_url";
        if (!NetGuard.allowed(getApplicationContext())) return "wifi";
        if (!vlcInstalled()) return "missing";
        vlcPending = null; // an answer that was never fetched does not belong to this one
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(u, "video/*");
        i.setPackage(VLC);
        String title = str(o, "title");
        if (title != null) i.putExtra("title", title);
        long position = o.optLong("position_ms", 0);
        if (position > 0) i.putExtra("position", position);
        else i.putExtra("from_start", true);
        // On a TV the player has to start on its own. Started from within this app (which is what it takes to get an answer), newer versions of
        // VLC there open a second player screen and close the first: a black screen, and you are back here at once.
        // And it is the player screen itself that is started: the ordinary way goes through a transparent screen of VLC that stays under the
        // player. If that stays behind after the player has closed, all you see is black.
        Intent player = new Intent(i);
        player.setClassName(VLC, VLC_PLAYER);
        if (tv) {
            player.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            return start(player) || start(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) ? "ok" : "error:@no_player";
        }
        return startForResult(player) || startForResult(i) ? "ok" : "error:@no_player";
    }

    // The TV apps that open YouTube links, in order of preference. An ordinary link usually opens nothing at all on a TV.
    private static final String[] YOUTUBE_TV_APPS = {"com.google.android.youtube.tv", "com.google.android.youtube.tvkids", "com.liskovsoft.smarttubetv"};

    private static boolean isYoutubeHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("youtu.be") || h.equals("youtube.com") || h.endsWith(".youtube.com");
    }

    // The video in a youtube address (watch?v=, youtu.be/, embed/, shorts/), or null.
    private static String youtubeId(Uri u) {
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        String id = null;
        List<String> seg = u.getPathSegments();
        if (host.equals("youtu.be")) {
            if (!seg.isEmpty()) id = seg.get(0);
        } else if (seg.size() == 1 && seg.get(0).equals("watch")) {
            id = u.getQueryParameter("v");
        } else if (seg.size() >= 2 && (seg.get(0).equals("embed") || seg.get(0).equals("shorts") || seg.get(0).equals("live"))) {
            id = seg.get(1);
        }
        return id != null && id.matches("[A-Za-z0-9_-]{6,20}") ? id : null;
    }

    // On a TV: first the YouTube app of the TV itself (for a video directly with vnd.youtube, otherwise with the web address), only then
    // the ordinary way. On a phone the address itself already does what it should. The address is vnd.youtube://ID (with two slashes, which
    // is how the video appears in the address in the common TV integrations). With vnd.youtube:ID (without slashes, as up to app 1.4.1) the
    // TV app only opened the start screen and played nothing.
    private boolean openYoutubeOnTv(Uri u) {
        String id = youtubeId(u);
        for (String pkg : YOUTUBE_TV_APPS) {
            if (id != null) {
                Intent direct = new Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube://" + id));
                direct.setPackage(pkg);
                if (start(direct)) return true;
            }
            Intent link = new Intent(Intent.ACTION_VIEW, u);
            link.setPackage(pkg);
            if (start(link)) return true;
        }
        return false;
    }

    // Only ordinary web addresses go to the browser.
    private boolean openWeb(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url);
        String scheme = u.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return false;
        if (tv && isYoutubeHost(u.getHost()) && openYoutubeOnTv(u)) return true;
        return start(new Intent(Intent.ACTION_VIEW, u));
    }

    private static String norm(String s) {
        if (s == null) return "";
        String t = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        t = t.toLowerCase(Locale.ROOT).replace("+", "plus");
        return t.replaceAll("[^a-z0-9]", "");
    }

    private synchronized List<String[]> launchers() {
        long now = System.currentTimeMillis();
        if (launcherCache != null && now - launcherCacheAt < 30000) return launcherCache;
        PackageManager pm = getPackageManager();
        List<String[]> list = new ArrayList<>();
        List<String> seen = new ArrayList<>();
        // Phone apps have an ordinary launcher icon, TV apps a leanback launcher icon (and sometimes both).
        for (String category : new String[]{Intent.CATEGORY_LAUNCHER, Intent.CATEGORY_LEANBACK_LAUNCHER}) {
            Intent main = new Intent(Intent.ACTION_MAIN).addCategory(category);
            @SuppressWarnings("deprecation")
            List<ResolveInfo> found = pm.queryIntentActivities(main, 0);
            for (ResolveInfo ri : found) {
                String pkg = ri.activityInfo.packageName;
                if (pkg.equals(getPackageName()) || seen.contains(pkg)) continue;
                seen.add(pkg);
                list.add(new String[]{pkg, norm(String.valueOf(ri.loadLabel(pm)))});
            }
        }
        launcherCache = list;
        launcherCacheAt = now;
        return list;
    }

    // The intent with which you start an app: the ordinary launcher icon, and otherwise that of the TV.
    private Intent launchIntent(String pkg) {
        PackageManager pm = getPackageManager();
        Intent i = pm.getLaunchIntentForPackage(pkg);
        if (i == null) i = pm.getLeanbackLaunchIntentForPackage(pkg);
        return i;
    }

    // Looks up the app of a service: first by known package names (and their TV variant), then by the name of the app. null = not found.
    private String findApp(String name, JSONArray packages) {
        if (packages != null) {
            for (int k = 0; k < packages.length(); k++) {
                String p = packages.optString(k, "");
                if (p.isEmpty()) continue;
                if (launchIntent(p) != null) return p;
                for (String[] pair : TV_VARIANTS) {
                    if (pair[0].equals(p) && launchIntent(pair[1]) != null) return pair[1];
                }
            }
        }
        String want = norm(name);
        if (want.length() < 3) return null;
        List<String[]> apps = launchers();
        for (String[] a : apps) if (a[1].equals(want)) return a[0];
        // "Amazon Prime Video" belongs to the app "Prime Video", but not to just any app called "Video". That is why the part that matches
        // has to be at least 6 characters long.
        for (String[] a : apps) {
            if (Math.min(a[1].length(), want.length()) >= 6 && (a[1].contains(want) || want.contains(a[1]))) return a[0];
        }
        return null;
    }

    private static String str(JSONObject o, String key) {
        if (o == null || o.isNull(key)) return null;
        String v = o.optString(key, "");
        return v.isEmpty() ? null : v;
    }

    private static void putExtras(Intent i, JSONObject extras) throws JSONException {
        if (extras == null) return;
        Iterator<String> keys = extras.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            Object v = extras.get(k);
            if (v instanceof Boolean) i.putExtra(k, ((Boolean) v).booleanValue());
            else if (v instanceof Integer) i.putExtra(k, ((Integer) v).intValue());
            else if (v instanceof Long) i.putExtra(k, ((Long) v).longValue());
            else if (v instanceof String) i.putExtra(k, (String) v);
        }
    }

    private <T> T onUi(Callable<T> c) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return c.call();
        FutureTask<T> t = new FutureTask<>(c);
        runOnUiThread(t);
        return t.get(5, TimeUnit.SECONDS);
    }

    // Answer to the website: "ok" (opened on the title), "launched" (app opened, you have to search yourself), "web" (opened in the
    // browser), "missing" (not found) or "error:...".
    private String openSpec(String json) throws JSONException {
        JSONObject o = new JSONObject(json);

        String url = str(o, "url");
        if (url != null) return openWeb(url) ? "ok" : "error:@no_app_for_link";

        String video = str(o, "video_url");
        if (video != null) {
            // A stream over mobile internet costs a lot of data: without wifi (and with "Wifi only" on) it does not open.
            if (!NetGuard.allowed(getApplicationContext())) return "wifi";
            return openVideo(video, str(o, "chooser_title"));
        }

        String pkg = findApp(str(o, "name"), o.optJSONArray("packages"));
        if (pkg != null) {
            JSONObject dl = o.optJSONObject("deep_link");
            String uri = str(dl, "uri");
            if (uri != null) {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));
                i.setPackage(pkg);
                putExtras(i, dl.optJSONObject("extras"));
                if (start(i)) return "ok";
            }
            Intent launch = launchIntent(pkg);
            if (launch != null && start(launch)) return "launched";
        }
        String fallback = str(o, "fallback_url");
        if (fallback != null && openWeb(fallback)) return "web";
        return "missing";
    }

    /* ------------------------------ bridge to the website ------------------------------ */

    /* What the website (and the settings screen) can call through window.WhatshITApp. */
    public class Bridge {
        @JavascriptInterface
        public String version() {
            return versionName();
        }

        /* Is the app running on an Android TV? Then the website switches to operation with the remote control. */
        @JavascriptInterface
        public boolean isTv() {
            return tv;
        }

        /* Closes the app completely (also from the list of recent apps). The website asks for confirmation first. */
        @JavascriptInterface
        public void exit() {
            runOnUiThread(() -> finishAndRemoveTask());
        }

        /* Shows the on-screen keyboard: on a TV that does not happen by itself when an input field gets focus. */
        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(() -> {
                if (web == null) return;
                if (!web.hasFocus()) web.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                // Deliberately an ordinary (not implicit) request: an implicit keyboard disappears again as soon as the focus briefly
                // shifts.
                if (imm != null) imm.showSoftInput(web, 0);
            });
        }

        /* Hides the on-screen keyboard again, for example when you leave the input field on the TV. */
        @JavascriptInterface
        public void hideKeyboard() {
            runOnUiThread(() -> {
                if (web == null) return;
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(web.getWindowToken(), 0);
            });
        }

        /**
         * Has the app just been started completely anew (not come back after a trip to Kodi or a restore after a memory shortage)? Only the
         * first time after starting does this give true. The TV then first shows "Who's watching?".
         */
        @JavascriptInterface
        public boolean coldStart() {
            boolean was = coldStart;
            coldStart = false;
            return was;
        }

        @JavascriptInterface
        public String getServerUrl() {
            String u = serverUrl();
            return u == null ? "" : u;
        }

        @JavascriptInterface
        public String saveServerUrl(String raw) {
            final String url = normalise(raw);
            if (url == null) return "error:@bad_server_url";
            prefs.edit().putString(KEY_URL, url).remove(Notifier.KEY_MARKS).apply(); // another server counts anew
            wipeHistory = true;
            // The invitation of a link goes along only if it is the address from that link (and not one typed in over it).
            final String page = pendingPage != null && sameServer(url, pendingServer) ? pendingPage : "";
            pendingServer = null;
            pendingPage = null;
            runOnUiThread(() -> web.loadUrl(url + page));
            return "ok";
        }

        @JavascriptInterface
        public void changeServer() {
            pendingServer = null;
            pendingPage = null;
            runOnUiThread(() -> loadSetup(null));
        }

        /* Is the app of this service on the phone? Returns the package name or "". */
        @JavascriptInterface
        public String installed(String json) {
            try {
                JSONObject o = new JSONObject(json);
                String p = findApp(str(o, "name"), o.optJSONArray("packages"));
                return p == null ? "" : p;
            } catch (JSONException | RuntimeException e) {
                return "";
            }
        }

        /* The version number of the app itself (an integer that goes up with every new version). */
        @JavascriptInterface
        public int versionCode() {
            return MainActivity.this.versionCode();
        }

        /* "wifi" (no data limit), "mobile" (mobile internet or a metered connection) or "none". */
        @JavascriptInterface
        public String network() {
            return NetGuard.kind(getApplicationContext());
        }

        /* Is "Wifi only" on? By default it is. */
        @JavascriptInterface
        public boolean wifiOnly() {
            return NetGuard.wifiOnly(getApplicationContext());
        }

        @JavascriptInterface
        public void setWifiOnly(boolean on) {
            NetGuard.setWifiOnly(getApplicationContext(), on);
        }

        /* May data be used now for refreshing, an app update or a stream? */
        @JavascriptInterface
        public boolean dataAllowed() {
            return NetGuard.allowed(getApplicationContext());
        }

        /**
         * Fetches the newest version of the app from your own server and lets Android install it. Answer: "started", "busy" (one is already
         * running), "wifi" (no wifi), "permission" (first give permission to install apps) or "error:...". Follow the progress with
         * updateState().
         */
        @JavascriptInterface
        public String updateApp() {
            final String base = serverUrl();
            if (base == null) return "error:@no_server_url";
            if (!NetGuard.allowed(getApplicationContext())) return "wifi";
            if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                try {
                    Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
                    return start(i) ? "permission" : "error:@no_install_screen";
                } catch (RuntimeException e) {
                    return "error:@permission_failed";
                }
            }
            return Updater.start(getApplicationContext(), base, MainActivity.this.versionCode()) ? "started" : "busy";
        }

        /** {"state": idle|checking|downloading|installing|confirm|done|current|error, "percent": 0-100, "message": "..."} */
        @JavascriptInterface
        public String updateState() {
            return Updater.json();
        }

        /* Is VLC on this device (and does this version of the app know how to ask it where it stopped)? */
        @JavascriptInterface
        public boolean vlcReady() {
            return vlcInstalled();
        }

        /* Plays a stream in VLC: {"video_url", "title", "position_ms"}. Answer like open(): "ok", "missing", "wifi" or "error:...". */
        @JavascriptInterface
        public String vlcPlay(final String json) {
            try {
                return onUi(() -> openVlc(json));
            } catch (Exception e) {
                return "error:" + e.getMessage();
            }
        }

        /* Where VLC stopped, once: {"code", "position", "duration"} (milliseconds, -1 = not given), or "" if there is no answer. */
        @JavascriptInterface
        public String vlcResult() {
            String r = vlcPending;
            vlcPending = null;
            return r == null ? "" : r;
        }

        /* Notifications: "none" (a TV), "ask" (never chosen yet), "on", "off" or "blocked" (on here, but Android does not allow them). */
        @JavascriptInterface
        public String notifyState() {
            return tv ? "none" : Notifier.state(getApplicationContext());
        }

        /* Switches notifications on or off. Android asks for permission itself; if it was refused before, its settings screen opens. */
        @JavascriptInterface
        public void setNotify(final boolean on) {
            if (tv) return;
            runOnUiThread(() -> {
                boolean first = "ask".equals(Notifier.state(MainActivity.this));
                Notifier.set(MainActivity.this, on);
                if (!on || Notifier.allowed(MainActivity.this)) return;
                if (first && Build.VERSION.SDK_INT >= 33) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFY);
                } else if (!first) {
                    start(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
                }
            });
        }

        /* What the website has already shown ({"channel", "items": [{"key", "mark"}]}): no notification for that any more. */
        @JavascriptInterface
        public void inboxSeen(String json) {
            if (!tv) Notifier.seen(getApplicationContext(), json);
        }

        @JavascriptInterface
        public String open(final String json) {
            try {
                return onUi(() -> openSpec(json));
            } catch (Exception e) {
                return "error:" + e.getMessage();
            }
        }
    }
}
