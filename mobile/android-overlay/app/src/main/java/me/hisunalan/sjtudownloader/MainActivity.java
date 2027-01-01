package me.hisunalan.sjtudownloader;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.WindowManager;
import android.view.View;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

/** Keep a true edge-to-edge WebView; the React shell applies native inset paddings. */
public class MainActivity extends BridgeActivity {
    private static final String HOUSEKEEPING_PREFS = "sjtu_app_housekeeping_v1";
    private static final String KEY_LAST_VERSION_CODE = "last_version_code";

    @Override public void onResume() {
        super.onResume();
        AppAppearance.activity(this);
    }

    @SuppressWarnings("deprecation")
    private long currentVersionCode() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (info == null) return -1L;
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : (long) info.versionCode;
        } catch (Exception ignored) {
            return -1L;
        }
    }

    /** Clear stale WebView HTTP/code cache once after an app upgrade (preserving
     * CookieManager, localStorage and SharedPreferences) and sweep already-installed
     * update APKs in the background. */
    private void performUpgradeHousekeeping(WebView webView) {
        try {
            long versionCode = currentVersionCode();
            if (versionCode > 0L) {
                SharedPreferences prefs = getSharedPreferences(HOUSEKEEPING_PREFS, Context.MODE_PRIVATE);
                long previous = prefs.getLong(KEY_LAST_VERSION_CODE, -1L);
                if (previous != versionCode) {
                    if (webView != null) {
                        webView.clearCache(true);
                    }
                    prefs.edit().putLong(KEY_LAST_VERSION_CODE, versionCode).apply();
                }
            }
        } catch (Exception ignored) { }

        final Context appContext = getApplicationContext();
        Thread cleaner = new Thread(() -> {
            try {
                AppUpdater.cleanupInstalledOrStaleUpdates(appContext);
            } catch (Exception ignored) { }
        }, "sjtu-update-cleaner");
        cleaner.setDaemon(true);
        cleaner.start();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SjtuCanvasPlugin.class);
        super.onCreate(savedInstanceState);
        // When Android draws behind the status bar before the WebView paints,
        // show the same surface as the app rather than the default white window.
        final int canvas = AppAppearance.color(this, "surface");
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS |
                               WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
        getWindow().setBackgroundDrawable(new ColorDrawable(canvas));
        getWindow().getDecorView().setBackgroundColor(canvas);
        WebView bridgeWebView = getBridge() != null ? getBridge().getWebView() : null;
        if (bridgeWebView != null) {
            bridgeWebView.setBackgroundColor(Color.TRANSPARENT);
        }
        performUpgradeHousekeeping(bridgeWebView);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        // Match the CSS top edge even on OEMs that inset the WebView.
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        // Draw the WebView behind status icons rather than exposing a separate
        // OEM-colored status-bar surface. Keep icon contrast controlled below.
        int decorFlags = getWindow().getDecorView().getSystemUiVisibility();
        getWindow().getDecorView().setSystemUiVisibility(
            decorFlags | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().setNavigationBarContrastEnforced(false);
            getWindow().setStatusBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat bars = new WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!AppAppearance.isDark(this));
        bars.setAppearanceLightNavigationBars(!AppAppearance.isDark(this));
    }
}
