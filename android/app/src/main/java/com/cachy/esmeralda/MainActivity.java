package com.cachy.esmeralda;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * Esmeralda Overlay: ventana a pantalla completa con el emulador (HTML/JS) dentro.
 * Los archivos de la app se sirven desde https://appassets.androidplatform.net/
 * para que funcionen fetch, IndexedDB y WebGL igual que en un navegador.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_FILE = 42;
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            w.getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        web = new WebView(this);
        web.setBackgroundColor(0xFF0F1117);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.addJavascriptInterface(new Bridge(), "AndroidApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath();
                if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                try {
                    InputStream in = getAssets().open("web" + path);
                    String ext = MimeTypeMap.getFileExtensionFromUrl(path);
                    String mime = "application/octet-stream";
                    if (path.endsWith(".html")) mime = "text/html";
                    else if (path.endsWith(".js")) mime = "application/javascript";
                    else if (path.endsWith(".css")) mime = "text/css";
                    else if (path.endsWith(".glsl")) mime = "text/plain";
                    else if (ext != null) {
                        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                        if (m != null) mime = m;
                    }
                    WebResourceResponse r = new WebResourceResponse(mime, mime.startsWith("text") || mime.endsWith("javascript") ? "utf-8" : null, in);
                    Map<String, String> h = new HashMap<>();
                    h.put("Cache-Control", "no-cache");
                    h.put("Access-Control-Allow-Origin", "*");
                    r.setResponseHeaders(h);
                    return r;
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !HOST.equals(req.getUrl().getHost());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(i, PICK_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        setContentView(web);
        hideBars();
        web.loadUrl("https://" + HOST + "/index.html");
        web.requestFocus();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == PICK_FILE && fileCallback != null) {
            Uri[] res = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) res = new Uri[]{data.getData()};
            fileCallback.onReceiveValue(res);
            fileCallback = null;
            hideBars();
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void hideBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideBars();
    }

    @Override
    protected void onPause() {
        super.onPause();
        js("window.nativeLifecycle && nativeLifecycle('pause')");
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideBars();
        js("window.nativeLifecycle && nativeLifecycle('resume')");
    }

    private void js(final String code) {
        if (web == null) return;
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) web.evaluateJavascript(code, null);
        else runOnUiThread(() -> web.evaluateJavascript(code, null));
    }

    // ---------- Botones del mando (Odin 2) ----------
    private static boolean isPadKey(int code) {
        return KeyEvent.isGamepadButton(code)
                || code == KeyEvent.KEYCODE_DPAD_UP || code == KeyEvent.KEYCODE_DPAD_DOWN
                || code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT
                || code == KeyEvent.KEYCODE_DPAD_CENTER;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        boolean down = e.getAction() == KeyEvent.ACTION_DOWN;
        if (e.getAction() == KeyEvent.ACTION_MULTIPLE) return super.dispatchKeyEvent(e);
        if (code == KeyEvent.KEYCODE_BACK) {
            if (down && e.getRepeatCount() == 0) js("window.nativeBack && nativeBack()");
            return true;
        }
        if (isPadKey(code)) {
            if (e.getRepeatCount() == 0) js("window.nativePad && nativePad(" + code + "," + down + ")");
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    private float lx, ly, hx, hy, lt, rt;

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent e) {
        int src = e.getSource();
        if ((src & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK && e.getAction() == MotionEvent.ACTION_MOVE) {
            float nx = e.getAxisValue(MotionEvent.AXIS_X), ny = e.getAxisValue(MotionEvent.AXIS_Y);
            float nhx = e.getAxisValue(MotionEvent.AXIS_HAT_X), nhy = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
            float nlt = Math.max(e.getAxisValue(MotionEvent.AXIS_LTRIGGER), e.getAxisValue(MotionEvent.AXIS_BRAKE));
            float nrt = Math.max(e.getAxisValue(MotionEvent.AXIS_RTRIGGER), e.getAxisValue(MotionEvent.AXIS_GAS));
            if (nx != lx || ny != ly || nhx != hx || nhy != hy || nlt != lt || nrt != rt) {
                lx = nx; ly = ny; hx = nhx; hy = nhy; lt = nlt; rt = nrt;
                js("window.nativeAxes && nativeAxes(" + lx + "," + ly + "," + hx + "," + hy + "," + lt + "," + rt + ")");
            }
            return true;
        }
        return super.dispatchGenericMotionEvent(e);
    }

    // ---------- Puente JS <-> Android ----------
    private File savesDir() {
        File d = getExternalFilesDir("partidas");
        if (d == null) d = new File(getFilesDir(), "partidas");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static String safe(String n) {
        return n.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    public class Bridge {
        @JavascriptInterface
        public boolean backupSave(String name, String b64) {
            try {
                File f = new File(savesDir(), safe(name));
                File tmp = new File(savesDir(), safe(name) + ".tmp");
                try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(Base64.decode(b64, Base64.DEFAULT)); }
                if (f.exists()) f.delete();
                return tmp.renameTo(f);
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadBackup(String name) {
            try {
                File f = new File(savesDir(), safe(name));
                if (!f.exists()) return null;
                byte[] b = new byte[(int) f.length()];
                try (FileInputStream in = new FileInputStream(f)) {
                    int off = 0, n;
                    while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n;
                }
                return Base64.encodeToString(b, Base64.NO_WRAP);
            } catch (Exception e) { return null; }
        }

        /** Guarda un archivo en Descargas/EsmeraldaOverlay (visible en el administrador de archivos). */
        @JavascriptInterface
        public String saveDownload(String name, String b64) {
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, safe(name));
                    v.put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream");
                    v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/EsmeraldaOverlay");
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) return null;
                    try (OutputStream o = getContentResolver().openOutputStream(uri)) { o.write(data); }
                    return "Descargas/EsmeraldaOverlay/" + safe(name);
                } else {
                    File f = new File(savesDir(), safe(name));
                    try (FileOutputStream o = new FileOutputStream(f)) { o.write(data); }
                    return f.getAbsolutePath();
                }
            } catch (Exception e) { return null; }
        }

        @JavascriptInterface
        public void toast(final String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::finish);
        }

        @JavascriptInterface
        public boolean isAndroid() { return true; }

        @JavascriptInterface
        public int versionCode() {
            try { return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode(); }
            catch (Exception e) { return 0; }
        }

        /** Descarga el APK nuevo y abre el instalador de Android. */
        @JavascriptInterface
        public void startUpdate(final String url) {
            if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                js("window.nativeUpdate && nativeUpdate('permiso', 0)");
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) { /* nada */ }
                });
                return;
            }
            new Thread(() -> {
                File out = ApkProvider.apkFile(MainActivity.this);
                try {
                    HttpURLConnection c = null;
                    String u = url;
                    for (int hop = 0; hop < 6; hop++) {
                        c = (HttpURLConnection) new URL(u).openConnection();
                        c.setInstanceFollowRedirects(false);
                        c.setConnectTimeout(15000);
                        c.setReadTimeout(30000);
                        c.setRequestProperty("User-Agent", "EsmeraldaOverlay");
                        int code = c.getResponseCode();
                        if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                            u = new URL(new URL(u), c.getHeaderField("Location")).toString();
                            c.disconnect();
                            continue;
                        }
                        if (code != 200) throw new Exception("HTTP " + code);
                        break;
                    }
                    long total = c.getContentLengthLong();
                    try (InputStream in = c.getInputStream(); FileOutputStream o = new FileOutputStream(out)) {
                        byte[] buf = new byte[65536];
                        long done = 0; int n, lastPct = -1;
                        while ((n = in.read(buf)) > 0) {
                            o.write(buf, 0, n); done += n;
                            int pct = total > 0 ? (int) (done * 100 / total) : 0;
                            if (pct != lastPct) { lastPct = pct; js("window.nativeUpdate && nativeUpdate('bajando'," + pct + ")"); }
                        }
                    }
                    js("window.nativeUpdate && nativeUpdate('instalar', 100)");
                    runOnUiThread(() -> {
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(Uri.parse("content://" + ApkProvider.AUTHORITY + "/EsmeraldaOverlay.apk"),
                                "application/vnd.android.package-archive");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        try { startActivity(i); }
                        catch (Exception e) { js("window.nativeUpdate && nativeUpdate('error', 0)"); }
                    });
                } catch (Exception e) {
                    js("window.nativeUpdate && nativeUpdate('error', 0)");
                }
            }).start();
        }
    }
}
