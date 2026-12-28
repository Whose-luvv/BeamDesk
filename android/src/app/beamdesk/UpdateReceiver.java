package app.beamdesk;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Hears how an update installed by MainActivity went, and opens BeamDesk
 *  again once the new version is in place. */
public class UpdateReceiver extends BroadcastReceiver {
  static final String STATUS = "app.beamdesk.UPDATE_STATUS";

  @Override public void onReceive(Context c, Intent i) {
    String action = String.valueOf(i.getAction());
    if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
      // The new version: back to the app, as if nothing happened.
      Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      try { c.startActivity(open); } catch (Exception e) { /* the system did not allow it: the launcher icon opens it */ }
      return;
    }
    if (!STATUS.equals(action)) return;
    int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      // Android wants the user to confirm (the first time, or before Android 12).
      Intent confirm = (Intent) i.getParcelableExtra(Intent.EXTRA_INTENT);
      if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); c.startActivity(confirm); }
      return;
    }
    if (status != PackageInstaller.STATUS_SUCCESS) {
      String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
      MainActivity.updateDone(status == PackageInstaller.STATUS_FAILURE_ABORTED ? "The update was cancelled." : "The update did not install" + (msg != null ? ": " + msg : "."));
    }
  }
}
