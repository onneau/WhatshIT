package app.whatshit;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

/**
 * Knows what kind of connection the phone is on, and whether heavy things (fetching an app update, playing a stream, refreshing data) are
 * allowed now. By default that is only allowed over wifi; under My account you can turn that off.
 */
final class NetGuard {
    static final String PREFS = "whatshit";
    static final String KEY_WIFI_ONLY = "wifi_only";

    private NetGuard() {
    }

    /**
     * "wifi": a connection without a data limit (wifi, a cable on the TV, also through a VPN on top of it). "mobile": mobile internet, or a
     * connection that Android sees as "metered" (for example a hotspot from another phone). "none": no connection.
     */
    static String kind(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return "none";
            Network n = cm.getActiveNetwork();
            if (n == null) return "none";
            NetworkCapabilities caps = cm.getNetworkCapabilities(n);
            if (caps == null || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return "none";
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "mobile";
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) return "mobile";
            return "wifi";
        } catch (RuntimeException e) {
            // no permission or a system error: better careful than using data
            return "mobile";
        }
    }

    static boolean wifiOnly(Context ctx) {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getBoolean(KEY_WIFI_ONLY, true);
    }

    static void setWifiOnly(Context ctx, boolean on) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_WIFI_ONLY, on).apply();
    }

    /* May data be used now for something you can postpone yourself? */
    static boolean allowed(Context ctx) {
        String k = kind(ctx);
        if ("none".equals(k)) return false;
        return !wifiOnly(ctx) || "wifi".equals(k);
    }
}
