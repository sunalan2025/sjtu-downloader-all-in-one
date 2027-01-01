package me.hisunalan.sjtudownloader;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Checks official GitHub Releases (android-v* channel), downloads the APK into
 * app-private cache, enforces SHA256SUMS.txt verification, and hands off to
 * Android's standard package installer via FileProvider.
 */
final class AppUpdater {
    static final String REPO = "sunalan2025/sjtu-downloader-all-in-one";
    static final String RELEASES_API = "https://api.github.com/repos/" + REPO + "/releases?per_page=20";
    static final String RELEASE_PAGE_PREFIX = "https://github.com/" + REPO + "/releases";
    static final String RELEASE_DOWNLOAD_PREFIX = RELEASE_PAGE_PREFIX + "/download/";
    private static final Pattern ANDROID_TAG = Pattern.compile("^android-v([0-9]+\\.[0-9]+\\.[0-9]+)$");
    private static final Pattern APK_VERSION_IN_NAME = Pattern.compile("v([0-9]+\\.[0-9]+\\.[0-9]+)\\.apk$");
    private static final Pattern SAFE_APK_NAME = Pattern.compile("^[A-Za-z0-9._-]+\\.apk$");
    private static final long STALE_PART_AGE_MS = 6L * 60L * 60L * 1000L;
    private static final Pattern SHA_LINE = Pattern.compile("^([a-fA-F0-9]{64})\\s+\\*?([^\\s/\\\\]+)$");

    interface ProgressListener {
        void onProgress(String phase, long bytes, long total);
    }

    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

