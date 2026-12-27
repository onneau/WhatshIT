package app.whatshit;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

/**
 * Receives from Android how installing the new version went. Usually Android first asks for confirmation (STATUS_PENDING_USER_ACTION); we
 * then show that. This component is not reachable for other apps.
 */
public class InstallReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        if (session == -1 || session != Updater.sessionId()) return; // not from our own installation
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        switch (status) {
            case PackageInstaller.STATUS_PENDING_USER_ACTION:
                Intent confirm = extraIntent(intent);
                if (confirm == null) {
                    Updater.fail("@confirm_cant_show");
                    return;
                }
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(confirm);
                    Updater.set("confirm", 100, "@confirm");
                } catch (RuntimeException e) {
                    Updater.fail("@confirm_cant_open");
                }
                return;
            case PackageInstaller.STATUS_SUCCESS:
                Updater.set("done", 100, "@installed");
                return;
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                Updater.fail("@install_cancelled");
                return;
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                Updater.fail("@install_blocked");
                return;
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                Updater.fail("@signature_mismatch");
                return;
            case PackageInstaller.STATUS_FAILURE_INVALID:
                Updater.fail("@invalid_apk");
                return;
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                Updater.fail("@no_storage");
                return;
            default:
                Updater.fail("@install_failed|" + status);
        }
    }

    @SuppressWarnings("deprecation")
    private static Intent extraIntent(Intent intent) {
        try {
            if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
            return intent.getParcelableExtra(Intent.EXTRA_INTENT);
        } catch (RuntimeException e) {
            return null;
        }
    }
}
