package app.beamdesk;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.FileNotFoundException;

/** Lends the downloaded update to Android's package installer, and nothing
 *  else: one file, read only, to apps given the permission for this one uri. */
public class UpdateProvider extends ContentProvider {
  static final String AUTHORITY = "app.beamdesk.update";
  static final String NAME = "beamdesk-update.apk";
  static File file(android.content.Context c) { return new File(c.getCacheDir(), NAME); }

  @Override public boolean onCreate() { return true; }
  @Override public String getType(Uri uri) { return "application/vnd.android.package-archive"; }
  @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    if (!NAME.equals(uri.getLastPathSegment()) || !"r".equals(mode)) throw new FileNotFoundException();
    return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
  }
  @Override public Cursor query(Uri uri, String[] projection, String sel, String[] args, String order) {
    File f = file(getContext());
    MatrixCursor c = new MatrixCursor(new String[] { "_display_name", "_size" });
    c.addRow(new Object[] { NAME, f.length() });
    return c;
  }
  @Override public Uri insert(Uri uri, ContentValues v) { return null; }
  @Override public int delete(Uri uri, String sel, String[] args) { return 0; }
  @Override public int update(Uri uri, ContentValues v, String sel, String[] args) { return 0; }
}
