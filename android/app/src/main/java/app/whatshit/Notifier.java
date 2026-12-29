package app.whatshit;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;

/**
 * Notifications for lists: a suggestion or an update that waits for your approval.
 *
 * About every 15 minutes (the shortest that Android allows) the app asks your own server what is waiting (/api/inbox), with the login of the
 * WebView. No service of Google or anyone else is involved. The server makes the sentences; here we only remember, per list, the highest
 * number that you have been told about ("mark"), so that every suggestion gives one notification. It is one tiny request, so it does not wait
 * for wifi.
 */
public class Notifier extends JobService {
    static final String KEY_MARKS = "inbox_marks";
    private static final String KEY_ON = "notify";
    private static final String KEY_CHANNEL = "notify_channel";
    private static final String CHANNEL = "lists";
    private static final String EXTRA_LIST = "list_id";
    private static final int JOB = 7;
    private static final long EVERY_MS = 15 * 60 * 1000L;
    private static final int MAX_ANSWER = 64 * 1024;
    private static final Object LOCK = new Object();

    /* Is the app on the screen? Then the website itself shows what is waiting. */
    static volatile boolean visible = false;

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(NetGuard.PREFS, Context.MODE_PRIVATE);
    }

    static boolean allowed(Context ctx) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        return nm != null && nm.areNotificationsEnabled();
    }

    static String state(Context ctx) {
        SharedPreferences p = prefs(ctx);
        if (!p.contains(KEY_ON)) return "ask";
        if (!p.getBoolean(KEY_ON, false)) return "off";
        return allowed(ctx) ? "on" : "blocked";
    }

    static void set(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean(KEY_ON, on).apply();
        if (on) {
            schedule(ctx);
            return;
        }
        JobScheduler js = ctx.getSystemService(JobScheduler.class);
        if (js != null) js.cancel(JOB);
    }

    /* Plans the check, if notifications are on and it was not planned yet. */
    static void schedule(Context ctx) {
        JobScheduler js = ctx.getSystemService(JobScheduler.class);
        if (js == null || !prefs(ctx).getBoolean(KEY_ON, false) || js.getPendingJob(JOB) != null) return;
        js.schedule(new JobInfo.Builder(JOB, new ComponentName(ctx, Notifier.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(EVERY_MS)
                .setPersisted(true) // also after a restart of the phone
                .build());
    }

    /* The part of the address for a tapped notification: "/#lists/12", or "" for an ordinary start. */
    static String page(Intent i) {
        // Opened again from the recent apps: Android then gives the old intent once more, but nobody tapped a notification.
        if (i == null || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return "";
        long id = i.getLongExtra(EXTRA_LIST, 0);
        return id > 0 ? "/#lists/" + id : "";
    }

    private static JSONObject marks(Context ctx) {
        try {
            return new JSONObject(prefs(ctx).getString(KEY_MARKS, "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    /* The website has shown these: remember that, and take away the notifications that are still there. */
    static void seen(Context ctx, String json) {
        try {
            JSONObject o = new JSONObject(json);
            JSONArray items = o.getJSONArray("items");
            synchronized (LOCK) {
                JSONObject marks = marks(ctx);
                for (int n = 0; n < items.length(); n++) {
                    JSONObject it = items.getJSONObject(n);
                    marks.put(it.getString("key"), it.getLong("mark"));
                }
                prefs(ctx).edit().putString(KEY_MARKS, marks.toString()).putString(KEY_CHANNEL, o.optString("channel", "")).apply();
            }
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancelAll();
        } catch (JSONException e) {
            // an answer we do not understand: then a notification may come once too often
        }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        final Context ctx = getApplicationContext();
        final String base = prefs(ctx).getString("server_url", "");
        if (visible || base == null || base.isEmpty() || !"on".equals(state(ctx))) return false;
        final String cookie;
        try {
            cookie = CookieManager.getInstance().getCookie(base + "/");
        } catch (RuntimeException e) {
            return false; // no WebView at this moment (it is being updated, for example)
        }
        if (cookie == null || cookie.isEmpty()) return false; // not logged in
        new Thread(() -> {
            try {
                check(ctx, base, cookie);
            } catch (Exception e) {
                // no connection or an unexpected answer: next time again
            } finally {
                jobFinished(params, false);
            }
        }, "inbox").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false; // it comes round again by itself
    }

    private static void check(Context ctx, String base, String cookie) throws Exception {
        JSONObject answer;
        HttpURLConnection c = (HttpURLConnection) URI.create(base + "/api/inbox").toURL().openConnection();
        try {
            c.setInstanceFollowRedirects(false); // the session cookie only goes to the server itself
            c.setConnectTimeout(15000);
            c.setReadTimeout(15000);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Cookie", cookie);
            if (c.getResponseCode() != 200) return;
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0) {
                    bo.write(buf, 0, n);
                    if (bo.size() > MAX_ANSWER) return;
                }
            }
            answer = new JSONObject(bo.toString("UTF-8"));
        } finally {
            c.disconnect();
        }
        if (visible) return; // opened in the meantime: the website shows it

        JSONArray items = answer.getJSONArray("items");
        synchronized (LOCK) {
            JSONObject marks = marks(ctx);
            for (int n = 0; n < items.length(); n++) {
                JSONObject it = items.getJSONObject(n);
                String key = it.getString("key");
                long mark = it.getLong("mark");
                if (mark <= marks.optLong(key, 0)) continue;
                show(ctx, key, it.getLong("list_id"), it.getString("name"), it.getString("text"), answer.optString("channel", ""));
                marks.put(key, mark);
            }
            prefs(ctx).edit().putString(KEY_MARKS, marks.toString()).apply();
        }
    }

    private static void show(Context ctx, String key, long listId, String title, String text, String channel) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;
        String name = channel.isEmpty() ? prefs(ctx).getString(KEY_CHANNEL, "") : channel;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, name == null || name.isEmpty() ? "Lists" : name, NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(ctx, MainActivity.class)
                .setAction("list." + listId) // makes the intents of different lists different for Android
                .putExtra(EXTRA_LIST, listId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        nm.notify(key.hashCode(), new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notify)
                .setColor(0xFFFF7A66)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build());
    }
}
