package com.chengyu.dajiangshan;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private static final String PREFS_NAME = "chengyu_prefs";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_CACHED_VER = "cached_version";
    private static final String DEFAULT_SERVER_URL = "";
    private static final String VIRTUAL_HOST = "chengyu.app";
    private static final String VIRTUAL_INDEX = "http://" + VIRTUAL_HOST + "/index.html";
    private static final String NATIVE_VERSION = "APK 1.1.0";

    private WebView webView;
    private SharedPreferences prefs;
    private File cacheDir;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private long lastBackPressMs = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        cacheDir = new File(getFilesDir(), "web_cache");
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }

        // 状态栏与导航栏跟随系统昼夜自动切换配色
        int nightFlags = getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
        boolean isNight = (nightFlags == android.content.res.Configuration.UI_MODE_NIGHT_YES);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(Color.parseColor(isNight ? "#151C22" : "#EEF4F9"));
        window.setNavigationBarColor(Color.parseColor(isNight ? "#0F151A" : "#E4EDF5"));
        if (!isNight && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            decor.setSystemUiVisibility(flags);
        }

        webView = new WebView(this);
        setContentView(webView);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setTextZoom(100);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) {
                        path = "/index.html";
                    }
                    String rel = path.startsWith("/") ? path.substring(1) : path;
                    return serveLocalAssetOrCache(rel);
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        // 优先加载本地热更缓存/内置资源（秒开且同一 localStorage 源），同时立刻后台检测后端更新
        webView.loadUrl(VIRTUAL_INDEX);
        checkHotUpdateAsync(false);
    }

    private WebResourceResponse serveLocalAssetOrCache(String relPath) {
        String mime = guessMime(relPath);
        try {
            // 1. 优先读取从后端拉取的热更新文件
            File cachedFile = new File(cacheDir, relPath);
            if (cachedFile.exists() && cachedFile.isFile() && cachedFile.length() > 0) {
                return new WebResourceResponse(mime, "UTF-8", new FileInputStream(cachedFile));
            }
            // 2. 回退到 APK 内置离线资源
            InputStream assetStream = getAssets().open("web/" + relPath);
            return new WebResourceResponse(mime, "UTF-8", assetStream);
        } catch (Exception e) {
            return null;
        }
    }

    private String guessMime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js")) return "application/javascript";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private String getBundledDefaultServerUrl() {
        try (InputStream is = getAssets().open("server_url.txt");
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[256];
            int n;
            while ((n = is.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString("UTF-8").trim().replaceAll("/+$", "");
        } catch (Exception e) {
            return DEFAULT_SERVER_URL;
        }
    }

    private String getSavedServerUrl() {
        String fallback = getBundledDefaultServerUrl();
        String url = prefs.getString(KEY_SERVER_URL, fallback);
        if (url == null || url.trim().isEmpty()) return fallback;
        return url.trim().replaceAll("/+$", "");
    }

    private void checkHotUpdateAsync(final boolean showFeedback) {
        final String baseUrl = getSavedServerUrl();
        if (baseUrl == null || baseUrl.isEmpty()) {
            if (showFeedback) showToastOnUi("请先在高级设置中配置后端服务器地址");
            return;
        }
        executor.execute(() -> {
            try {
                byte[] manifestBytes = httpGet(baseUrl + "/api/bundle-manifest", 2500, 4000);
                if (manifestBytes == null) {
                    if (showFeedback) showToastOnUi("无法连接后端服务器，当前使用离线资源");
                    return;
                }
                JSONObject manifest = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
                String remoteVer = manifest.optString("version", "");
                JSONObject files = manifest.optJSONObject("files");
                if (files == null) return;

                int updatedCount = 0;
                Iterator<String> keys = files.keys();
                while (keys.hasNext()) {
                    String fname = keys.next();
                    String remoteHash = files.optString(fname, "");
                    if (remoteHash.isEmpty()) continue;

                    String localHash = prefs.getString("hash_" + fname, "");
                    File target = new File(cacheDir, fname);
                    if (!remoteHash.equals(localHash) || !target.exists()) {
                        byte[] data = httpGet(baseUrl + "/" + fname, 3000, 12000);
                        if (data != null && data.length > 0) {
                            File tmp = new File(cacheDir, fname + ".tmp");
                            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                                fos.write(data);
                            }
                            if (tmp.renameTo(target)) {
                                prefs.edit().putString("hash_" + fname, remoteHash).apply();
                                updatedCount++;
                            }
                        }
                    }
                }

                if (updatedCount > 0) {
                    prefs.edit().putString(KEY_CACHED_VER, remoteVer).apply();
                    final int count = updatedCount;
                    runOnUiThread(() -> {
                        Toast.makeText(MainActivity.this, "已从后端更新 " + count + " 项资源", Toast.LENGTH_SHORT).show();
                        webView.reload();
                    });
                } else if (showFeedback) {
                    showToastOnUi("当前已是最新资源");
                }
            } catch (Exception e) {
                if (showFeedback) showToastOnUi("检查更新失败：" + e.getMessage());
            }
        });
    }

    private byte[] httpGet(String urlStr, int connectTimeoutMs, int readTimeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestMethod("GET");
            conn.setUseCaches(false);
            if (conn.getResponseCode() != 200) return null;
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                return out.toByteArray();
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showToastOnUi(final String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    @Override
    public void onBackPressed() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressMs < 2000) {
            Intent home = new Intent(Intent.ACTION_MAIN);
            home.addCategory(Intent.CATEGORY_HOME);
            home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(home);
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次返回手机桌面", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private class AndroidBridge {

        @JavascriptInterface
        public void goHome() {
            runOnUiThread(() -> {
                Intent home = new Intent(Intent.ACTION_MAIN);
                home.addCategory(Intent.CATEGORY_HOME);
                home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(home);
            });
        }

        @JavascriptInterface
        public String getServerUrl() {
            return getSavedServerUrl();
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            String clean = (url == null) ? "" : url.trim().replaceAll("/+$", "");
            prefs.edit().putString(KEY_SERVER_URL, clean.isEmpty() ? DEFAULT_SERVER_URL : clean).apply();
            checkHotUpdateAsync(true);
        }

        @JavascriptInterface
        public void checkHotUpdate() {
            checkHotUpdateAsync(true);
        }

        @JavascriptInterface
        public String getAppVersion() {
            String cached = prefs.getString(KEY_CACHED_VER, "");
            if (cached != null && !cached.isEmpty()) {
                return NATIVE_VERSION + " (已热更 v" + cached + ")";
            }
            return NATIVE_VERSION;
        }

        @JavascriptInterface
        public void exportTelemetry(final String filename, final String jsonContent) {
            executor.execute(() -> {
                try {
                    String safeName = (filename == null || filename.trim().isEmpty())
                            ? "chengyu-telemetry.json" : filename.trim();
                    byte[] bytes = jsonContent.getBytes(StandardCharsets.UTF_8);

                    // Android 10+ 直接写入系统「下载」目录
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues cv = new ContentValues();
                        cv.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                        cv.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                        cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                        Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                        if (uri != null) {
                            try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                                if (os != null) os.write(bytes);
                            }
                            showToastOnUi("已导出至手机「下载」目录：" + safeName);
                            return;
                        }
                    }

                    // 兼容旧版安卓：写入应用外部下载目录并唤起系统分享
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir != null && !dir.exists()) dir.mkdirs();
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }
                    showToastOnUi("已导出：" + outFile.getAbsolutePath());
                } catch (Exception e) {
                    showToastOnUi("导出失败：" + e.getMessage());
                }
            });
        }
    }
}
