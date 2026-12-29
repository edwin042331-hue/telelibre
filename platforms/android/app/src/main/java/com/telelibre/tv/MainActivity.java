package com.telelibre.tv;

import android.app.Activity;
import android.app.PendingIntent;
import android.app.SearchManager;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.media.tv.TvContract;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.util.Log;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/**
 * Contenedor de TeleLibre para Android TV / Google TV: carga la web empaquetada en assets/www
 * y le da lo que el WebView solo no tiene: botones del control (Atrás, canales, multimedia, colores, Menú…),
 * búsqueda por voz, la fila "Seguir viendo" de la pantalla de inicio de Google TV y el control de la pantalla.
 */
public class MainActivity extends Activity {

    private static final String TAG = "TeleLibre";
    private static final int VOICE_REQUEST = 42;
    // Búsqueda por voz de Google TV (la interfaz pensada para el control remoto).
    private static final String GOOGLE_TV_VOICE = "com.google.android.katniss";
    // El instalador de Android avisa el resultado abriendo la app con esta acción.
    private static final String ACTION_INSTALL_STATUS = "com.telelibre.tv.INSTALL_STATUS";
    private static final String SHOWCASE_CHANNEL_PROVIDER_ID = "telelibre-showcase";
    private static final String REPELIS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    private static long lastEngineCrash = 0;

