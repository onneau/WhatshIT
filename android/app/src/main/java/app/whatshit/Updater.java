package app.whatshit;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.webkit.CookieManager;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.security.MessageDigest;
import java.util.List;

/**
 * Updates the app from your own server. The server keeps the newest APK (see dist/ in the repo); the app first asks what is available,
 * downloads the file only over wifi (or if you have allowed that), checks the checksum and then hands it to Android to install. Android
 * itself still asks for confirmation, and refuses any version that is not signed with the same key as the installed app.
 *
 * The address only comes from the saved server address of the app, never from the web page.
 */
final class Updater {
    private static final int MAX_APK = 150 * 1024 * 1024;
    private static final String HEX = "0123456789abcdef";

    private static final Object LOCK = new Object();
    private static volatile String state = "idle"; // idle, checking, downloading, installing, confirm, done, current, error
    private static volatile int percent = 0;
    private static volatile String message = "";
    private static volatile int session = -1;
    private static boolean running = false;

    private Updater() {
    }

    static int sessionId() {
        return session;
    }

    static void set(String s, int p, String m) {
        state = s;
        percent = p;
        message = m == null ? "" : m;
    }

    static void fail(String m) {
        set("error", 0, m);
    }

    /* For the website: {state, percent, message}. */
    static String json() {
        try {
            return new JSONObject().put("state", state).put("percent", percent).put("message", message).toString();
        } catch (JSONException e) {
            return "{\"state\":\"error\",\"percent\":0,\"message\":\"\"}";
        }
    }

    /* Starts the update in the background. false = one is already running. */
    static boolean start(final Context ctx, final String base, final int ownVersionCode) {
        synchronized (LOCK) {
            if (running) return false;
            running = true;
        }
        set("checking", 0, "@checking");
        Thread t = new Thread(() -> {
            try {
                run(ctx, base, ownVersionCode);
            } catch (Exception e) {
                // no details in the message: they could contain the server address or a session
                fail(e instanceof Stop ? e.getMessage() : "@update_failed");
            } finally {
                synchronized (LOCK) {
                    running = false;
                }
            }
        }, "whatshit-update");
        t.start();
        return true;
    }

    /* An intended stop with a message for the user. */
    private static final class Stop extends Exception {
        private static final long serialVersionUID = 1L;

        Stop(String m) {
            super(m);
        }
    }

    private static HttpURLConnection open(String base, String path) throws IOException {
        HttpURLConnection c = (HttpURLConnection) URI.create(base + path).toURL().openConnection();
        c.setInstanceFollowRedirects(false); // the session cookie only goes to the server itself
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestProperty("Accept-Encoding", "identity");
        String cookie = CookieManager.getInstance().getCookie(base + "/");
        if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);
        return c;
    }

    private static void run(Context ctx, String base, int own) throws Exception {
        if (!NetGuard.allowed(ctx)) throw new Stop(waitMessage(ctx));

        // 1. What is available?
        JSONObject info;
        HttpURLConnection c = open(base, "/api/app");
        try {
            if (c.getResponseCode() != 200) throw new Stop("@no_update_info");
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    bo.write(buf, 0, n);
                    if (bo.size() > 4096) throw new Stop("@unexpected_response");
                }
            }
            info = new JSONObject(bo.toString("UTF-8"));
        } finally {
            c.disconnect();
        }
        if (!info.optBoolean("available", false)) throw new Stop("@no_new_version");
        int code = info.optInt("version_code", 0);
        if (code <= own) {
            set("current", 0, "@up_to_date");
            return;
        }
        long size = info.optLong("size", 0);
        String want = info.optString("sha256", "");
        if (size <= 0 || size > MAX_APK || !want.matches("[0-9a-f]{64}")) throw new Stop("@bad_update_info");

        // 2. Fetch it, straight into the install session of Android
        PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
        try {
            List<PackageInstaller.SessionInfo> old = pi.getMySessions();
            for (PackageInstaller.SessionInfo si : old) pi.abandonSession(si.getSessionId());
        } catch (RuntimeException e) {
            // cleaning up old sessions is a bonus
        }
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(ctx.getPackageName());
        params.setSize(size);
        int id = pi.createSession(params);
        session = id;
        PackageInstaller.Session s = pi.openSession(id);
        boolean committed = false;
        try {
            set("downloading", 0, "@downloading");
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            HttpURLConnection d = open(base, "/api/app/download");
            try {
                if (d.getResponseCode() != 200) throw new Stop("@download_refused");
                if (d.getContentLengthLong() != size) throw new Stop("@file_changed");
                try (InputStream in = d.getInputStream(); OutputStream out = s.openWrite("update.apk", 0, size)) {
                    byte[] buf = new byte[64 * 1024];
                    long done = 0;
                    long lastCheck = 0;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        done += n;
                        if (done > size) throw new Stop("@file_too_big");
                        md.update(buf, 0, n);
                        out.write(buf, 0, n);
                        percent = (int) (done * 100 / size);
                        if (done - lastCheck >= 1024 * 1024) {
                            lastCheck = done;
                            // If the wifi drops during the download, we stop right away.
                            if (!NetGuard.allowed(ctx)) throw new Stop(waitMessage(ctx));
                        }
                    }
                    if (done != size) throw new Stop("@download_aborted");
                    s.fsync(out);
                }
            } finally {
                d.disconnect();
            }
            if (!hex(md.digest()).equals(want)) throw new Stop("@checksum_mismatch");

            // 3. Hand it to Android. It asks for confirmation itself; the result ends up at InstallReceiver.
            set("installing", 100, "@installing");
            Intent result = new Intent(ctx, InstallReceiver.class);
            result.setAction("app.whatshit.INSTALL_RESULT");
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE; // Android fills in the result
            PendingIntent pending = PendingIntent.getBroadcast(ctx, id, result, flags);
            s.commit(pending.getIntentSender());
            committed = true;
        } finally {
            if (!committed) s.abandon();
            s.close();
        }
    }

    private static String waitMessage(Context ctx) {
        return "none".equals(NetGuard.kind(ctx))
                ? "@no_network"
                : "@wifi_only";
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(HEX.charAt((x >> 4) & 15)).append(HEX.charAt(x & 15));
        return sb.toString();
    }

}
