package me.hisunalan.sjtudownloader;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class AppUpdaterTest {
    @Test public void parsesAndroidReleaseTagsAndComparesSemver() {
        assertEquals("1.0.1", AppUpdater.extractAndroidTagVersion("android-v1.0.1"));
        assertEquals("1.10.2", AppUpdater.extractAndroidTagVersion("android-v1.10.2"));
        assertNull(AppUpdater.extractAndroidTagVersion("v2.5.4"));
        assertNull(AppUpdater.extractAndroidTagVersion("android-v1.0.0-beta"));
        assertTrue(AppUpdater.compareSemver("1.0.2", "1.0.1") > 0);
        assertTrue(AppUpdater.compareSemver("1.10.0", "1.9.9") > 0);
        assertEquals(0, AppUpdater.compareSemver("1.0.1", "android-v1.0.1"));
        assertTrue(AppUpdater.compareSemver("1.0.0", "1.0.1") < 0);
    }

    @Test public void parsesSha256ManifestAndRejectsTraversal() {
        String hash = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";
        String manifest = hash + "  SJTU-Downloader-Android-v1.0.2.apk\n"
            + hash + " *../evil.apk\n"
            + "short SJTU-Downloader-Android-v1.0.3.apk\n";
        assertEquals(hash, AppUpdater.parseSha256Checksum(manifest, "SJTU-Downloader-Android-v1.0.2.apk"));
        assertNull(AppUpdater.parseSha256Checksum(manifest, "../evil.apk"));
        assertNull(AppUpdater.parseSha256Checksum(manifest, "SJTU-Downloader-Android-v1.0.3.apk"));
    }

    @Test public void restrictsDownloadAndReleaseUrlsToOfficialGitHub() {
        assertTrue(AppUpdater.isAllowedDownloadUrl(
            "https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/android-v1.0.2/SJTU-Downloader-Android-v1.0.2.apk"));
        assertTrue(AppUpdater.isAllowedDownloadUrl(
            "https://objects.githubusercontent.com/github-production-release-asset-123/test.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("http://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/android-v1.0.2/a.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("https://github.com/other/repo/releases/download/android-v1.0.2/a.apk"));
        assertFalse(AppUpdater.isAllowedDownloadUrl("https://evil.example.com/SJTU-Downloader-Android-v1.0.2.apk"));
        assertTrue(AppUpdater.isAllowedReleasePageUrl("https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/tag/android-v1.0.2"));
        assertFalse(AppUpdater.isAllowedReleasePageUrl("https://evil.example.com/releases"));
    }

    @Test public void computesRealSha256AndDetectsCurrentVersion() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertFalse(AppUpdater.currentVersion(context).isEmpty());
        File temp = new File(AppUpdater.updatesDir(context), "verify-unit-test.tmp");
        try {
            try (FileOutputStream out = new FileOutputStream(temp)) {
                out.write("sjtu-updater-test".getBytes(StandardCharsets.UTF_8));
            }
            String sha = AppUpdater.sha256Hex(temp);
            assertEquals(64, sha.length());
            assertTrue(sha.matches("[0-9a-f]{64}"));
        } finally {
            temp.delete();
        }
    }

    @Test public void cleanupInstalledOrStaleUpdatesRemovesOldApksAndKeepsNewerOnes() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File dir = AppUpdater.updatesDir(context);
        File oldApk = new File(dir, "SJTU-Downloader-Android-v1.0.0.apk");
        File oldSha = new File(dir, "SJTU-Downloader-Android-v1.0.0.apk.sha256");
        File orphanSha = new File(dir, "SJTU-Downloader-Android-v9.9.8.apk.sha256");
        File stalePart = new File(dir, "SJTU-Downloader-Android-v9.9.9.apk.part");
        File futureApk = new File(dir, "SJTU-Downloader-Android-v99.0.0.apk");
        File futureSha = new File(dir, "SJTU-Downloader-Android-v99.0.0.apk.sha256");
        try {
            for (File f : new File[]{oldApk, oldSha, orphanSha, stalePart, futureApk, futureSha}) {
                try (FileOutputStream out = new FileOutputStream(f)) {
                    out.write("x".getBytes(StandardCharsets.UTF_8));
                }
            }
            long now = System.currentTimeMillis();
            stalePart.setLastModified(now - 8L * 60L * 60L * 1000L);

            assertEquals("1.0.0", AppUpdater.extractApkVersionFromName(oldApk.getName()));
            int removed = AppUpdater.cleanupInstalledOrStaleUpdates(context, now);
            assertTrue(removed >= 4);
            assertFalse(oldApk.exists());
            assertFalse(oldSha.exists());
            assertFalse(orphanSha.exists());
            assertFalse(stalePart.exists());
            assertTrue(futureApk.exists());
            assertTrue(futureSha.exists());
        } finally {
            for (File f : new File[]{oldApk, oldSha, orphanSha, stalePart, futureApk, futureSha}) {
                f.delete();
            }
        }
    }
}
