// Adds what Petrokima needs to the generated Android project:
// location permission, the version number of this build, and release signing from GitHub secrets.
const fs = require('fs'), path = require('path');
const app = path.join(__dirname, '..', 'android', 'app');
const manifestPath = path.join(app, 'src', 'main', 'AndroidManifest.xml');
let m = fs.readFileSync(manifestPath, 'utf8');
if (!m.includes('ACCESS_FINE_LOCATION')) {
  m = m.replace('<uses-permission android:name="android.permission.INTERNET" />',
`<uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-feature android:name="android.hardware.location.gps" android:required="false" />`);
  if (!m.includes('ACCESS_FINE_LOCATION')) throw new Error('Could not add location permission to AndroidManifest.xml');
}
fs.writeFileSync(manifestPath, m);

const gradlePath = path.join(app, 'build.gradle');
let g = fs.readFileSync(gradlePath, 'utf8');
const build = Number(process.env.BUILD_NUMBER || 1);
const STORE = process.env.STORE_BUILD === '1';      // the Google Play build (24 Nov 2026) — see LeaveWatch and StoreUpdate below
g = g.replace(/versionCode \d+/, `versionCode ${build}`).replace(/versionName "[^"]*"/, `versionName "1.0.${build}"`);
if (!g.includes('signingConfigs')) {
  g = g.replace('    buildTypes {', `    signingConfigs {
        release {
            if (System.getenv("KEYSTORE_PATH")) {
                storeFile file(System.getenv("KEYSTORE_PATH"))
                storePassword System.getenv("KEYSTORE_PASSWORD")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASSWORD")
            }
        }
    }
    buildTypes {`);
  g = g.replace("            minifyEnabled false\n", "            minifyEnabled false\n            signingConfig signingConfigs.release\n");
  if (!g.includes('signingConfig signingConfigs.release')) throw new Error('Could not add release signing to build.gradle');
}
fs.writeFileSync(gradlePath, g);

// ── LocationGuard: tells the app whether the location came from a fake-location ("mock") app ──
const javaDir = path.join(app, 'src', 'main', 'java', 'com', 'petrokima', 'hr');
fs.mkdirSync(javaDir, { recursive: true });
fs.writeFileSync(path.join(javaDir, 'LocationGuardPlugin.java'), `package com.petrokima.hr;

import android.content.Context;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "LocationGuard")
public class LocationGuardPlugin extends Plugin {

    private static boolean isMock(Location l) {
        if (l == null) return false;
        if (Build.VERSION.SDK_INT >= 31) return l.isMock();
        return l.isFromMockProvider();
    }

    // Looks at the most recent location the phone has (the one just used for the check-in) from every provider.
    @PluginMethod
    public void inspect(PluginCall call) {
        JSObject r = new JSObject();
        boolean mock = false; int seen = 0;
        try {
            LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
            long now = SystemClock.elapsedRealtimeNanos();
            for (String p : lm.getProviders(true)) {
                Location l = null;
                try { l = lm.getLastKnownLocation(p); } catch (SecurityException e) { /* no permission */ }
                if (l == null) continue;
                long ageMs = (now - l.getElapsedRealtimeNanos()) / 1000000L;
                if (ageMs > 180000L) continue;          // only fixes from the last 3 minutes
                seen++;
                if (isMock(l)) mock = true;
            }
        } catch (Exception e) {
            r.put("error", String.valueOf(e.getMessage()));
        }
        r.put("mock", mock);
        r.put("checked", seen);
        call.resolve(r);
    }

    // 92: "time since the phone was switched on" (cannot be changed by the user, unlike the clock) and how many times the
    // phone has started. The server uses them to find the real time of a check-in made without internet.
    @PluginMethod
    public void uptime(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ms", SystemClock.elapsedRealtime());
        int boots = -1;
        if (Build.VERSION.SDK_INT >= 24) {
            try { boots = android.provider.Settings.Global.getInt(getContext().getContentResolver(), android.provider.Settings.Global.BOOT_COUNT, -1); }
            catch (Exception e) { boots = -1; }
        }
        r.put("boot", boots);
        call.resolve(r);
    }

    // 161 (5 Dec 2026, Google Play only): a FINGERPRINT of this phone — SHA-256 of "petrokima-hr|" + Android's own id for our app
    // (Settings.Secure.ANDROID_ID). Since Android 8 that id is the same for every app signed with our key on this phone and this user,
    // and it survives uninstalling and reinstalling the app (it changes only after a factory reset). The download APK and the Google
    // Play version are signed with the same key, so both give the same fingerprint. The id itself never leaves the phone.
    // "store" says which version this is (the Google Play one or the download APK).
    @PluginMethod
    public void phoneId(PluginCall call) {
        JSObject r = new JSObject();
        try {
            String id = android.provider.Settings.Secure.getString(getContext().getContentResolver(), android.provider.Settings.Secure.ANDROID_ID);
            if (id != null && id.length() >= 8 && !"9774d56d682e549c".equals(id)) {          // that one value was shared by many old phones
                java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
                byte[] h = md.digest(("petrokima-hr|" + id).getBytes(java.nio.charset.StandardCharsets.UTF_8));
                StringBuilder sb = new StringBuilder();
                for (byte b : h) sb.append(String.format("%02x", b));
                r.put("hw", sb.toString());
            }
        } catch (Exception e) {
            r.put("error", String.valueOf(e.getMessage()));
        }
        r.put("store", ${STORE ? 'true' : 'false'});
        call.resolve(r);
    }
}
`);
const mainJava = path.join(javaDir, 'MainActivity.java');
if (fs.existsSync(mainJava)) {
  let a = fs.readFileSync(mainJava, 'utf8');
  if (!a.includes('LocationGuardPlugin')) {
    a = a.replace(/public class MainActivity extends BridgeActivity\s*\{\s*\}/, `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(LocationGuardPlugin.class);
        registerPlugin(LeaveWatchPlugin.class);
        registerPlugin(StoreUpdatePlugin.class);
        registerPlugin(SecureStorePlugin.class);
        registerPlugin(IntegrityPlugin.class);
        registerPlugin(NetFetchPlugin.class);
        super.onCreate(savedInstanceState);
        // Back button / back gesture: the app goes back one step (closes the open window, previous tab, Home).
        // Only when there is nothing left to go back to does the app move to the background (it is not closed).
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                android.webkit.WebView w = getBridge() != null ? getBridge().getWebView() : null;
                if (w == null) { moveTaskToBack(true); return; }
                w.evaluateJavascript("(function(){try{return !!(window.pkBack && window.pkBack());}catch(e){return false;}})()",
                    v -> { if (!"true".equals(v)) moveTaskToBack(true); });
            }
        });
    }
}`);
    if (!a.includes('LocationGuardPlugin') || !a.includes('LeaveWatchPlugin') || !a.includes('StoreUpdatePlugin') || !a.includes('SecureStorePlugin') || !a.includes('IntegrityPlugin') || !a.includes('NetFetchPlugin')) throw new Error('Could not register LocationGuard / LeaveWatch / StoreUpdate / SecureStore / Integrity / NetFetch in MainActivity.java');
    fs.writeFileSync(mainJava, a);
  }
} else {
  throw new Error('MainActivity.java not found in ' + javaDir);
}

