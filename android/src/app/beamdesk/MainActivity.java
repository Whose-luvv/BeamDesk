package app.beamdesk;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;

/** Shows the BeamDesk app (app.html: your computers, settings) and viewer
 *  served by the user's BeamDesk server, and gives them the things a web page
 *  cannot do: save to Downloads, use the clipboard, keep passwords privately. */
public class MainActivity extends Activity {
  private static final int PICK_FILES = 1;
  private WebView web;
  private ValueCallback<Uri[]> picker;
  private String base;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    current = this;
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    web = new WebView(this);
    web.setBackgroundColor(0xff101211);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    web.addJavascriptInterface(new Bridge(), "AndroidApp");
    web.setWebViewClient(new WebViewClient() {
      // Only pages of the chosen server may run here, next to the bridge.
      // No @Override: newer than the API 23 stubs this is compiled against.
      public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        Uri a = r.getUrl(), b = Uri.parse(base);
        return !(String.valueOf(a.getScheme()).equals(b.getScheme()) && String.valueOf(a.getAuthority()).equals(b.getAuthority()));
      }
      @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
        if (full && !url.contains("/viewer.html")) immersive(false);
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (r.isForMainFrame()) { v.loadUrl("about:blank"); askServer("Cannot reach " + base + ". Check the address and your connection."); }
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        if (picker != null) picker.onReceiveValue(null);
        picker = cb;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try { startActivityForResult(i, PICK_FILES); } catch (Exception e) { picker = null; return false; }
        return true;
      }
    });
    setContentView(web, new FrameLayout.LayoutParams(-1, -1));
    base = getPreferences(MODE_PRIVATE).getString("server", "https://beamdesk-7v2r.onrender.com");
    if (base.isEmpty()) askServer(null); else open();
  }

  private void open() { web.loadUrl(base + "/app.html"); }

  // Full screen for the viewer: status and navigation bars hidden; a swipe
  // from the edge shows them for a moment (sticky immersive).
  private boolean full;
  private void immersive(boolean on) {
    full = on;
    int flags = on ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION : 0;
    getWindow().getDecorView().setSystemUiVisibility(flags);
  }
  @Override public void onWindowFocusChanged(boolean focus) {
    super.onWindowFocusChanged(focus);
    if (focus && full) immersive(true); // after a dialog or coming back to the app
  }
  // The page that asked for an update hears how it went.
  private static MainActivity current;
  static void updateDone(String error) {
    final MainActivity a = current;
    if (a == null) return;
    final String js = "window.beamdeskUpdateDone && window.beamdeskUpdateDone(" + org.json.JSONObject.quote(error) + ")";
    a.runOnUiThread(new Runnable() { @Override public void run() { a.web.evaluateJavascript(js, null); } });
  }
  private void goHome() { immersive(false); web.loadUrl(base + "/app.html"); }

  static String normalize(String in) {
    String s = in.trim().replaceAll("/+$", "");
    if (s.isEmpty() || s.startsWith("http://") || s.startsWith("https://")) return s;
    boolean port = s.matches(".*:\\d+$");
    boolean local = s.matches("\\d+(\\.\\d+){3}(:\\d+)?") || !s.contains(".") || s.replaceAll(":\\d+$", "").endsWith(".local");
    if (local) return "http://" + s + (port ? "" : ":8420");
    return (port && !s.endsWith(":443") ? "http://" : "https://") + s;
  }

  private void askServer(String problem) {
    final EditText field = new EditText(this);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    field.setHint("192.168.1.10:8420 or desk.example.com");
    field.setText(base);
    FrameLayout box = new FrameLayout(this);
    int pad = (int) (20 * getResources().getDisplayMetrics().density);
    box.setPadding(pad, 0, pad, 0);
    box.addView(field);
    new AlertDialog.Builder(this).setTitle("Server address").setCancelable(false).setView(box)
      .setMessage(problem != null ? problem : "Enter the address of your BeamDesk server. It is shown on its download page.")
      .setPositiveButton("Continue", new DialogInterface.OnClickListener() {
        @Override public void onClick(DialogInterface d, int w) {
          base = normalize(field.getText().toString());
          if (base.isEmpty()) { askServer(null); return; }
          getPreferences(MODE_PRIVATE).edit().putString("server", base).apply();
          open();
        }
      }).show();
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request != PICK_FILES || picker == null) return;
    Uri[] uris = null;
    if (result == RESULT_OK && data != null) {
      ClipData clip = data.getClipData();
      if (clip != null) { uris = new Uri[clip.getItemCount()]; for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri(); } else if (data.getData() != null) uris = new Uri[] { data.getData() };
    }
    picker.onReceiveValue(uris);
    picker = null;
  }

  // Back: from a connection to the app's home (asks first); from Settings to
  // the list of computers; from there out of the app.
  @Override public void onBackPressed() {
    String url = String.valueOf(web.getUrl());
    if (url.contains("/viewer.html")) {
      new AlertDialog.Builder(this).setMessage("End the connection?")
        .setPositiveButton("End", new DialogInterface.OnClickListener() { @Override public void onClick(DialogInterface d, int w) { goHome(); } })
        .setNegativeButton("Stay", null).show();
      return;
    }
    web.evaluateJavascript("window.beamdeskBack ? window.beamdeskBack() : false", new ValueCallback<String>() {
      @Override public void onReceiveValue(String handled) { if (!"true".equals(handled)) finish(); }
    });
  }
  @Override protected void onDestroy() { if (current == this) current = null; web.destroy(); super.onDestroy(); }

  /** Called from the page; runs on a background thread. */
  private class Bridge {
    private final Map<Integer, Uri> uris = new HashMap<Integer, Uri>();
    private final Map<Integer, OutputStream> streams = new HashMap<Integer, OutputStream>();
    private int next = 1;
    private ClipboardManager clipboard() { return (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE); }
    private android.content.SharedPreferences passwords() { return getSharedPreferences("passwords", MODE_PRIVATE); }

    @JavascriptInterface public String server() { return base; }
    @JavascriptInterface public void changeServer() { runOnUiThread(new Runnable() { @Override public void run() { askServer(null); } }); }
    @JavascriptInterface public void fullscreen(final boolean on) { runOnUiThread(new Runnable() { @Override public void run() { immersive(on); } }); }
    /** "Update now": downloads downloads/<name> from this app's server into
     *  an install session, checks its SHA-256 and installs it over this app.
     *  Android confirms the first time; from then on (Android 12+) it updates
     *  without asking, and UpdateReceiver opens the new version. The page
     *  hears back through window.beamdeskUpdateDone(error or ''). */
    @JavascriptInterface public void installUpdate(final String name, final String sha256) {
      new Thread(new Runnable() { @Override public void run() {
        PackageInstaller.Session session = null;
        try {
          if (!name.matches("beamdesk_[0-9.]+\\.apk")) throw new Exception("Not a BeamDesk update.");
          HttpURLConnection c = (HttpURLConnection) new URL(base + "/downloads/" + name).openConnection();
          c.setConnectTimeout(15000); c.setReadTimeout(30000);
          if (c.getResponseCode() != 200) throw new Exception("The download failed (" + c.getResponseCode() + ").");
          PackageInstaller installer = getPackageManager().getPackageInstaller();
          PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
          params.setAppPackageName(getPackageName());
          // Android 12+: no confirmation when BeamDesk installed the version before (USER_ACTION_NOT_REQUIRED).
          try { params.getClass().getMethod("setRequireUserAction", int.class).invoke(params, 2); } catch (Exception e) { /* older Android */ }
          int id = installer.createSession(params);
          session = installer.openSession(id);
          MessageDigest md = MessageDigest.getInstance("SHA-256");
          InputStream in = c.getInputStream(); OutputStream out = session.openWrite("beamdesk.apk", 0, -1);
          try { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) > 0) { md.update(b, 0, n); out.write(b, 0, n); } session.fsync(out); } finally { in.close(); out.close(); }
          StringBuilder hex = new StringBuilder(); for (byte x : md.digest()) hex.append(String.format("%02x", x));
          if (!hex.toString().equalsIgnoreCase(sha256)) throw new Exception("The download was damaged. Try again.");
          Intent status = new Intent(MainActivity.this, UpdateReceiver.class).setAction(UpdateReceiver.STATUS);
          // FLAG_MUTABLE (Android 12+): the installer adds the result to it.
          PendingIntent p = PendingIntent.getBroadcast(MainActivity.this, id, status, PendingIntent.FLAG_UPDATE_CURRENT | 0x02000000);
          session.commit(p.getIntentSender());
          session.close(); session = null;
          updateDone("");
        } catch (Exception e) {
          if (session != null) session.abandon();
          updateDone(e.getMessage() == null ? "The update failed." : e.getMessage());
        }
      } }).start();
    }
    @JavascriptInterface public String version() {
      try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }
    // Remembered passwords live in this app's private storage, per server.
    private String key(String id) { return base + "|" + id; }
    @JavascriptInterface public void savePassword(String id, String password) { passwords().edit().putString(key(id), password).apply(); }
    @JavascriptInterface public String password(String id) { return passwords().getString(key(id), ""); }
    @JavascriptInterface public boolean hasPassword(String id) { return passwords().contains(key(id)); }
    @JavascriptInterface public void forgetPassword(String id) { passwords().edit().remove(key(id)).apply(); }

    @JavascriptInterface public String readClipboard() {
      ClipData c = clipboard().getPrimaryClip();
      return c == null || c.getItemCount() == 0 ? "" : String.valueOf(c.getItemAt(0).coerceToText(MainActivity.this));
    }
    @JavascriptInterface public void writeClipboard(String text) { clipboard().setPrimaryClip(ClipData.newPlainText("BeamDesk", text)); }

    /** Starts a file in Downloads; 0 when that is not possible. */
    @JavascriptInterface public synchronized int open(String name) {
      try {
        ContentValues v = new ContentValues();
        v.put("_display_name", name.replaceAll("[/\\\\]", "_"));
        v.put("is_pending", 1);
        Uri uri = getContentResolver().insert(Uri.parse("content://media/external/downloads"), v);
        OutputStream out = getContentResolver().openOutputStream(uri);
        uris.put(next, uri); streams.put(next, out);
        return next++;
      } catch (Exception e) { return 0; }
    }
    @JavascriptInterface public boolean write(int id, String base64) {
      try { streams.get(id).write(Base64.decode(base64, Base64.NO_WRAP)); return true; } catch (Exception e) { return false; }
    }
    @JavascriptInterface public synchronized boolean close(int id, boolean keep) {
      Uri uri = uris.remove(id);
      try {
        streams.remove(id).close();
        if (!keep) { getContentResolver().delete(uri, null, null); return true; }
        ContentValues v = new ContentValues();
        v.put("is_pending", 0);
        getContentResolver().update(uri, v, null, null);
        return true;
      } catch (Exception e) { return false; }
    }
  }
}