    static String currentVersion(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (info != null && info.versionName != null && !info.versionName.trim().isEmpty()) {
                return info.versionName.trim();
            }
        } catch (Exception ignored) { }
        return "1.0.4";
    }

    static boolean canInstallPackages(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                return context.getPackageManager().canRequestPackageInstalls();
            } catch (Exception ignored) {
                return false;
            }
        }
        return true;
    }

    static String extractAndroidTagVersion(String tagName) {
        if (tagName == null) return null;
        Matcher m = ANDROID_TAG.matcher(tagName.trim());
        return m.matches() ? m.group(1) : null;
    }

    static String extractApkVersionFromName(String apkName) {
        if (apkName == null) return null;
        Matcher m = APK_VERSION_IN_NAME.matcher(apkName.trim());
        return m.find() ? m.group(1) : null;
    }

    static int compareSemver(String left, String right) {
        int[] a = parseSemver(left);
        int[] b = parseSemver(right);
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return Integer.compare(a[i], b[i]);
        }
        return 0;
    }

    private static int[] parseSemver(String raw) {
        int[] out = {0, 0, 0};
        if (raw == null) return out;
        String clean = raw.trim();
        if (clean.startsWith("android-v")) clean = clean.substring("android-v".length());
        else if (clean.startsWith("v") || clean.startsWith("V")) clean = clean.substring(1);
        int dash = clean.indexOf('-');
        if (dash >= 0) clean = clean.substring(0, dash);
        String[] parts = clean.split("\\.");
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            try {
                out[i] = Integer.parseInt(parts[i].trim());
            } catch (NumberFormatException ignored) { }
        }
        return out;
    }

    static String parseSha256Checksum(String manifestText, String targetFileName) {
        if (manifestText == null || targetFileName == null || targetFileName.trim().isEmpty()) return null;
        String wanted = targetFileName.trim();
        for (String line : manifestText.split("\\r?\\n")) {
            Matcher m = SHA_LINE.matcher(line.trim());
            if (m.matches() && wanted.equals(m.group(2))) {
                return m.group(1).toLowerCase(Locale.ROOT);
            }
        }
        return null;
    }

    static boolean isAllowedDownloadUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL url = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
            String host = url.getHost();
            if (host == null) return false;
            String lowerHost = host.toLowerCase(Locale.ROOT);
            if ("github.com".equals(lowerHost)) {
                return rawUrl.trim().startsWith(RELEASE_DOWNLOAD_PREFIX);
            }
            return "objects.githubusercontent.com".equals(lowerHost)
                || "release-assets.githubusercontent.com".equals(lowerHost)
                || "github-releases.githubusercontent.com".equals(lowerHost);
        } catch (Exception ignored) {
            return false;
        }
    }

    static boolean isAllowedReleasePageUrl(String rawUrl) {
        return rawUrl != null && rawUrl.trim().startsWith(RELEASE_PAGE_PREFIX);
    }

    static boolean isSafeApkName(String name) {
        return name != null && SAFE_APK_NAME.matcher(name.trim()).matches();
    }

    static String sha256Hex(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[65536];
        try (InputStream in = new FileInputStream(file)) {
            int n;
            while ((n = in.read(buffer)) != -1) {
                if (n > 0) digest.update(buffer, 0, n);
            }
        }
        byte[] hash = digest.digest();
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    static File updatesDir(Context context) {
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static boolean hasVerifiedLocalApk(Context context, String assetName, long expectedSize) {
        if (!isSafeApkName(assetName)) return false;
        File dir = updatesDir(context);
        File apk = new File(dir, assetName);
        File shaFile = new File(dir, assetName + ".sha256");
        if (!apk.isFile() || !shaFile.isFile()) return false;
        if (expectedSize > 0 && apk.length() != expectedSize) return false;
        return apk.length() > 0;
    }

    private static void cleanStaleUpdates(Context context, String keepApkName) {
        File dir = updatesDir(context);
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            String name = f.getName();
            if (keepApkName != null && (name.equals(keepApkName) || name.equals(keepApkName + ".sha256"))) {
                continue;
            }
            if (f.isFile()) f.delete();
        }
    }

    /** Clean already-installed/older APKs, orphaned .sha256 markers, and abandoned .part
     * files in cacheDir/updates/ on app startup without requiring network access. */
    static int cleanupInstalledOrStaleUpdates(Context context) {
        return cleanupInstalledOrStaleUpdates(context, System.currentTimeMillis());
    }

    static int cleanupInstalledOrStaleUpdates(Context context, long nowMs) {
        if (context == null) return 0;
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.isDirectory()) return 0;
        File[] files = dir.listFiles();
        if (files == null || files.length == 0) return 0;
        String current = currentVersion(context);
        int removed = 0;

        for (File f : files) {
            if (!f.isFile()) continue;
            String name = f.getName();
            if (name.endsWith(".part")) {
                if (nowMs - f.lastModified() >= STALE_PART_AGE_MS && f.delete()) removed++;
                continue;
            }
            if (name.endsWith(".apk")) {
                String apkVer = extractApkVersionFromName(name);
                if (apkVer != null && compareSemver(apkVer, current) <= 0) {
                    if (f.delete()) removed++;
                    File sha = new File(dir, name + ".sha256");
                    if (sha.isFile() && sha.delete()) removed++;
                }
            }
        }
        // Second pass: remove any orphaned .sha256 marker whose APK no longer exists.
        File[] remaining = dir.listFiles();
        if (remaining != null) {
            for (File f : remaining) {
                if (!f.isFile()) continue;
                String name = f.getName();
                if (name.endsWith(".sha256")) {
                    String baseApk = name.substring(0, name.length() - ".sha256".length());
                    if (!new File(dir, baseApk).isFile() && f.delete()) removed++;
                }
            }
        }
        return removed;
    }

    JSObject checkForUpdate(Context context) throws Exception {
        String current = currentVersion(context);
        String body = fetchUtf8(RELEASES_API, current, true);
        JSONArray releases = new JSONArray(body);
        JSONObject bestRelease = null;
        String bestVersion = null;
        String bestTag = null;
        String bestApkName = null;
        String bestApkUrl = null;
        long bestApkSize = 0L;
        String bestChecksumsUrl = null;

        for (int i = 0; i < releases.length(); i++) {
            JSONObject rel = releases.optJSONObject(i);
            if (rel == null || rel.optBoolean("draft", false) || rel.optBoolean("prerelease", false)) {
                continue;
            }
            String tag = rel.optString("tag_name", "");
            String ver = extractAndroidTagVersion(tag);
            if (ver == null) continue;
            JSONArray assets = rel.optJSONArray("assets");
            if (assets == null) continue;
            String expectedPrefix = RELEASE_DOWNLOAD_PREFIX + tag + "/";
            String apkName = null;
            String apkUrl = null;
            long apkSize = 0L;
            String sumsUrl = null;
            for (int j = 0; j < assets.length(); j++) {
                JSONObject asset = assets.optJSONObject(j);
                if (asset == null) continue;
                String name = asset.optString("name", "");
                String url = asset.optString("browser_download_url", "");
                if (!url.startsWith(expectedPrefix)) continue;
                if (apkName == null && isSafeApkName(name) && name.startsWith("SJTU-Downloader-Android-")) {
                    apkName = name;
                    apkUrl = url;
                    apkSize = asset.optLong("size", 0L);
                } else if ("SHA256SUMS.txt".equals(name)) {
                    sumsUrl = url;
                }
            }
            if (apkName == null || sumsUrl == null) continue;
            if (bestVersion == null || compareSemver(ver, bestVersion) > 0) {
                bestRelease = rel;
                bestVersion = ver;
                bestTag = tag;
                bestApkName = apkName;
                bestApkUrl = apkUrl;
                bestApkSize = apkSize;
                bestChecksumsUrl = sumsUrl;
            }
        }

        JSObject out = new JSObject();
        out.put("currentVersion", current);
        out.put("canInstall", canInstallPackages(context));
        if (bestRelease == null || bestVersion == null) {
            out.put("latestVersion", current);
            out.put("hasUpdate", false);
            out.put("tagName", "android-v" + current);
            out.put("releaseNotes", "");
            out.put("releaseUrl", RELEASE_PAGE_PREFIX);
            out.put("assetName", "");
            out.put("assetSize", 0L);
            out.put("downloadUrl", "");
            out.put("checksumsUrl", "");
            out.put("downloadedReady", false);
            return out;
        }

        boolean hasUpdate = compareSemver(bestVersion, current) > 0;
        if (hasUpdate) {
            cleanStaleUpdates(context, bestApkName);
        } else {
            cleanStaleUpdates(context, null);
        }
        String releaseUrl = bestRelease.optString("html_url", RELEASE_PAGE_PREFIX + "/tag/" + bestTag);
        if (!isAllowedReleasePageUrl(releaseUrl)) releaseUrl = RELEASE_PAGE_PREFIX + "/tag/" + bestTag;
        String notes = bestRelease.optString("body", "").trim();
        if (notes.length() > 2400) notes = notes.substring(0, 2400) + "…";

        out.put("latestVersion", bestVersion);
        out.put("hasUpdate", hasUpdate);
        out.put("tagName", bestTag);
        out.put("releaseNotes", notes);
        out.put("releaseUrl", releaseUrl);
        out.put("assetName", bestApkName);
        out.put("assetSize", bestApkSize);
        out.put("downloadUrl", bestApkUrl);
        out.put("checksumsUrl", bestChecksumsUrl);
        out.put("downloadedReady", hasUpdate && hasVerifiedLocalApk(context, bestApkName, bestApkSize));
        return out;
    }

    void cancelDownload() {
        cancelRequested.set(true);
    }

    JSObject downloadAndVerify(Context context, String assetName, String downloadUrl,
                               String checksumsUrl, ProgressListener listener) throws Exception {
        if (!isSafeApkName(assetName)) throw new Exception("安装包名称不合法");
        if (!isAllowedDownloadUrl(downloadUrl) || !isAllowedDownloadUrl(checksumsUrl)) {
            throw new Exception("仅允许从官方 GitHub Release 下载安装包");
        }
        if (!downloading.compareAndSet(false, true)) {
            throw new Exception("正在下载更新，请稍候");
        }
        cancelRequested.set(false);
        File dir = updatesDir(context);
        File partFile = new File(dir, assetName + ".part");
        File finalFile = new File(dir, assetName);
        File shaFile = new File(dir, assetName + ".sha256");
        HttpURLConnection conn = null;
        try {
            if (partFile.exists()) partFile.delete();
            String current = currentVersion(context);
            conn = openOfficialConnection(downloadUrl, current, false);
            int code = conn.getResponseCode();
            if (code != 200) throw new Exception("下载安装包失败（HTTP " + code + "）");
            long total = parseContentLength(conn);
            long written = 0L;
            long lastEmit = 0L;
            byte[] buffer = new byte[65536];
            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(partFile)) {
                int n;
                while ((n = in.read(buffer)) != -1) {
                    if (cancelRequested.get()) throw new Exception("已取消下载更新");
                    if (n > 0) {
                        out.write(buffer, 0, n);
                        written += n;
                        long now = System.currentTimeMillis();
                        if (listener != null && (now - lastEmit >= 120L || (total > 0 && written >= total))) {
                            lastEmit = now;
                            listener.onProgress("downloading", written, total);
                        }
                    }
                }
                out.getFD().sync();
            }
            conn.disconnect();
            conn = null;

            if (cancelRequested.get()) throw new Exception("已取消下载更新");
            if (listener != null) listener.onProgress("verifying", written, total > 0 ? total : written);

            String manifest = fetchUtf8(checksumsUrl, current, false);
            String expectedSha = parseSha256Checksum(manifest, assetName);
            if (expectedSha == null) {
                throw new Exception("无法从校验清单中读取安装包校验和，已取消安装");
            }
            String actualSha = sha256Hex(partFile);
            if (!expectedSha.equalsIgnoreCase(actualSha)) {
                throw new Exception("安装包校验未通过，已自动删除，请稍后重试");
            }

            if (finalFile.exists()) finalFile.delete();
            if (!partFile.renameTo(finalFile)) {
                throw new Exception("保存已校验的安装包失败");
            }
            try (FileOutputStream shaOut = new FileOutputStream(shaFile)) {
                shaOut.write(actualSha.getBytes(StandardCharsets.UTF_8));
                shaOut.getFD().sync();
            }
            cleanStaleUpdates(context, assetName);

            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("fileName", assetName);
            result.put("sha256", actualSha);
            result.put("bytes", finalFile.length());
            result.put("canInstall", canInstallPackages(context));
            return result;
        } catch (Exception error) {
            if (partFile.exists()) partFile.delete();
            throw error;
        } finally {
            if (conn != null) conn.disconnect();
            downloading.set(false);
        }
    }

    Intent prepareInstallIntent(Context context, String assetName) throws Exception {
        if (context == null) throw new Exception("当前无法启动系统安装界面");
        if (!isSafeApkName(assetName)) throw new Exception("安装包名称不合法");
        File dir = updatesDir(context);
        File apkFile = new File(dir, assetName);
        File shaFile = new File(dir, assetName + ".sha256");
        if (!apkFile.isFile() || !shaFile.isFile()) {
            throw new Exception("未找到已校验的安装包，请重新下载");
        }
        String recordedSha = readSmallText(shaFile).trim().toLowerCase(Locale.ROOT);
        String actualSha = sha256Hex(apkFile);
        if (recordedSha.length() != 64 || !recordedSha.equals(actualSha)) {
            apkFile.delete();
            shaFile.delete();
            throw new Exception("本地安装包校验失效，已清除，请重新下载");
        }
        if (!canInstallPackages(context)) {
            return null;
        }
        Uri contentUri = FileProvider.getUriForFile(
            context, context.getPackageName() + ".fileprovider", apkFile);
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(contentUri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        return install;
    }

    void openInstallPermissionSettings(Activity activity) throws Exception {
        if (activity == null) throw new Exception("无法打开安装权限设置");
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + activity.getPackageName()));
        } else {
            intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        activity.startActivity(intent);
    }

    void openReleasePage(Activity activity, String rawUrl) throws Exception {
        if (activity == null) throw new Exception("无法打开浏览器");
        String target = isAllowedReleasePageUrl(rawUrl) ? rawUrl.trim() : RELEASE_PAGE_PREFIX;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity.startActivity(intent);
    }

    private static HttpURLConnection openOfficialConnection(String rawUrl, String version, boolean api) throws Exception {
        URL url = new URL(rawUrl);
        for (int hop = 0; hop < 6; hop++) {
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                throw new Exception("仅允许 HTTPS 官方地址");
            }
            if (!api && !isAllowedDownloadUrl(url.toString())) {
                throw new Exception("拦截非官方更新下载地址");
            }
            if (api && !"api.github.com".equalsIgnoreCase(url.getHost())) {
                throw new Exception("拦截非官方 GitHub API 地址");
            }
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(api ? 15000 : 30000);
            conn.setUseCaches(false);
            conn.setRequestProperty("User-Agent", "SJTU-Downloader-Android/" + version);
            if (api) {
                conn.setRequestProperty("Accept", "application/vnd.github+json");
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) throw new Exception("更新地址重定向无效");
                url = new URL(url, loc.trim());
                continue;
            }
            return conn;
        }
        throw new Exception("更新地址重定向次数过多");
    }

    private static String fetchUtf8(String rawUrl, String version, boolean api) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = openOfficialConnection(rawUrl, version, api);
            int code = conn.getResponseCode();
            if (code != 200) throw new Exception("获取更新信息失败（HTTP " + code + "）");
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    if (out.size() > 4 * 1024 * 1024) throw new Exception("更新响应数据过大");
                }
                return out.toString("UTF-8");
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static long parseContentLength(HttpURLConnection conn) {
        String header = conn.getHeaderField("Content-Length");
        if (header != null) {
            try {
                return Long.parseLong(header.trim());
            } catch (NumberFormatException ignored) { }
        }
        return conn.getContentLength();
    }

    private static String readSmallText(File file) throws Exception {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[256];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                if (out.size() > 4096) break;
            }
            return out.toString("UTF-8");
        }
    }
}