// ── NetFetch (11 Dec 2026, Mohammed: "Faster Android requests"): the app's DATABASE requests sent by the phone itself, not by the browser
//    inside the app — so no CORS "may I?" question (OPTIONS) goes before each one. Unlike Capacitor's own CapacitorHttp it hands the
//    answer back UNCHANGED (status, headers, the body as text — CapacitorHttp re-reads JSON answers and can change or refuse them).
//    Only https://<project>.supabase.co /rest/v1/ and /auth/v1/ (the JavaScript checks the exact address too — native requests are not
//    bound by the page's security policy, so the plugin is its own fence). REFUSED = not sent (the app then uses the normal way);
//    NETWORK = may have reached the server (the app never sends it again by itself); ABORTED = stopped by the app (time limit).
//    Both builds (store + download). react/src/phone/net/nativeFetch.ts is the JavaScript side.
fs.writeFileSync(path.join(javaDir, 'NetFetchPlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "NetFetch")
public class NetFetchPlugin extends Plugin {
    private static final int MAX_BYTES = 20 * 1024 * 1024;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> open = new ConcurrentHashMap<>();
    private final Map<String, Boolean> stopped = new ConcurrentHashMap<>();

    static boolean allowed(URL u) {
        String h = u.getHost() == null ? "" : u.getHost().toLowerCase(java.util.Locale.ROOT);
        String p = u.getPath() == null ? "" : u.getPath();
        return "https".equals(u.getProtocol()) && u.getPort() == -1 && h.matches("^[a-z0-9]{20}\\\\.supabase\\\\.co$")
            && (p.startsWith("/rest/v1/") || p.startsWith("/auth/v1/")) && u.getUserInfo() == null;
    }

    @PluginMethod
    public void fetch(PluginCall call) {
        final String id = call.getString("id", "");
        final String method = call.getString("method", "GET");
        final String body = call.getString("body");
        final int timeout = Math.max(1000, Math.min(call.getInt("timeout", 20000), 60000));
        final JSObject headers = call.getObject("headers", new JSObject());
        final URL url;
        try { url = new URL(call.getString("url", "")); } catch (Exception e) { call.reject("bad address", "REFUSED"); return; }
        if (id == null || !id.matches("^[A-Za-z0-9-]{1,64}$") || !allowed(url)) { call.reject("not allowed", "REFUSED"); return; }
        if (method == null || !method.matches("^(GET|HEAD|POST|PATCH|PUT|DELETE)$")) { call.reject("method", "REFUSED"); return; }
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) url.openConnection();
                c.setInstanceFollowRedirects(false);
                c.setUseCaches(false);
                c.setConnectTimeout(Math.min(timeout, 15000));
                c.setReadTimeout(timeout);
                c.setRequestMethod(method);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next(); String v = headers.getString(k);
                    if (k == null || v == null || !k.matches("^[A-Za-z0-9-]{1,64}$")) continue;
                    String lk = k.toLowerCase(java.util.Locale.ROOT);
                    if (lk.equals("host") || lk.equals("content-length") || lk.equals("connection") || lk.equals("accept-encoding")) continue;
                    c.setRequestProperty(k, v);
                }
                open.put(id, c);
                if (Boolean.TRUE.equals(stopped.remove(id))) throw new java.io.IOException("stopped");
                if (body != null && !method.equals("GET") && !method.equals("HEAD")) {
                    byte[] b = body.getBytes(StandardCharsets.UTF_8);
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(b.length);
                    try (OutputStream os = c.getOutputStream()) { os.write(b); }
                }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : (method.equals("HEAD") ? null : c.getInputStream());
                String text = "";
                if (in != null) {
                    try (InputStream s = in) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        byte[] buf = new byte[16384]; int n, total = 0;
                        while ((n = s.read(buf)) != -1) { total += n; if (total > MAX_BYTES) throw new java.io.IOException("answer too large"); out.write(buf, 0, n); }
                        text = new String(out.toByteArray(), StandardCharsets.UTF_8);
                    }
                }
                JSObject h = new JSObject();
                for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                    if (e.getKey() == null || e.getValue() == null) continue;
                    h.put(e.getKey().toLowerCase(java.util.Locale.ROOT), android.text.TextUtils.join(", ", e.getValue()));
                }
                JSObject r = new JSObject();
                r.put("status", status);
                r.put("statusText", c.getResponseMessage() == null ? "" : c.getResponseMessage());
                r.put("headers", h);
                r.put("body", text);
                call.resolve(r);
            } catch (Exception e) {
                boolean aborted = Boolean.TRUE.equals(stopped.remove(id)) || "stopped".equals(e.getMessage());
                call.reject(aborted ? "aborted" : ("network: " + e.getClass().getSimpleName()), aborted ? "ABORTED" : "NETWORK");
            } finally {
                open.remove(id);
                stopped.remove(id);
                if (c != null) c.disconnect();
            }
        });
    }

    @PluginMethod
    public void abort(PluginCall call) {
        String id = call.getString("id", "");
        if (id != null) {
            stopped.put(id, Boolean.TRUE);
            HttpURLConnection c = open.get(id);
            if (c != null) pool.execute(c::disconnect);
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() { pool.shutdownNow(); super.handleOnDestroy(); }
}
`);

// ── SecureStore (10 Dec 2026, review F2): the sign-in kept in the phone's safe. SecureBox encrypts a value with an AES-256 key that lives
//    only inside the Android Keystore (it cannot be read out, is not backed up and does not move to another phone); the encrypted text sits
//    in the app's private settings. The app's JavaScript gives it to the sign-in library as its storage (react session/secureStore.ts).
//    The leave-watch token (download build) is kept the same way.
fs.writeFileSync(path.join(javaDir, 'SecureBox.java'), `package com.petrokima.hr;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SecureBox {
    static final String PREFS = "petrokima_secure";
    private static final String ALIAS = "petrokima_secure_v1";

    private SecureBox() {}

    private static synchronized SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        KeyStore.Entry e = ks.getEntry(ALIAS, null);
        if (e instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) e).getSecretKey();
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build());
        return g.generateKey();
    }

    // the name is bound to the text (GCM extra data), so an encrypted value cannot be moved under another name
    static String seal(String name, String plain) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[1 + iv.length + ct.length];
        out[0] = (byte) iv.length;
        System.arraycopy(iv, 0, out, 1, iv.length);
        System.arraycopy(ct, 0, out, 1 + iv.length, ct.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    static String open(String name, String sealed) throws Exception {
        byte[] in = Base64.decode(sealed, Base64.NO_WRAP);
        int n = in[0] & 0xff;
        if (n < 12 || in.length < 1 + n + 16) throw new IllegalArgumentException("damaged");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, in, 1, n));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return new String(c.doFinal(in, 1 + n, in.length - 1 - n), StandardCharsets.UTF_8);
    }

    // written to disk before answering (commit), so a value the app was told is saved really is
    static void put(Context ctx, String prefs, String name, String value) throws Exception {
        if (!ctx.getSharedPreferences(prefs, Context.MODE_PRIVATE).edit().putString(name, seal(name, value)).commit()) throw new Exception("not written");
    }

    static String get(Context ctx, String prefs, String name) throws Exception {
        String v = ctx.getSharedPreferences(prefs, Context.MODE_PRIVATE).getString(name, null);
        return v == null ? null : open(name, v);
    }

    static void remove(Context ctx, String prefs, String name) {
        ctx.getSharedPreferences(prefs, Context.MODE_PRIVATE).edit().remove(name).commit();
    }
}
`);
fs.writeFileSync(path.join(javaDir, 'SecureStorePlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// get / set / remove one value in the phone's safe (same names and answers as the iPhone plugin). Only the app's own keys are allowed.
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {
    private static String keyOf(PluginCall call) {
        String k = call.getString("key", "");
        return k != null && k.matches("^[A-Za-z0-9._-]{1,120}$") ? k : null;
    }

    @PluginMethod
    public void get(PluginCall call) {
        String k = keyOf(call);
        if (k == null) { call.reject("bad key"); return; }
        try {
            String v = SecureBox.get(getContext(), SecureBox.PREFS, k);
            JSObject r = new JSObject();
            if (v != null) r.put("value", v);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("safe not readable: " + e.getClass().getSimpleName());
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String k = keyOf(call);
        String v = call.getString("value");
        if (k == null || v == null) { call.reject("bad key or value"); return; }
        try {
            SecureBox.put(getContext(), SecureBox.PREFS, k, v);
            call.resolve();
        } catch (Exception e) {
            call.reject("safe not writable: " + e.getClass().getSimpleName());
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String k = keyOf(call);
        if (k == null) { call.reject("bad key"); return; }
        SecureBox.remove(getContext(), SecureBox.PREFS, k);
        call.resolve();
    }
}
`);