    private WebView web;
    private final Set<String> repelisCdnHosts = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Set<String> repelisGatewayHosts = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private volatile String activeRepelisGatewayReferer = "https://watchhh.top/";
    private final Set<String> earnSharingHosts = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Set<String> vimeosCdnHosts = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Map<String, String> vimeosCodeCreds = new ConcurrentHashMap<>();
    private final Map<String, String> vimeosHostCreds = new ConcurrentHashMap<>();
    private volatile String lastVimeosCred = "";
    private final AtomicBoolean apkUpdating = new AtomicBoolean(false);
    private final Object tvProviderLock = new Object();
    private Runnable pendingPauseTask = null;
    private Runnable pendingVoiceTask = null;
    // Contenido pedido desde "Seguir viendo" de Google TV, esperando a que la app lo recoja.
    private volatile String pendingOpen = null;
    private volatile String pendingVoiceQuery = null;
    private boolean activityResumed = false;
    private volatile boolean pendingVoiceDelivery = false;
    private volatile boolean showcaseLogoWritten = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "10");

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0B0B10"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // La app abre desde file://: con acceso universal las listas y streams no dependen de CORS,
        // y los canales http (contenido mixto) también se reproducen.
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " TeleLibreAndroidTV");

        web.setWebChromeClient(new WebChromeClient() {
            // Sin esto, Android muestra un ícono gris de "play" mientras carga cada video.
            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse custom = interceptRepelisRequest(request);
                return custom != null ? custom : super.shouldInterceptRequest(view, request);
            }

            // Si la TV se queda sin memoria, Android mata el motor web y con él se cerraba la app entera: ahora se vuelve a abrir.
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w(TAG, "Android cerró el motor web; se abre de nuevo");
                if (view != web) return true;
                web = null;
                if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
                view.destroy();
                // Dos veces seguidas en un minuto: algo más grave, mejor cerrar que dar vueltas sin fin.
                long now = System.currentTimeMillis();
                boolean again = now - lastEngineCrash < 60000;
                lastEngineCrash = now;
                if (again) finish(); else recreate();
                return true;
            }
        });
        web.addJavascriptInterface(new NativeBridge(), "TeleLibreNative");
        web.setFocusable(true);
        web.requestFocus();
        setContentView(web);
        if (ACTION_INSTALL_STATUS.equals(getIntent().getAction())) {
            onInstallStatus(getIntent());
        } else {
            takeDeepLink(getIntent());
            takeSearchIntent(getIntent());
        }
        web.loadUrl("file:///android_asset/www/index.html");
    }

    // Google TV abre "telelibre://open?key=…" cuando se elige algo de la fila "Seguir viendo".
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (ACTION_INSTALL_STATUS.equals(intent.getAction())) {
            onInstallStatus(intent);
            return;
        }
        setIntent(intent);
        if (takeSearchIntent(intent)) {
            pendingVoiceDelivery = true;
            js("window.__telelibreCheckOpen && window.__telelibreCheckOpen()");
            return;
        }
        if (takeDeepLink(intent)) js("window.__telelibreCheckOpen && window.__telelibreCheckOpen()");
    }

    // ---------- Actualización desde la propia TV ----------

    private void updateStatus(String state, int percent, String message) {
        js("window.__telelibreUpdate && window.__telelibreUpdate(" + JSONObject.quote(state) + "," + percent + ","
                + JSONObject.quote(message == null ? "" : message) + ")");
    }

    /** Descarga la APK, comprueba que esté firmada con la misma llave y se la pasa al instalador de Android. */
    private void downloadAndInstall(String url) {
        if (url == null || !url.startsWith("https://edwin042331-hue.github.io/telelibre/")) {
            updateStatus("error", 0, "origen de actualización no permitido");
            return;
        }
        if (!apkUpdating.compareAndSet(false, true)) return;
        HttpURLConnection conn = null;
        PackageInstaller installer = null;
        int sessionId = -1;
        File apk = new File(getCacheDir(), "update.apk");
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                // Primera vez: Android pide permitir que TeleLibre instale actualizaciones.
                updateStatus("permission", 0, null);
                runOnUiThread(() -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) {
                        Log.w(TAG, "No se pudo abrir el permiso de instalación: " + e);
                    }
                });
                return;
            }
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                updateStatus("error", 0, "HTTP " + code);
                return;
            }
            long total = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N ? conn.getContentLengthLong() : conn.getContentLength();
            long done = 0;
            int lastPercent = -1;
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    done += n;
                    int percent = total > 0 ? (int) (done * 100 / total) : 0;
                    if (percent / 10 != lastPercent / 10) {
                        lastPercent = percent;
                        updateStatus("download", percent, null);
                    }
                }
            }
            if ((total > 0 && done != total) || done <= 0) {
                apk.delete();
                updateStatus("error", 0, "descarga incompleta");
                return;
            }
            if (!sameSigner(apk)) {
                apk.delete();
                updateStatus("error", 0, "la descarga no está firmada con la llave de TeleLibre");
                return;
            }
            installer = getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(getPackageName());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            }
            sessionId = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                try (InputStream src = new FileInputStream(apk); OutputStream dst = session.openWrite("telelibre.apk", 0, apk.length())) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = src.read(buf)) > 0) dst.write(buf, 0, n);
                    session.fsync(dst);
                }
                // El resultado vuelve como Intent; debe ser mutable para que Android agregue el estado.
                Intent callback = new Intent(this, MainActivity.class).setAction(ACTION_INSTALL_STATUS);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
                PendingIntent pending = PendingIntent.getActivity(this, sessionId, callback, flags);
                updateStatus("installing", 100, null);
                session.commit(pending.getIntentSender());
                sessionId = -1;
            }
        } catch (Exception e) {
            Log.w(TAG, "Actualización fallida: " + e);
            apk.delete();
            if (installer != null && sessionId >= 0) {
                try { installer.abandonSession(sessionId); } catch (Exception ignored) {}
            }
            updateStatus("error", 0, e.getMessage());
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
            apkUpdating.set(false);
        }
    }

    private void onInstallStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Android muestra su pantalla de confirmación ("¿Quieres actualizar esta app?").
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm);
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            updateStatus("error", 0, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    }

    /** Solo se instala una APK firmada con la misma llave que la app actual. */
    private boolean sameSigner(File apk) {
        try {
            PackageManager pm = getPackageManager();
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo update = pm.getPackageArchiveInfo(apk.getPath(), flags);
            PackageInfo current = pm.getPackageInfo(getPackageName(), flags);
            if (update == null || !getPackageName().equals(update.packageName)) return false;
            String[] a = signerHashes(update);
            String[] b = signerHashes(current);
            return a.length > 0 && Arrays.equals(a, b);
        } catch (Exception e) {
            Log.w(TAG, "No se pudo verificar la firma: " + e);
            return false;
        }
    }

    private static String[] signerHashes(PackageInfo info) throws Exception {
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            sigs = info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
        } else {
            sigs = info.signatures;
        }
        if (sigs == null) return new String[0];
        String[] out = new String[sigs.length];
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < sigs.length; i++) {
            byte[] d = sha.digest(sigs[i].toByteArray());
            StringBuilder hex = new StringBuilder();
            for (byte x : d) hex.append(String.format("%02X", x));
            out[i] = hex.toString();
        }
        Arrays.sort(out);
        return out;
    }

    private boolean takeDeepLink(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"telelibre".equals(data.getScheme())) return false;
        pendingOpen = data.getQueryParameter("key");
        return pendingOpen != null;
    }

    private boolean takeSearchIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEARCH.equals(intent.getAction())) return false;
        String q = intent.getStringExtra(SearchManager.QUERY);
        if (q == null || q.trim().isEmpty()) return false;
        pendingVoiceQuery = q.trim();
        return true;
    }

    @Override
    public boolean onSearchRequested() {
        startVoiceListening();
        return true;
    }

    private void startVoiceListening() {
        runOnUiThread(() -> {
            js("window.__telelibreVoiceListening && window.__telelibreVoiceListening(true)");
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-419");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Di una película, serie o canal en TeleLibre");
            // Con varios reconocedores Android pregunta cuál usar: se va directo al de Google TV si está (con respaldo genérico si falla).
            Intent google = new Intent(i).setPackage(GOOGLE_TV_VOICE);
            boolean hasGoogle = !getPackageManager().queryIntentActivities(google, 0).isEmpty();
            try {
                startActivityForResult(hasGoogle ? google : i, VOICE_REQUEST);
            } catch (Exception e) {
                if (hasGoogle) {
                    try {
                        startActivityForResult(i, VOICE_REQUEST);
                        return;
                    } catch (Exception e2) {
                        e = e2;
                    }
                }
                Log.w(TAG, "Sin reconocimiento de voz: " + e);
                js("window.__telelibreVoiceListening && window.__telelibreVoiceListening(false)");
                js("window.__telelibreVoice && window.__telelibreVoice(null)");
            }
        });
    }

    private void js(final String code) {
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(code, null);
        });
    }

    /** Botones que el WebView no convierte en keydown útiles; las flechas, OK y números sí llegan solos. */
    private static String actionFor(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BACK: return "back";
            case KeyEvent.KEYCODE_CHANNEL_UP: return "chup";
            case KeyEvent.KEYCODE_CHANNEL_DOWN: return "chdown";
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return "playpause";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return "ff";
            case KeyEvent.KEYCODE_MEDIA_REWIND: return "rw";
            case KeyEvent.KEYCODE_MEDIA_STOP: return "stop";
            case KeyEvent.KEYCODE_PROG_RED: return "red";
            case KeyEvent.KEYCODE_PROG_GREEN: return "green";
            case KeyEvent.KEYCODE_PROG_YELLOW: return "yellow";
            case KeyEvent.KEYCODE_PROG_BLUE: return "blue";
            case KeyEvent.KEYCODE_MENU: return "menu";
            case KeyEvent.KEYCODE_GUIDE: return "guide";
            case KeyEvent.KEYCODE_INFO: return "info";
            case KeyEvent.KEYCODE_LAST_CHANNEL: return "recall";
            case KeyEvent.KEYCODE_TV: return "chlist";
            case KeyEvent.KEYCODE_SEARCH:
            case KeyEvent.KEYCODE_VOICE_ASSIST:
            case KeyEvent.KEYCODE_ASSIST:
                return "voice";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER: return "enter";
            default: return null;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        String action = actionFor(event.getKeyCode());
        if (action == null) return super.dispatchKeyEvent(event);
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        boolean repeat = event.getRepeatCount() > 0;
        if ("enter".equals(action)) {
            // OK: la web necesita saber cuándo se suelta para distinguir un toque de "mantener OK" (opciones).
            if (down || event.getAction() == KeyEvent.ACTION_UP) {
                js("window.__telelibreOk && window.__telelibreOk(" + down + "," + repeat + ")");
            }
        } else if (down && (!repeat || repeatable(action))) {
            js("window.__telelibreKey && window.__telelibreKey('" + action + "')");
        }
        return true;
    }

    /** Botones que sí se repiten al dejarlos presionados; los demás (Atrás, Pausa, Menú…) cuentan una sola vez. */
    private static boolean repeatable(String action) {
        return "chup".equals(action) || "chdown".equals(action) || "ff".equals(action) || "rw".equals(action);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != VOICE_REQUEST) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        String text = null;
        if (resultCode == RESULT_CANCELED) {
            text = "__cancelled__";
        } else if (resultCode == RESULT_OK && data != null) {
            ArrayList<String> results = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (results != null && !results.isEmpty()) text = results.get(0);
        }
        if (resultCode != RESULT_CANCELED && (text == null || text.trim().isEmpty())) {
            text = "__empty__";
        }
        pendingVoiceQuery = text;
        pendingVoiceDelivery = true;
        if (activityResumed) {
            deliverPendingVoice();
        }
    }

    private void deliverPendingVoice() {
        if (!pendingVoiceDelivery) return;
        js("window.__telelibreVoiceListening && window.__telelibreVoiceListening(false)");
        js("window.__telelibreCheckOpen && window.__telelibreCheckOpen()");
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        // Guardar el punto de la película antes de que Android congele la app (TV apagada o cambio de app).
        if (web != null) {
            final WebView w = web;
            if (pendingPauseTask != null) {
                w.removeCallbacks(pendingPauseTask);
                pendingPauseTask = null;
            }
            final Runnable pauseNow = () -> {
                if (!activityResumed && w == web) {
                    pendingPauseTask = null;
                    w.onPause();
                }
            };
            pendingPauseTask = pauseNow;
            w.evaluateJavascript("window.__telelibreHidden && window.__telelibreHidden()", value -> {
                if (pendingPauseTask == pauseNow) {
                    w.removeCallbacks(pauseNow);
                    pauseNow.run();
                }
            });
            w.postDelayed(pauseNow, 400);
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        if (web == null) return;
        if (pendingPauseTask != null) {
            web.removeCallbacks(pendingPauseTask);
            pendingPauseTask = null;
        }
        if (pendingVoiceTask != null) {
            web.removeCallbacks(pendingVoiceTask);
            pendingVoiceTask = null;
        }
        web.onResume();
        web.requestFocus();
        boolean skipResumeVideo = pendingVoiceDelivery && pendingVoiceQuery != null
                && !"__cancelled__".equals(pendingVoiceQuery) && !"__empty__".equals(pendingVoiceQuery);
        js("window.__telelibreResume && window.__telelibreResume(" + (skipResumeVideo ? "true" : "false") + ")");
        if (pendingVoiceDelivery) {
            pendingVoiceTask = () -> {
                pendingVoiceTask = null;
                if (activityResumed && web != null) deliverPendingVoice();
            };
            web.postDelayed(pendingVoiceTask, 80);
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            final WebView w = web;
            web = null;
            if (pendingPauseTask != null) {
                w.removeCallbacks(pendingPauseTask);
                pendingPauseTask = null;
            }
            if (pendingVoiceTask != null) {
                w.removeCallbacks(pendingVoiceTask);
                pendingVoiceTask = null;
            }
            try { w.removeJavascriptInterface("TeleLibreNative"); } catch (Exception ignored) {}
            if (w.getParent() instanceof ViewGroup) ((ViewGroup) w.getParent()).removeView(w);
            w.destroy();
        }
        super.onDestroy();
    }

    /**
     * Fila "Seguir viendo" de la pantalla de inicio de Google TV (TvProvider · Watch Next).
     * Se reemplaza entera cada vez: Android solo deja borrar las filas de esta app.
     */
    private void writeWatchNext(String json) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        synchronized (tvProviderLock) {
            try {
                ContentResolver cr = getContentResolver();
                cr.delete(TvContract.WatchNextPrograms.CONTENT_URI, null, null);
                JSONArray items = new JSONArray(json);
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.getJSONObject(i);
                    boolean episode = "episode".equals(o.optString("type"));
                    boolean readyNext = o.optBoolean("readyNext", false);
                    ContentValues v = new ContentValues();
                    v.put(TvContract.WatchNextPrograms.COLUMN_TYPE,
                            episode ? TvContract.WatchNextPrograms.TYPE_TV_EPISODE : TvContract.WatchNextPrograms.TYPE_MOVIE);
                    v.put(TvContract.WatchNextPrograms.COLUMN_WATCH_NEXT_TYPE,
                            readyNext ? TvContract.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT : TvContract.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE);
                    v.put(TvContract.WatchNextPrograms.COLUMN_TITLE, o.optString("title"));
                    if (episode) {
                        v.put(TvContract.WatchNextPrograms.COLUMN_EPISODE_TITLE, o.optString("subtitle"));
                        int season = o.optInt("season", 0);
                        int number = o.optInt("number", 0);
                        if (season > 0) v.put(TvContract.WatchNextPrograms.COLUMN_SEASON_DISPLAY_NUMBER, String.valueOf(season));
                        if (number > 0) v.put(TvContract.WatchNextPrograms.COLUMN_EPISODE_DISPLAY_NUMBER, String.valueOf(number));
                    }
                    v.put(TvContract.WatchNextPrograms.COLUMN_POSTER_ART_URI, o.optString("poster"));
                    v.put(TvContract.WatchNextPrograms.COLUMN_POSTER_ART_ASPECT_RATIO, TvContract.WatchNextPrograms.ASPECT_RATIO_2_3);
                    v.put(TvContract.WatchNextPrograms.COLUMN_LAST_PLAYBACK_POSITION_MILLIS, o.optLong("position"));
                    v.put(TvContract.WatchNextPrograms.COLUMN_DURATION_MILLIS, o.optLong("duration"));
                    v.put(TvContract.WatchNextPrograms.COLUMN_LAST_ENGAGEMENT_TIME_UTC_MILLIS, o.optLong("at"));
                    v.put(TvContract.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID, o.optString("key"));
                    v.put(TvContract.WatchNextPrograms.COLUMN_INTENT_URI, "telelibre://open?key=" + Uri.encode(o.optString("key")));
                    cr.insert(TvContract.WatchNextPrograms.CONTENT_URI, v);
                }
            } catch (Exception e) {
                Log.w(TAG, "No se pudo actualizar Seguir viendo: " + e);
            }
        }
    }

    private void writeChannelLogo(long channelId) {
        if (showcaseLogoWritten || channelId < 0) return;
        try {
            Drawable d = getApplicationInfo().loadIcon(getPackageManager());
            if (d == null) return;
            Bitmap bmp = Bitmap.createBitmap(160, 160, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bmp);
            d.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
            d.draw(canvas);
            try (OutputStream out = getContentResolver().openOutputStream(TvContract.buildChannelLogoUri(channelId))) {
                if (out != null) {
                    bmp.compress(Bitmap.CompressFormat.PNG, 95, out);
                    out.flush();
                    showcaseLogoWritten = true;
                }
            }
            bmp.recycle();
        } catch (Exception e) {
            Log.w(TAG, "No se pudo escribir el logo del canal: " + e);
        }
    }

    private long findShowcaseChannelId(ContentResolver cr, boolean[] outBrowsable) {
        String[] proj = new String[] {
                TvContract.Channels._ID,
                TvContract.Channels.COLUMN_INTERNAL_PROVIDER_ID,
                TvContract.Channels.COLUMN_BROWSABLE
        };
        try (Cursor cursor = cr.query(TvContract.Channels.CONTENT_URI, proj, null, null, null)) {
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    if (SHOWCASE_CHANNEL_PROVIDER_ID.equals(cursor.getString(1))) {
                        if (outBrowsable != null && outBrowsable.length > 0) {
                            outBrowsable[0] = cursor.getInt(2) == 1;
                        }
                        return cursor.getLong(0);
                    }
                }
            }
        }
        return -1;
    }

    /**
     * Canal de recomendaciones estilo Prime Video (Top 10, Película nueva, Serie nueva) para la pantalla de inicio de Android TV.
     */
    private void writeShowcaseChannel(String json) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        synchronized (tvProviderLock) {
            try {
                ContentResolver cr = getContentResolver();
                boolean[] browsableOut = new boolean[] { false };
                long channelId = findShowcaseChannelId(cr, browsableOut);
                if (channelId < 0) {
                    ContentValues ch = new ContentValues();
                    ch.put(TvContract.Channels.COLUMN_TYPE, TvContract.Channels.TYPE_PREVIEW);
                    ch.put(TvContract.Channels.COLUMN_DISPLAY_NAME, "TeleLibre · Top 10 y Estrenos");
                    ch.put(TvContract.Channels.COLUMN_APP_LINK_INTENT_URI, "telelibre://open?key=home");
                    ch.put(TvContract.Channels.COLUMN_INTERNAL_PROVIDER_ID, SHOWCASE_CHANNEL_PROVIDER_ID);
                    ch.put(TvContract.Channels.COLUMN_SEARCHABLE, 1);
                    Uri inserted = cr.insert(TvContract.Channels.CONTENT_URI, ch);
                    if (inserted != null) {
                        channelId = ContentUris.parseId(inserted);
                        writeChannelLogo(channelId);
                        TvContract.requestChannelBrowsable(this, channelId);
                    }
                } else {
                    writeChannelLogo(channelId);
                    if (!browsableOut[0]) TvContract.requestChannelBrowsable(this, channelId);
                }
                if (channelId < 0) return;

                cr.delete(
                        TvContract.PreviewPrograms.CONTENT_URI,
                        TvContract.PreviewPrograms.COLUMN_CHANNEL_ID + "=?",
                        new String[] { String.valueOf(channelId) }
                );
                JSONArray items = new JSONArray(json);
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.getJSONObject(i);
                    boolean isSeries = "series".equals(o.optString("type"));
                    ContentValues v = new ContentValues();
                    v.put(TvContract.PreviewPrograms.COLUMN_CHANNEL_ID, channelId);
                    v.put(TvContract.PreviewPrograms.COLUMN_TYPE,
                            isSeries ? TvContract.PreviewPrograms.TYPE_TV_SERIES : TvContract.PreviewPrograms.TYPE_MOVIE);
                    v.put(TvContract.PreviewPrograms.COLUMN_TITLE, o.optString("title"));
                    v.put(TvContract.PreviewPrograms.COLUMN_SHORT_DESCRIPTION, o.optString("subtitle"));
                    v.put(TvContract.PreviewPrograms.COLUMN_POSTER_ART_URI, o.optString("poster"));
                    v.put(TvContract.PreviewPrograms.COLUMN_POSTER_ART_ASPECT_RATIO, TvContract.PreviewPrograms.ASPECT_RATIO_16_9);
                    v.put(TvContract.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID, o.optString("key"));
                    v.put(TvContract.PreviewPrograms.COLUMN_INTENT_URI, "telelibre://open?key=" + Uri.encode(o.optString("key")));
                    v.put(TvContract.PreviewPrograms.COLUMN_WEIGHT, Math.max(1, 100 - i));
                    v.put(TvContract.PreviewPrograms.COLUMN_SEARCHABLE, 1);
                    cr.insert(TvContract.PreviewPrograms.CONTENT_URI, v);
                }
            } catch (Exception e) {
                Log.w(TAG, "No se pudo actualizar Top 10 / Estrenos en Google TV: " + e);
            }
        }
    }

    private class NativeBridge {
        @JavascriptInterface
        public void exit() {
            runOnUiThread(MainActivity.this::finish);
        }

        // Pantalla siempre encendida solo mientras se reproduce: en los menús vuelve el protector de pantalla.
        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public boolean canListen() {
            return !getPackageManager().queryIntentActivities(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH), 0).isEmpty();
        }

        // Abre el reconocedor de voz de Google; el texto vuelve por window.__telelibreVoice.
        @JavascriptInterface
        public void listen() {
            startVoiceListening();
        }

        @JavascriptInterface
        public String takePendingOpen() {
            String key = pendingOpen;
            pendingOpen = null;
            return key == null ? "" : key;
        }

        @JavascriptInterface
        public String takePendingVoice() {
            String q = pendingVoiceQuery;
            pendingVoiceQuery = null;
            pendingVoiceDelivery = false;
            return q == null ? "" : q;
        }

        @JavascriptInterface
        public void installUpdate(final String url) {
            new Thread(() -> downloadAndInstall(url)).start();
        }

        @JavascriptInterface
        public void setWatchNext(final String json) {
            new Thread(() -> writeWatchNext(json)).start();
        }

        @JavascriptInterface
        public void setShowcaseChannel(final String json) {
            new Thread(() -> writeShowcaseChannel(json)).start();
        }

        @JavascriptInterface
        public boolean requestHomeChannel() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
            synchronized (tvProviderLock) {
                try {
                    ContentResolver cr = getContentResolver();
                    long channelId = findShowcaseChannelId(cr, null);
                    if (channelId >= 0) {
                        writeChannelLogo(channelId);
                        TvContract.requestChannelBrowsable(MainActivity.this, channelId);
                        return true;
                    }
                } catch (Exception e) {
                    Log.w(TAG, "No se pudo solicitar visibilidad del carrusel: " + e);
                }
            }
            return false;
        }

        // Muestra el teclado virtual nativo de Android TV (Gboard / Leanback IME)
        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(() -> {
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null && web != null) {
                    web.requestFocus();
                    imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
                }
            });
        }

        // Oculta el teclado virtual nativo de Android TV
        @JavascriptInterface
        public void hideKeyboard() {
            runOnUiThread(() -> {
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null && web != null) {
                    imm.hideSoftInputFromWindow(web.getWindowToken(), 0);
                }
            });
        }

        @JavascriptInterface
        public boolean hasHeaderProxy() {
            return true;
        }

        @JavascriptInterface
        public void registerRepelisHost(final String host) {
            if (host == null) return;
            String clean = host.trim().toLowerCase(Locale.US);
            if (clean.isEmpty() || clean.length() > 128 || !clean.matches("^[a-z0-9.-]+$") || isBlockedPrivateHost(clean)) return;
            repelisCdnHosts.add(clean);
        }

        @JavascriptInterface
        public void registerRepelisGateway(final String host) {
            if (host == null) return;
            String clean = host.trim().toLowerCase(Locale.US);
            if (clean.isEmpty() || clean.length() > 128 || !clean.matches("^[a-z0-9.-]+$") || isBlockedPrivateHost(clean)) return;
            repelisGatewayHosts.add(clean);
            activeRepelisGatewayReferer = "https://" + clean + "/";
        }

        @JavascriptInterface
        public void registerEarnSharingHost(final String host) {
            if (host == null) return;
            String clean = host.trim().toLowerCase(Locale.US);
            if (clean.isEmpty() || clean.length() > 128 || !clean.matches("^[a-z0-9.-]+$") || isBlockedPrivateHost(clean)) return;
            earnSharingHosts.add(clean);
        }

        @JavascriptInterface
        public boolean hasCuevanaProxy() {
            return true;
        }

        @JavascriptInterface
        public void registerVimeosStream(final String fileCode, final String host, final String credential) {
            if (credential == null) return;
            String cleanCred = credential.trim();
            if (!cleanCred.matches("^[0-9a-fA-F]{32,128}$")) return;
            if (vimeosCodeCreds.size() > 64) vimeosCodeCreds.clear();
            if (vimeosHostCreds.size() > 64) vimeosHostCreds.clear();
            if (vimeosCdnHosts.size() > 64) vimeosCdnHosts.clear();
            if (fileCode != null) {
                String cleanCode = fileCode.trim();
                if (cleanCode.matches("^[a-zA-Z0-9_-]{4,64}$")) {
                    vimeosCodeCreds.put(cleanCode, cleanCred);
                }
            }
            if (host != null) {
                String cleanHost = host.trim().toLowerCase(Locale.US);
                if (!cleanHost.isEmpty() && cleanHost.length() <= 128 && cleanHost.matches("^[a-z0-9.-]+$") && !isBlockedPrivateHost(cleanHost)) {
                    vimeosCdnHosts.add(cleanHost);
                    vimeosHostCreds.put(cleanHost, cleanCred);
                }
            }
            lastVimeosCred = cleanCred;
        }

        @JavascriptInterface
        public boolean postVimeosForm(final String reqId, final String embedUrl, final String formBody) {
            if (reqId == null || reqId.isEmpty() || reqId.length() > 64) return false;
            if (formBody == null || formBody.length() > 16384) return false;
            if (embedUrl == null || embedUrl.isEmpty()) return false;
            final Uri parsed = Uri.parse(embedUrl);
            final String scheme = parsed.getScheme();
            final String rawHost = parsed.getHost();
            final String path = parsed.getPath();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || rawHost == null || path == null) return false;
            final String host = rawHost.toLowerCase(Locale.US);
            if ((!"vimeos.net".equals(host) && !host.endsWith(".vimeos.net")) || isBlockedPrivateHost(host)) return false;
            if (!path.startsWith("/embed-")) return false;
            new Thread(() -> {
                HttpURLConnection conn = null;
                int code = 0;
                String respText = "";
                try {
                    byte[] payload = formBody.getBytes(StandardCharsets.UTF_8);
                    conn = (HttpURLConnection) new URL(embedUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(10000);
                    conn.setRequestMethod("POST");
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    conn.setRequestProperty("Origin", "https://" + host);
                    conn.setRequestProperty("Referer", embedUrl);
                    conn.setRequestProperty("User-Agent", REPELIS_UA);
                    conn.setRequestProperty("Accept", "text/html,*/*");
                    conn.setRequestProperty("Accept-Encoding", "gzip, deflate");
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(payload);
                    }
                    code = conn.getResponseCode();
                    InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (in != null) {
                        String ce = conn.getContentEncoding();
                        if (ce != null) {
                            String ceLower = ce.toLowerCase(Locale.US);
                            if (ceLower.contains("gzip")) in = new GZIPInputStream(in);
                            else if (ceLower.contains("deflate")) in = new InflaterInputStream(in);
                        }
                        try (InputStream body = in; ByteArrayOutputStream buf = new ByteArrayOutputStream()) {
                            byte[] chunk = new byte[4096];
                            int total = 0;
                            int maxBytes = 262144;
                            int n;
                            while (total < maxBytes && (n = body.read(chunk, 0, Math.min(chunk.length, maxBytes - total))) > 0) {
                                buf.write(chunk, 0, n);
                                total += n;
                            }
                            respText = new String(buf.toByteArray(), StandardCharsets.UTF_8);
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "postVimeosForm falló: " + e);
                    code = 0;
                    respText = "";
                } finally {
                    if (conn != null) {
                        try { conn.disconnect(); } catch (Exception ignored) {}
                    }
                }
                js("window.__telelibreVimeosPost && window.__telelibreVimeosPost(" + JSONObject.quote(reqId) + "," + code + "," + JSONObject.quote(respText) + ")");
            }).start();
            return true;
        }

        @JavascriptInterface
        public boolean syncBeacon(final String url, final String jsonBody) {
            if (url == null || !url.startsWith("https://telelibre-cuentas.netlify.app/")) return false;
            if (jsonBody == null || jsonBody.isEmpty() || jsonBody.length() > 200000) return false;
            new Thread(() -> {
                try {
                    String respText = postJsonResponse(url, jsonBody);
                    if (respText != null && respText.startsWith("{")) {
                        JSONObject obj = new JSONObject(respText);
                        long newRev = obj.optLong("rev", -1L);
                        if (!obj.optBoolean("stale", false) && newRev >= 0) {
                            js("window.__telelibreBeaconAck && window.__telelibreBeaconAck(" + newRev + ")");
                        } else if (obj.optBoolean("stale", false) && newRev >= 0) {
                            String retryBody = mergeStaleBeacon(new JSONObject(jsonBody), obj.optJSONObject("doc"), newRev);
                            if (retryBody != null) {
                                // Reintenta con la última revisión sin ackBeacon para descargar cambios remotos al volver.
                                postJsonResponse(url, retryBody);
                            }
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "syncBeacon falló: " + e);
                }
            }).start();
            return true;
        }
    }

    private static String postJsonResponse(String url, String jsonBody) throws IOException {
        HttpURLConnection conn = null;
        try {
            byte[] payload = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "text/plain; charset=UTF-8");
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(payload);
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] chunk = new byte[4096];
                int n;
                while (in != null && (n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
            }
            return new String(buf.toByteArray(), StandardCharsets.UTF_8).trim();
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    private static void mergeTasteBucket(JSONObject outT, JSONObject srvT, JSONObject mineT, String kind) throws Exception {
        JSONObject merged = new JSONObject();
        JSONObject srvBucket = srvT != null ? srvT.optJSONObject(kind) : null;
        JSONObject mineBucket = mineT != null ? mineT.optJSONObject(kind) : null;
        if (srvBucket != null) {
            Iterator<String> it = srvBucket.keys();
            while (it.hasNext()) {
                String x = it.next();
                merged.put(x, srvBucket.opt(x));
            }
        }
        if (mineBucket != null) {
            Iterator<String> it = mineBucket.keys();
            while (it.hasNext()) {
                String x = it.next();
                double cur = srvBucket != null ? srvBucket.optDouble(x, 0.0) : 0.0;
                double val = mineBucket.optDouble(x, 0.0);
                double best = Math.max(cur, val);
                if (best == Math.floor(best) && best <= Long.MAX_VALUE && best >= Long.MIN_VALUE) {
                    merged.put(x, (long) best);
                } else {
                    merged.put(x, best);
                }
            }
        }
        outT.put(kind, merged);
    }

    private static String mergeStaleBeacon(JSONObject origReq, JSONObject serverDoc, long serverRev) {
        try {
            JSONObject mergedSet = new JSONObject();
            JSONArray mergedDel = new JSONArray();
            Map<String, Long> newSeriesAt = new HashMap<>();
            Map<String, Set<String>> mergedWatched = new HashMap<>();

            JSONObject origSet = origReq.optJSONObject("set");
            if (origSet != null) {
                Iterator<String> keys = origSet.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    int a = k.indexOf('|');
                    if (a < 0) continue;
                    String prof = k.substring(0, a);
                    int b = k.indexOf('|', a + 1);
                    String kind = b < 0 ? k.substring(a + 1) : k.substring(a + 1, b);
                    boolean isUserKey = !"P".equals(prof) && !"K".equals(prof);

                    if (isUserKey && "p".equals(kind)) {
                        JSONObject mine = origSet.optJSONObject(k);
                        if (mine == null) continue;
                        JSONObject srv = serverDoc != null ? serverDoc.optJSONObject(k) : null;
                        if (srv == null || mine.optLong("at", 0L) >= srv.optLong("at", -1L)) {
                            mergedSet.put(k, mine);
                            JSONObject info = mine.optJSONObject("i");
                            if (info != null && "episode".equals(info.optString("type"))) {
                                String sk = info.optString("seriesKey", "");
                                if (!sk.isEmpty()) {
                                    String mapKey = prof + "|" + sk;
                                    Long prev = newSeriesAt.get(mapKey);
                                    long curAt = mine.optLong("at", 0L);
                                    if (prev == null || curAt > prev) newSeriesAt.put(mapKey, curAt);
                                }
                            }
                        }
                    } else if (isUserKey && "w".equals(kind)) {
                        JSONObject mineW = origSet.optJSONObject(k);
                        JSONObject srvW = serverDoc != null ? serverDoc.optJSONObject(k) : null;
                        JSONObject outW = new JSONObject();
                        if (srvW != null) {
                            Iterator<String> it = srvW.keys();
                            while (it.hasNext()) {
                                String wk = it.next();
                                outW.put(wk, srvW.optLong(wk, 0L));
                            }
                        }
                        if (mineW != null) {
                            Iterator<String> it = mineW.keys();
                            while (it.hasNext()) {
                                String wk = it.next();
                                long bestAt = Math.max(outW.optLong(wk, 0L), mineW.optLong(wk, 0L));
                                outW.put(wk, bestAt);
                            }
                        }
                        mergedSet.put(k, outW);
                        Set<String> wSet = new HashSet<>();
                        Iterator<String> wIt = outW.keys();
                        while (wIt.hasNext()) wSet.add(wIt.next());
                        mergedWatched.put(prof, wSet);
                    } else if (isUserKey && "r".equals(kind)) {
                        JSONArray mineR = origSet.optJSONArray(k);
                        JSONArray srvR = serverDoc != null ? serverDoc.optJSONArray(k) : null;
                        JSONArray outR = new JSONArray();
                        Set<String> seenKeys = new HashSet<>();
                        if (mineR != null) {
                            for (int i = 0; i < mineR.length() && outR.length() < 20; i++) {
                                JSONObject item = mineR.optJSONObject(i);
                                if (item == null) continue;
                                String rk = item.optString("key", "");
                                if (!rk.isEmpty()) seenKeys.add(rk);
                                outR.put(item);
                            }
                        }
                        if (srvR != null) {
                            for (int i = 0; i < srvR.length() && outR.length() < 20; i++) {
                                JSONObject item = srvR.optJSONObject(i);
                                if (item == null) continue;
                                String rk = item.optString("key", "");
                                if (rk.isEmpty() || !seenKeys.contains(rk)) {
                                    if (!rk.isEmpty()) seenKeys.add(rk);
                                    outR.put(item);
                                }
                            }
                        }
                        mergedSet.put(k, outR);
                    } else if (isUserKey && "t".equals(kind)) {
                        JSONObject mineT = origSet.optJSONObject(k);
                        JSONObject srvT = serverDoc != null ? serverDoc.optJSONObject(k) : null;
                        JSONObject outT = new JSONObject();
                        mergeTasteBucket(outT, srvT, mineT, "cats");
                        mergeTasteBucket(outT, srvT, mineT, "genres");
                        long mTime = mineT != null ? mineT.optLong("t", 0L) : 0L;
                        long sTime = srvT != null ? srvT.optLong("t", 0L) : 0L;
                        outT.put("t", Math.max(mTime, sTime));
                        mergedSet.put(k, outT);
                    } else {
                        mergedSet.put(k, origSet.get(k));
                    }
                }
            }

            JSONArray origDel = origReq.optJSONArray("del");
            if (origDel != null && serverDoc != null) {
                for (int i = 0; i < origDel.length(); i++) {
                    String dk = origDel.optString(i, "");
                    if (dk.isEmpty() || !serverDoc.has(dk)) continue;
                    int a = dk.indexOf('|');
                    int b = a >= 0 ? dk.indexOf('|', a + 1) : -1;
                    if (a <= 0 || b <= a + 1) continue;
                    String prof = dk.substring(0, a);
                    if ("P".equals(prof) || "K".equals(prof)) continue;
                    String kind = dk.substring(a + 1, b);
                    if (!"p".equals(kind)) continue;
                    String itemKey = dk.substring(b + 1);

                    Set<String> wSet = mergedWatched.get(prof);
                    if (wSet != null && wSet.contains(itemKey)) {
                        mergedDel.put(dk);
                        continue;
                    }
                    JSONObject srvEntry = serverDoc.optJSONObject(dk);
                    JSONObject srvInfo = srvEntry != null ? srvEntry.optJSONObject("i") : null;
                    if (srvInfo != null && "episode".equals(srvInfo.optString("type"))) {
                        String sk = srvInfo.optString("seriesKey", "");
                        if (!sk.isEmpty()) {
                            Long repAt = newSeriesAt.get(prof + "|" + sk);
                            if (repAt != null && repAt >= srvEntry.optLong("at", 0L)) {
                                mergedDel.put(dk);
                            }
                        }
                    }
                }
            }

            if (mergedSet.length() == 0 && mergedDel.length() == 0) return null;
            JSONObject retry = new JSONObject();
            retry.put("op", "sync");
            retry.put("user", origReq.optString("user", ""));
            retry.put("token", origReq.optString("token", ""));
            retry.put("rev", serverRev);
            retry.put("set", mergedSet);
            retry.put("del", mergedDel);
            return retry.toString();
        } catch (Exception e) {
            Log.w(TAG, "mergeStaleBeacon falló: " + e);
            return null;
        }
    }

    private static boolean isBlockedPrivateHost(String host) {
        if (host == null || host.isEmpty()) return true;
        String clean = host.trim().toLowerCase(Locale.US);
        if ("localhost".equals(clean) || "::1".equals(clean) || "[::1]".equals(clean)
                || clean.endsWith(".local") || clean.endsWith(".internal")
                || clean.startsWith("127.") || clean.startsWith("10.")
                || clean.startsWith("192.168.") || clean.startsWith("169.254.") || clean.equals("0.0.0.0")) {
            return true;
        }
        return clean.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*");
    }

    private boolean isRepelisGatewayHost(String host) {
        return "watchhh.top".equals(host) || host.endsWith(".watchhh.top")
                || "watchfun.top".equals(host) || host.endsWith(".watchfun.top")
                || repelisGatewayHosts.contains(host);
    }

    private boolean isEarnSharingHost(String host) {
        return "earnsharing-embed.com".equals(host) || host.endsWith(".earnsharing-embed.com")
                || "todayfiles-play.com".equals(host) || host.endsWith(".todayfiles-play.com")
                || earnSharingHosts.contains(host);
    }

    private boolean isVimeosStreamUrl(String host, Uri uri) {
        if ("vimeos.zip".equals(host) || host.endsWith(".vimeos.zip") || vimeosCdnHosts.contains(host)) {
            return true;
        }
        if (("vimeos.net".equals(host) || host.endsWith(".vimeos.net")) && uri != null) {
            String path = uri.getPath() != null ? uri.getPath().toLowerCase(Locale.US) : "";
            String query = uri.getQuery() != null ? uri.getQuery().toLowerCase(Locale.US) : "";
            return path.contains("/hls") || query.contains("pg=");
        }
        return false;
    }

    private String lookupVimeosCred(String host, Uri uri) {
        if (uri != null) {
            String fr = uri.getQueryParameter("fr");
            if (fr != null && !fr.isEmpty()) {
                String c = vimeosCodeCreds.get(fr);
                if (c != null && !c.isEmpty()) return c;
            }
            String path = uri.getPath();
            if (path != null && !path.isEmpty()) {
                for (Map.Entry<String, String> entry : vimeosCodeCreds.entrySet()) {
                    if (path.contains("/" + entry.getKey() + "_") || path.contains("/" + entry.getKey() + "/")) {
                        return entry.getValue();
                    }
                }
            }
        }
        String hc = vimeosHostCreds.get(host);
        if (hc != null && !hc.isEmpty()) return hc;
        return lastVimeosCred;
    }

    private WebResourceResponse interceptRepelisRequest(WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        Uri uri = request.getUrl();
        String scheme = uri.getScheme();
        if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) return null;
        String rawHost = uri.getHost();
        if (rawHost == null) return null;
        String host = rawHost.toLowerCase(Locale.US);

        String referer = null;
        String origin = null;
        String xvsPlayback = null;
        if ("repelisplus.my".equals(host) || host.endsWith(".repelisplus.my")) {
            referer = "https://repelisplus.my/";
        } else if (isRepelisGatewayHost(host)) {
            referer = "https://repelisplus.my/";
        } else if ("nupload.my".equals(host) || host.endsWith(".nupload.my")) {
            referer = activeRepelisGatewayReferer;
        } else if (isEarnSharingHost(host)) {
            referer = "https://" + host + "/";
        } else if ("ibra.lat".equals(host) || host.endsWith(".ibra.lat") || repelisCdnHosts.contains(host)) {
            referer = "https://nupload.my/";
            origin = "https://nupload.my";
        } else if ("cuevanas3.pro".equals(host) || host.endsWith(".cuevanas3.pro")) {
            referer = "https://cuevanas3.pro/";
        } else if (isVimeosStreamUrl(host, uri)) {
            referer = "https://vimeos.net/";
            xvsPlayback = lookupVimeosCred(host, uri);
        } else if ("vimeos.net".equals(host) || host.endsWith(".vimeos.net")) {
            referer = "https://cuevanas3.pro/";
        } else {
            return null;
        }

        String method = request.getMethod();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            Map<String, String> optHeaders = new HashMap<>();
            optHeaders.put("Access-Control-Allow-Origin", "*");
            optHeaders.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            optHeaders.put("Access-Control-Allow-Headers", "Range, X-XVS-Playback, *");
            return new WebResourceResponse("text/plain", "UTF-8", 204, "No Content", optHeaders, new ByteArrayInputStream(new byte[0]));
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) return null;

        String rangeHeader = null;
        Map<String, String> reqHeaders = request.getRequestHeaders();
        if (reqHeaders != null) {
            for (Map.Entry<String, String> entry : reqHeaders.entrySet()) {
                if ("range".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                    rangeHeader = entry.getValue();
                    break;
                }
            }
        }

        HttpURLConnection conn = null;
        try {
            String currentUrl = uri.toString();
            String hopReferer = referer;
            String hopOrigin = origin;
            String hopXvsPlayback = xvsPlayback;
            int code = 0;
            for (int hop = 0; hop < 5; hop++) {
                URL targetUrl = new URL(currentUrl);
                Uri hopUri = Uri.parse(currentUrl);
                String hopHost = targetUrl.getHost() != null ? targetUrl.getHost().toLowerCase(Locale.US) : "";
                if (isBlockedPrivateHost(hopHost)) {
                    throw new IOException("Host bloqueado en redirección: " + hopHost);
                }
                if ("repelisplus.my".equals(hopHost) || hopHost.endsWith(".repelisplus.my")) {
                    hopReferer = "https://repelisplus.my/";
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else if (isRepelisGatewayHost(hopHost)) {
                    hopReferer = "https://repelisplus.my/";
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else if ("nupload.my".equals(hopHost) || hopHost.endsWith(".nupload.my")) {
                    hopReferer = activeRepelisGatewayReferer;
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else if (isEarnSharingHost(hopHost)) {
                    hopReferer = "https://" + hopHost + "/";
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else if ("ibra.lat".equals(hopHost) || hopHost.endsWith(".ibra.lat") || repelisCdnHosts.contains(hopHost)) {
                    hopReferer = "https://nupload.my/";
                    hopOrigin = "https://nupload.my";
                    hopXvsPlayback = null;
                } else if ("cuevanas3.pro".equals(hopHost) || hopHost.endsWith(".cuevanas3.pro")) {
                    hopReferer = "https://cuevanas3.pro/";
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else if (isVimeosStreamUrl(hopHost, hopUri)) {
                    hopReferer = "https://vimeos.net/";
                    hopOrigin = null;
                    hopXvsPlayback = lookupVimeosCred(hopHost, hopUri);
                } else if ("vimeos.net".equals(hopHost) || hopHost.endsWith(".vimeos.net")) {
                    hopReferer = "https://cuevanas3.pro/";
                    hopOrigin = null;
                    hopXvsPlayback = null;
                } else {
                    hopReferer = null;
                    hopOrigin = null;
                    hopXvsPlayback = null;
                }

                conn = (HttpURLConnection) targetUrl.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(35000);
                conn.setRequestMethod(method.toUpperCase(Locale.US));
                conn.setRequestProperty("User-Agent", REPELIS_UA);
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Accept-Language", "es-419,es;q=0.9,en;q=0.8");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Connection", "keep-alive");
                if (hopReferer != null) conn.setRequestProperty("Referer", hopReferer);
                if (hopOrigin != null) conn.setRequestProperty("Origin", hopOrigin);
                if (hopXvsPlayback != null && !hopXvsPlayback.isEmpty()) {
                    conn.setRequestProperty("X-XVS-Playback", hopXvsPlayback);
                }
                if (rangeHeader != null) conn.setRequestProperty("Range", rangeHeader);

                code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String location = conn.getHeaderField("Location");
                    if (location == null || location.trim().isEmpty()) {
                        break;
                    }
                    URL resolvedUrl = new URL(targetUrl, location.trim());
                    String resolvedScheme = resolvedUrl.getProtocol();
                    if ((!"http".equalsIgnoreCase(resolvedScheme) && !"https".equalsIgnoreCase(resolvedScheme))
                            || isBlockedPrivateHost(resolvedUrl.getHost())) {
                        break;
                    }
                    conn.disconnect();
                    conn = null;
                    currentUrl = resolvedUrl.toString();
                    continue;
                }
                break;
            }

            if (conn == null || (code >= 300 && code < 400) || code < 100 || code >= 600) {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
                Map<String, String> redirErrHeaders = new HashMap<>();
                redirErrHeaders.put("Access-Control-Allow-Origin", "*");
                return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", redirErrHeaders, new ByteArrayInputStream(new byte[0]));
            }
            if (code >= 400) {
                Log.w(TAG, "Proxy RepelisPlus HTTP " + code + " en " + currentUrl);
            }
            String reason = conn.getResponseMessage();
            if (reason != null) reason = reason.replaceAll("[^\\x20-\\x7E]", "").trim();
            if (reason == null || reason.isEmpty()) {
                reason = (code >= 200 && code < 400) ? "OK" : "Error";
            }

            String ct = conn.getContentType();
            String mime = ct != null ? ct.split(";")[0].trim().toLowerCase(Locale.US) : "";
            if (mime.isEmpty()) {
                Uri finalUri = Uri.parse(currentUrl);
                String path = finalUri.getPath() != null ? finalUri.getPath().toLowerCase(Locale.US) : "";
                String query = finalUri.getQuery() != null ? finalUri.getQuery().toLowerCase(Locale.US) : "";
                if (path.endsWith(".ts")) mime = "video/mp2t";
                else if (path.endsWith(".m3u8") || query.contains("s=")) mime = "application/vnd.apple.mpegurl";
                else mime = "text/html";
            }
            boolean isTextMime = mime.startsWith("text/") || mime.contains("json") || mime.contains("xml")
                    || mime.contains("javascript") || mime.contains("mpegurl");
            String encoding = isTextMime ? "UTF-8" : null;

            Map<String, String> respHeaders = new HashMap<>();
            String ce = conn.getContentEncoding();
            boolean hasContentEncoding = ce != null && !ce.trim().isEmpty();
            String[] copyHeaders = new String[] { "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control", "x-tracking" };
            for (String hName : copyHeaders) {
                if (hasContentEncoding && "Content-Length".equals(hName)) continue;
                String hVal = conn.getHeaderField(hName);
                if (hVal != null && !hVal.trim().isEmpty()) {
                    respHeaders.put(hName, hVal);
                }
            }
            respHeaders.put("Access-Control-Allow-Origin", "*");
            respHeaders.put("Access-Control-Expose-Headers", "Content-Length, Content-Range, x-tracking");

            InputStream body = ("HEAD".equalsIgnoreCase(method) || code == 204 || code == 304)
                    ? null
                    : ((code >= 400) ? conn.getErrorStream() : conn.getInputStream());
            if (body == null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
                conn = null;
                return new WebResourceResponse(mime, encoding, code, reason, respHeaders, new ByteArrayInputStream(new byte[0]));
            }
            if (hasContentEncoding) {
                String ceLower = ce.toLowerCase(Locale.US);
                if (ceLower.contains("gzip")) body = new GZIPInputStream(body);
                else if (ceLower.contains("deflate")) body = new InflaterInputStream(body);
            }
            body = new BufferedInputStream(body, 65536);
            final HttpURLConnection finalConn = conn;
            conn = null;
            InputStream guardedBody = new FilterInputStream(body) {
                private boolean eof = false;

                @Override
                public int read() throws IOException {
                    int r = super.read();
                    if (r == -1) eof = true;
                    return r;
                }

                @Override
                public int read(byte[] b, int off, int len) throws IOException {
                    int r = super.read(b, off, len);
                    if (r == -1) eof = true;
                    return r;
                }

                @Override
                public void close() throws IOException {
                    try {
                        super.close();
                    } finally {
                        if (!eof) {
                            try { finalConn.disconnect(); } catch (Exception ignored) {}
                        }
                    }
                }
            };
            return new WebResourceResponse(mime, encoding, code, reason, respHeaders, guardedBody);
        } catch (Exception e) {
            Log.w(TAG, "Error en proxy RepelisPlus: " + e);
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
            Map<String, String> errHeaders = new HashMap<>();
            errHeaders.put("Access-Control-Allow-Origin", "*");
            return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", errHeaders, new ByteArrayInputStream(new byte[0]));
        }
    }
}