// ── StoreUpdate (24 Nov 2026, best-practice step 9): the update prompt Google allows in a Play app. The store build asks Google
//    Play itself (Play In-App Updates, com.google.android.play:app-update — Google's own library) whether a newer version is
//    in the store and, when the employee taps "Update", shows Google's own full-screen update. Google forbids a Play app to
//    update itself from anywhere else, so the store build has no download-page banner. The download-page APK gets a small
//    stand-in that always says "not from the store" (it keeps its own banner that points to the download page).
const PLAY_UPDATE = 'com.google.android.play:app-update:2.1.0';
if (STORE) {
  let gu = fs.readFileSync(gradlePath, 'utf8');
  if (!gu.includes(PLAY_UPDATE)) {
    gu = gu.replace(/\ndependencies \{/, `\ndependencies {\n    implementation "${PLAY_UPDATE}"`);
    if (!gu.includes(PLAY_UPDATE)) throw new Error('Could not add Play In-App Updates to build.gradle');
    fs.writeFileSync(gradlePath, gu);
  }
  fs.writeFileSync(path.join(javaDir, 'StoreUpdatePlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.appupdate.AppUpdateInfo;
import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.UpdateAvailability;

// STORE VERSION: Google Play's own update check and update screen (Play In-App Updates, "immediate" kind).
@CapacitorPlugin(name = "StoreUpdate")
public class StoreUpdatePlugin extends Plugin {
    private AppUpdateManager manager() { return AppUpdateManagerFactory.create(getContext()); }

    private static boolean waiting(AppUpdateInfo i) {
        int a = i.updateAvailability();
        return (a == UpdateAvailability.UPDATE_AVAILABLE && i.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
            || a == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS;    // an update started earlier and left half-way
    }

    @PluginMethod
    public void info(PluginCall call) {
        manager().getAppUpdateInfo().addOnSuccessListener(i -> {
            JSObject r = new JSObject();
            r.put("store", true);
            r.put("available", waiting(i));
            r.put("versionCode", i.availableVersionCode());
            call.resolve(r);
        }).addOnFailureListener(e -> {                                           // e.g. not installed from Google Play
            JSObject r = new JSObject();
            r.put("store", true);
            r.put("available", false);
            r.put("error", String.valueOf(e.getMessage()));
            call.resolve(r);
        });
    }

    @PluginMethod
    public void start(PluginCall call) {
        AppUpdateManager m = manager();
        m.getAppUpdateInfo().addOnSuccessListener(i -> {
            JSObject r = new JSObject();
            if (!waiting(i) || getActivity() == null) { r.put("started", false); call.resolve(r); return; }
            try {
                boolean s = m.startUpdateFlowForResult(i, getActivity(), AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build(), 7101);
                r.put("started", s);
                call.resolve(r);
            } catch (Exception e) {
                r.put("started", false);
                r.put("error", String.valueOf(e.getMessage()));
                call.resolve(r);
            }
        }).addOnFailureListener(e -> {
            JSObject r = new JSObject();
            r.put("started", false);
            r.put("error", String.valueOf(e.getMessage()));
            call.resolve(r);
        });
    }
}
`);
  console.log('✔ Store version — Google Play update check added (' + PLAY_UPDATE + ')');
} else {
  const gu = fs.readFileSync(gradlePath, 'utf8');
  if (gu.includes('com.google.android.play:app-update')) throw new Error('Download version: the Google Play update library must not be in the project');
  fs.writeFileSync(path.join(javaDir, 'StoreUpdatePlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// DOWNLOAD-PAGE VERSION: not installed from Google Play — the app's own banner points to the download page instead.
@CapacitorPlugin(name = "StoreUpdate")
public class StoreUpdatePlugin extends Plugin {
    private JSObject none() { JSObject r = new JSObject(); r.put("store", false); r.put("available", false); r.put("started", false); return r; }
    @PluginMethod public void info(PluginCall call) { call.resolve(none()); }
    @PluginMethod public void start(PluginCall call) { call.resolve(none()); }
}
`);
}

// ── Integrity (10 Dec 2026, review addendum F1 — FLAG FIRST): Google Play Integrity, "standard request". After a check-in reached the server
//    the app asks Google for a one-time token bound to that tap (the request hash = sha256 of the tap's id) and adds it to
//    integrity_checks; the server (function integrity-check) asks Google what it means. Store build only — the download-page APK is not a
//    Play app (Google would only say so); it gets a stand-in that always refuses, so the app never asks there.
const PLAY_INTEGRITY = 'com.google.android.play:integrity:1.6.0';
if (STORE) {
  let gu = fs.readFileSync(gradlePath, 'utf8');
  if (!gu.includes(PLAY_INTEGRITY)) {
    gu = gu.replace(/\ndependencies \{/, `\ndependencies {\n    implementation "${PLAY_INTEGRITY}"`);
    if (!gu.includes(PLAY_INTEGRITY)) throw new Error('Could not add Play Integrity to build.gradle');
    fs.writeFileSync(gradlePath, gu);
  }
  fs.writeFileSync(path.join(javaDir, 'IntegrityPlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.integrity.IntegrityManagerFactory;
import com.google.android.play.core.integrity.StandardIntegrityException;
import com.google.android.play.core.integrity.StandardIntegrityManager;
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest;
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenProvider;
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest;
import com.google.android.play.core.integrity.model.StandardIntegrityErrorCode;

// STORE VERSION: token({project, hash}) → {token}. The token provider is prepared once and kept; when Google says it ran out it is
// prepared again (once). Only a 64-letter hex hash and a positive Cloud project number are accepted.
@CapacitorPlugin(name = "Integrity")
public class IntegrityPlugin extends Plugin {
    private StandardIntegrityTokenProvider provider;
    private long providerFor = 0;

    private static String code(Exception e) {
        return e instanceof StandardIntegrityException ? String.valueOf(((StandardIntegrityException) e).getErrorCode()) : e.getClass().getSimpleName();
    }

    @PluginMethod
    public void token(PluginCall call) {
        String hash = call.getString("hash", "");
        Long project = call.getLong("project");
        if (hash == null || !hash.matches("^[0-9a-f]{64}$") || project == null || project <= 0) { call.reject("bad request"); return; }
        ask(call, hash, project, true);
    }

    private void ask(PluginCall call, String hash, long project, boolean again) {
        if (provider != null && providerFor == project) { request(call, hash, project, again); return; }
        StandardIntegrityManager m = IntegrityManagerFactory.createStandard(getContext().getApplicationContext());
        m.prepareIntegrityToken(PrepareIntegrityTokenRequest.builder().setCloudProjectNumber(project).build())
            .addOnSuccessListener(p -> { provider = p; providerFor = project; request(call, hash, project, again); })
            .addOnFailureListener(e -> call.reject("prepare " + code(e)));
    }

    private void request(PluginCall call, String hash, long project, boolean again) {
        provider.request(StandardIntegrityTokenRequest.builder().setRequestHash(hash).build())
            .addOnSuccessListener(r -> { JSObject o = new JSObject(); o.put("token", r.token()); call.resolve(o); })
            .addOnFailureListener(e -> {
                if (again && e instanceof StandardIntegrityException
                        && ((StandardIntegrityException) e).getErrorCode() == StandardIntegrityErrorCode.INTEGRITY_TOKEN_PROVIDER_INVALID) {
                    provider = null; ask(call, hash, project, false);      // the provider ran out: prepare a new one, once
                } else call.reject("request " + code(e));
            });
    }
}
`);
  console.log('✔ Store version — Google Play Integrity added (' + PLAY_INTEGRITY + ')');
} else {
  const gu = fs.readFileSync(gradlePath, 'utf8');
  if (gu.includes('com.google.android.play:integrity')) throw new Error('Download version: the Play Integrity library must not be in the project');
  fs.writeFileSync(path.join(javaDir, 'IntegrityPlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// DOWNLOAD-PAGE VERSION: not a Google Play app — no genuine-app check is ever asked here.
@CapacitorPlugin(name = "Integrity")
public class IntegrityPlugin extends Plugin {
    @PluginMethod public void token(PluginCall call) { call.reject("not a Google Play app"); }
}
`);
}

console.log(`✔ Android project patched — location permission, version 1.0.${build}, release signing, fake-GPS check`);

// ── Phone notifications (21 Oct 2026): Android 13+ permission, a white notification icon, default channel and colour ──
{
  let mf = fs.readFileSync(manifestPath, 'utf8');
  if (!mf.includes('POST_NOTIFICATIONS')) {
    mf = mf.replace('<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />');
  }
  if (!mf.includes('default_notification_icon')) {
    mf = mf.replace(/(<application[^>]*>)/, `$1
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_petrokima" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/petrokima_notification" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="petrokima" />`);
  }
  if (!mf.includes('POST_NOTIFICATIONS') || !mf.includes('default_notification_icon')) throw new Error('Could not add notification settings to AndroidManifest.xml');
  fs.writeFileSync(manifestPath, mf);
  const res = path.join(app, 'src', 'main', 'res');
  fs.mkdirSync(path.join(res, 'drawable'), { recursive: true });
  fs.mkdirSync(path.join(res, 'values'), { recursive: true });
  // a simple white bell (Android shows notification icons as white shapes)
  fs.writeFileSync(path.join(res, 'drawable', 'ic_stat_petrokima.xml'), `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M12,22c1.1,0 2,-0.9 2,-2h-4c0,1.1 0.9,2 2,2zM18,16v-5c0,-3.07 -1.63,-5.64 -4.5,-6.32V4c0,-0.83 -0.67,-1.5 -1.5,-1.5s-1.5,0.67 -1.5,1.5v0.68C7.64,5.36 6,7.92 6,11v5l-2,2v1h16v-1l-2,-2z"/>
</vector>
`);
  fs.writeFileSync(path.join(res, 'values', 'petrokima_notification.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="petrokima_notification">#1F4FB5</color>
</resources>
`);
}

// ── LeaveWatch (24 Oct 2026, 80-checkout-requests.sql): while the employee is checked in, from 10 minutes after the check-in,
//    the phone checks every ~15 minutes (WorkManager) whether he is still at his office. Found away twice in a row → it tells
//    the database (report_left_by_token, with a single-purpose token — no sign-in needed) and shows a notification.
//    Needs location "Allow all the time"; without it nothing happens. Stops at check-out, or 16 hours after the check-in.
//    STORE VERSION (24 Nov 2026, Mohammed: "remove for now" — Google Play / App Store review background location strictly): with
//    STORE_BUILD=1 the build has NO background location permission, NO WorkManager and NO worker; LeaveWatch is a small stand-in that
//    does nothing and says "background allowed", so the app never asks for "Allow all the time". The check when the app is OPENED
//    (leftCheck) and the 8-hour reminder stay. The download-page APK (STORE_BUILD empty) keeps the full watch, as before.
{
  let mf = fs.readFileSync(manifestPath, 'utf8');
  if (!STORE && !mf.includes('ACCESS_BACKGROUND_LOCATION')) {
    mf = mf.replace('<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
      '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />\n    <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />');
    if (!mf.includes('ACCESS_BACKGROUND_LOCATION')) throw new Error('Could not add background location permission to AndroidManifest.xml');
    fs.writeFileSync(manifestPath, mf);
  }
  mf = fs.readFileSync(manifestPath, 'utf8');
  if (!/android:allowBackup="false"/.test(mf)) {                 // review fix: no Google backup of the session, phone ID or watch token
    mf = mf.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
    if (!/android:allowBackup="false"/.test(mf)) mf = mf.replace(/<application(\s)/, '<application android:allowBackup="false"$1');
    if (!/android:allowBackup="false"/.test(mf)) throw new Error('Could not turn off Android backup in AndroidManifest.xml');
    fs.writeFileSync(manifestPath, mf);
  }
  // review addendum C8 (10 Dec 2026): Android 12+ ignores allowBackup for the phone-to-phone transfer (a new phone set up from the old one)
  // unless the app lists what may be copied — nothing: the sign-in, the phone id and the saved copy must never move to another phone
  // (there they would sign in as someone else's registered phone).
  const xmlDir = path.join(app, 'src', 'main', 'res', 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  const NONE = ['root', 'file', 'database', 'sharedpref', 'external'].map((d) => `        <exclude domain="${d}" path="." />`).join('\n');
  fs.writeFileSync(path.join(xmlDir, 'data_extraction_rules.xml'), `<?xml version="1.0" encoding="utf-8"?>
<!-- written by scripts/patch-android.js: nothing of the app is backed up to the cloud or copied to a new phone -->
<data-extraction-rules>
    <cloud-backup>
${NONE}
    </cloud-backup>
    <device-transfer>
${NONE}
    </device-transfer>
</data-extraction-rules>
`);
  mf = fs.readFileSync(manifestPath, 'utf8');
  if (!/android:dataExtractionRules=/.test(mf)) mf = mf.replace(/<application(\s)/, '<application android:dataExtractionRules="@xml/data_extraction_rules"$1');
  if (!/android:fullBackupContent=/.test(mf)) mf = mf.replace(/<application(\s)/, '<application android:fullBackupContent="false"$1');
  if (!/android:dataExtractionRules="@xml\/data_extraction_rules"/.test(mf) || !/android:fullBackupContent="false"/.test(mf)) throw new Error('Could not switch off backup / phone-to-phone transfer in AndroidManifest.xml');
  fs.writeFileSync(manifestPath, mf);
  let gr = fs.readFileSync(gradlePath, 'utf8');
  if (!STORE && !gr.includes('androidx.work:work-runtime')) {
    gr = gr.replace(/\ndependencies \{/, '\ndependencies {\n    implementation "androidx.work:work-runtime:2.10.1"');
    if (!gr.includes('androidx.work:work-runtime')) throw new Error('Could not add WorkManager to build.gradle');
    fs.writeFileSync(gradlePath, gr);
  }
  fs.writeFileSync(path.join(javaDir, 'LeaveWatchPlugin.java'), `package com.petrokima.hr;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "LeaveWatch")
public class LeaveWatchPlugin extends Plugin {
    static final String PREFS = "petrokima_leave_watch";
    static final String WORK = "petrokima-leave-watch";

    static boolean hasBackground(Context c) {
        String p = Build.VERSION.SDK_INT >= 29 ? Manifest.permission.ACCESS_BACKGROUND_LOCATION : Manifest.permission.ACCESS_FINE_LOCATION;
        return ContextCompat.checkSelfPermission(c, p) == PackageManager.PERMISSION_GRANTED;
    }

    // the watch token: encrypted (SecureBox); a plain one left by an older version is still read until the next start replaces it
    static String token(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String s = sp.getString("tokenSealed", null);
        if (s != null) { try { return SecureBox.open("token", s); } catch (Exception e) { return ""; } }
        return sp.getString("token", "");
    }

    static void clear(Context c) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        try { WorkManager.getInstance(c).cancelUniqueWork(WORK); } catch (Exception e) { /* nothing to cancel */ }
    }

    @PluginMethod
    public void start(PluginCall call) {
        Context c = getContext();
        String token = call.getString("token", "");
        if (token == null || token.isEmpty()) { call.reject("no token"); return; }
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean samePeriod = token.equals(token(c));
        String sealed;
        try { sealed = SecureBox.seal("token", token); } catch (Exception x) { call.reject("safe not writable"); return; }
        SharedPreferences.Editor e = sp.edit();
        if (!samePeriod) { e.remove("reported"); e.remove("pendingAt"); e.remove("awayCount"); }
        e.remove("token");                      // a token kept in plain text by an older version goes
        e.putString("tokenSealed", sealed);     // review F2 (10 Dec 2026): encrypted with the Keystore key (SecureBox)
        e.putString("url", call.getString("url", ""));
        e.putString("key", call.getString("key", ""));
        e.putString("offices", call.getString("offices", "[]"));
        e.putString("title", call.getString("title", "You left without checking out"));
        e.putString("body", call.getString("body", ""));
        e.putLong("fromMs", call.getLong("fromMs", 0L));
        e.putLong("untilMs", call.getLong("untilMs", 0L));
        e.apply();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(LeaveWatchWorker.class, 15, TimeUnit.MINUTES).build();
        WorkManager.getInstance(c).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, req);
        JSObject r = new JSObject();
        r.put("background", hasBackground(c));
        call.resolve(r);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        clear(getContext());
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        JSObject r = new JSObject();
        r.put("background", hasBackground(c));
        r.put("notifications", Build.VERSION.SDK_INT < 33
            || ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
        r.put("watching", !token(c).isEmpty());
        call.resolve(r);
    }

    // the app's settings page: Permissions → Location → "Allow all the time"
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
`);
  fs.writeFileSync(path.join(javaDir, 'LeaveWatchWorker.java'), `package com.petrokima.hr;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.HandlerThread;
import android.os.SystemClock;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

public class LeaveWatchWorker extends Worker {
    public LeaveWatchWorker(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }

    @NonNull
    @Override
    public Result doWork() {
        Context c = getApplicationContext();
        SharedPreferences sp = c.getSharedPreferences(LeaveWatchPlugin.PREFS, Context.MODE_PRIVATE);
        try {
            String token = LeaveWatchPlugin.token(c);
            long now = System.currentTimeMillis();
            if (token.isEmpty() || now > sp.getLong("untilMs", 0L)) { LeaveWatchPlugin.clear(c); return Result.success(); }
            if (now < sp.getLong("fromMs", 0L) || sp.getBoolean("reported", false)) return Result.success();
            if (!LeaveWatchPlugin.hasBackground(c)) return Result.success();
            Location l = currentLocation(c);
            if (l == null || l.getAccuracy() > 200f || isMock(l)) return Result.success();   // no reliable fix: try next time

            JSONArray offs = new JSONArray(sp.getString("offices", "[]"));
            double best = Double.MAX_VALUE;
            for (int i = 0; i < offs.length(); i++) {
                JSONObject o = offs.getJSONObject(i);
                float[] d = new float[1];
                Location.distanceBetween(l.getLatitude(), l.getLongitude(), o.getDouble("lat"), o.getDouble("lng"), d);
                best = Math.min(best, d[0] - o.optDouble("radius", 100) - Math.min(l.getAccuracy(), 150f));
            }
            if (offs.length() == 0) { LeaveWatchPlugin.clear(c); return Result.success(); }
            if (best <= 0) { sp.edit().remove("pendingAt").remove("awayCount").apply(); return Result.success(); }   // at the office

            // away: report on the 2nd reading in a row (one bad GPS reading never reports him)
            int count = sp.getInt("awayCount", 0) + 1;
            long at = sp.getLong("pendingAt", 0L);
            if (at == 0L) at = now;
            sp.edit().putInt("awayCount", count).putLong("pendingAt", at).apply();
            if (count < 2) return Result.success();

            String res = post(sp, token, l, at);
            if (res == null) return Result.success();                   // no internet / server busy: next time
            res = res.replace("\\"", "").trim();
            if (res.equals("sent") || res.equals("already")) {
                sp.edit().putBoolean("reported", true).apply();
                if (res.equals("sent")) notifyEmployee(c, sp);
            } else if (res.equals("closed")) {
                LeaveWatchPlugin.clear(c);                               // checked out / HR recorded it / period ended
            } else {
                sp.edit().remove("pendingAt").remove("awayCount").apply();   // not_away (e.g. mission day) / too_soon
            }
        } catch (Exception e) {
            /* never crash the phone — try again next time */
        }
        return Result.success();
    }

    private static boolean isMock(Location l) {
        if (Build.VERSION.SDK_INT >= 31) return l.isMock();
        return l.isFromMockProvider();
    }

    private static Location currentLocation(Context c) {
        LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return null;
        String prov = null;
        if (Build.VERSION.SDK_INT >= 31 && lm.hasProvider(LocationManager.FUSED_PROVIDER) && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) prov = LocationManager.FUSED_PROVIDER;
        else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) prov = LocationManager.NETWORK_PROVIDER;
        else if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) prov = LocationManager.GPS_PROVIDER;
        if (prov == null) return null;
        final Location[] out = { null };
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                CancellationSignal cs = new CancellationSignal();
                java.util.concurrent.ExecutorService ex = Executors.newSingleThreadExecutor();
                try {
                    lm.getCurrentLocation(prov, cs, ex, loc -> { out[0] = loc; latch.countDown(); });
                    if (!latch.await(45, TimeUnit.SECONDS)) cs.cancel();
                } finally {
                    ex.shutdown();
                }
            } else {
                HandlerThread ht = new HandlerThread("petrokima-leave-watch");
                ht.start();
                LocationListener ll = new LocationListener() {
                    @Override public void onLocationChanged(Location loc) { out[0] = loc; latch.countDown(); }
                    @Override public void onStatusChanged(String p, int s, Bundle b) {}
                    @Override public void onProviderEnabled(String p) {}
                    @Override public void onProviderDisabled(String p) {}
                };
                lm.requestSingleUpdate(prov, ll, ht.getLooper());
                latch.await(45, TimeUnit.SECONDS);
                lm.removeUpdates(ll);
                ht.quitSafely();
            }
            if (out[0] == null) {                                        // fall back to a fix of the last 5 minutes
                Location last = lm.getLastKnownLocation(prov);
                if (last != null && (SystemClock.elapsedRealtimeNanos() - last.getElapsedRealtimeNanos()) / 1000000L < 300000L) out[0] = last;
            }
        } catch (SecurityException e) {
            return null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return out[0];
    }

    private static String post(SharedPreferences sp, String token, Location l, long at) {
        HttpURLConnection h = null;
        try {
            JSONObject b = new JSONObject();
            b.put("p_token", token);
            b.put("p_lat", l.getLatitude());
            b.put("p_lng", l.getLongitude());
            b.put("p_acc", Math.round(l.getAccuracy()));
            b.put("p_at_ms", at);
            h = (HttpURLConnection) new URL(sp.getString("url", "") + "/rest/v1/rpc/report_left_by_token").openConnection();
            h.setRequestMethod("POST");
            h.setConnectTimeout(20000);
            h.setReadTimeout(20000);
            h.setDoOutput(true);
            h.setRequestProperty("apikey", sp.getString("key", ""));
            h.setRequestProperty("Content-Type", "application/json");
            try (OutputStream os = h.getOutputStream()) { os.write(b.toString().getBytes(StandardCharsets.UTF_8)); }
            int code = h.getResponseCode();
            if (code < 200 || code >= 300) return null;
            try (InputStream is = h.getInputStream(); ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
                byte[] buf = new byte[1024]; int n;
                while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
                return bo.toString("UTF-8");
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (h != null) h.disconnect();
        }
    }

    private static void notifyEmployee(Context c, SharedPreferences sp) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String ch = "petrokima_watch";
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(ch) == null) {
            nm.createNotificationChannel(new NotificationChannel(ch, "Check-out reminders", NotificationManager.IMPORTANCE_HIGH));
        }
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(c, 8001, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder n = new NotificationCompat.Builder(c, ch)
            .setSmallIcon(R.drawable.ic_stat_petrokima)
            .setColor(0xFF1F4FB5)
            .setContentTitle(sp.getString("title", "You left without checking out"))
            .setContentText(sp.getString("body", ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(sp.getString("body", "")))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true);
        if (pi != null) n.setContentIntent(pi);
        nm.notify(8001, n.build());
    }
}
`);
  console.log('✔ LeaveWatch added — background check while checked in (needs "Allow all the time")');
}
if (STORE) {
  fs.rmSync(path.join(javaDir, 'LeaveWatchWorker.java'), { force: true });
  fs.writeFileSync(path.join(javaDir, 'LeaveWatchPlugin.java'), `package com.petrokima.hr;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// STORE VERSION: no background check. Every call answers at once and changes nothing.
@CapacitorPlugin(name = "LeaveWatch")
public class LeaveWatchPlugin extends Plugin {
    private JSObject none() {
        JSObject r = new JSObject();
        r.put("background", true);       // so the app never asks for "Allow all the time"
        r.put("notifications", true);
        r.put("watching", false);
        return r;
    }
    @PluginMethod public void start(PluginCall call) { call.resolve(none()); }
    @PluginMethod public void stop(PluginCall call) { call.resolve(); }
    @PluginMethod public void status(PluginCall call) { call.resolve(none()); }
    @PluginMethod public void openSettings(PluginCall call) { call.resolve(); }
}
`);
  const mfs = fs.readFileSync(manifestPath, 'utf8'), grs = fs.readFileSync(gradlePath, 'utf8');
  if (mfs.includes('ACCESS_BACKGROUND_LOCATION') || grs.includes('androidx.work:work-runtime'))
    throw new Error('Store version: background location / WorkManager must not be in the project');
  console.log('✔ Store version — LeaveWatch replaced by a stand-in: no background location, no background work');
}
