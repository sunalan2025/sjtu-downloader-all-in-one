package me.hisunalan.sjtudownloader;

import androidx.test.ext.junit.runners.AndroidJUnit4;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

import java.lang.reflect.Method;
import java.io.IOException;
import java.io.EOFException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import javax.net.ssl.SSLHandshakeException;

@RunWith(AndroidJUnit4.class)
public class CanvasRetryPolicyTest {
    private static boolean retryNetwork(IOException error) throws Exception {
        Method method = SjtuCanvasPlugin.class.getDeclaredMethod("transientIOException", IOException.class);
        method.setAccessible(true);
        return (Boolean) method.invoke(null, error);
    }

    private static boolean retryStatus(int status) throws Exception {
        Method method = SjtuCanvasPlugin.class.getDeclaredMethod("transientHttpStatus", int.class);
        method.setAccessible(true);
        return (Boolean) method.invoke(null, status);
    }

    @Test public void socketAbortAndTimeoutAreRetriable() throws Exception {
        assertTrue(retryNetwork(new SocketException("Software caused connection abort")));
        assertTrue(retryNetwork(new SocketTimeoutException("Read timed out")));
        assertTrue(retryNetwork(new EOFException("unexpected EOF")));
    }

    @Test public void permissionAndTlsErrorsAreNeverRetried() throws Exception {
        assertFalse(retryStatus(401));
        assertFalse(retryStatus(403));
        assertFalse(retryStatus(404));
        assertFalse(retryNetwork(new SSLHandshakeException("untrusted certificate")));
        assertFalse(retryNetwork(new UnknownHostException("offline")));
    }

    @Test public void temporaryServerFailuresAreRetried() throws Exception {
        for (int code : new int[]{429, 500, 502, 503, 504}) {
            assertTrue("expected retry for " + code, retryStatus(code));
        }
        assertFalse(retryStatus(400));
    }

    @Test public void retryAfterHeaderIsHonoredAndBounded() {
        assertEquals(3000L, SjtuCanvasPlugin.parseRetryAfterMs("3", 0));
        assertEquals(10_000L, SjtuCanvasPlugin.parseRetryAfterMs("120", 0));
        assertEquals(600L, SjtuCanvasPlugin.parseRetryAfterMs(null, 0));
        assertEquals(1200L, SjtuCanvasPlugin.parseRetryAfterMs("invalid", 1));
    }

    @Test public void canvasPaginationEnforcesSameOriginApiUrl() {
        assertTrue(SjtuCanvasPlugin.isSameOriginCanvasApiUrl("https://oc.sjtu.edu.cn/api/v1/courses?page=2"));
        assertFalse(SjtuCanvasPlugin.isSameOriginCanvasApiUrl("https://oc.sjtu.edu.cn.evil.example/api/v1/courses"));
        assertFalse(SjtuCanvasPlugin.isSameOriginCanvasApiUrl("http://oc.sjtu.edu.cn/api/v1/courses"));
        assertFalse(SjtuCanvasPlugin.isSameOriginCanvasApiUrl("https://oc.sjtu.edu.cn/login"));
    }

    @Test public void restrictedStubsAndOutOfRangeTermsAreFiltered() throws Exception {
        JSONObject stub = new JSONObject("{\"id\":101,\"access_restricted_by_date\":true}");
        JSONObject emptyName = new JSONObject("{\"id\":102}");
        JSONObject active = new JSONObject("{\"id\":103,\"name\":\"大学物理\"}");
        assertTrue(SjtuCanvasPlugin.isRestrictedCanvasCourseStub(stub));
        assertTrue(SjtuCanvasPlugin.isRestrictedCanvasCourseStub(emptyName));
        assertFalse(SjtuCanvasPlugin.isRestrictedCanvasCourseStub(active));

        assertFalse(SjtuCanvasPlugin.doesCanvasCourseOverlapRange("2025-09-01", "2026-01-20", "2026-11-02", "2026-11-09"));
        assertFalse(SjtuCanvasPlugin.doesCanvasCourseOverlapRange("2027-02-20", "2027-06-30", "2026-11-02", "2026-11-09"));
        assertTrue(SjtuCanvasPlugin.doesCanvasCourseOverlapRange("2026-09-01", "2027-01-20", "2026-11-02", "2026-11-09"));
        assertTrue(SjtuCanvasPlugin.doesCanvasCourseOverlapRange("", "", "2026-11-02", "2026-11-09"));
    }

    @Test public void officialCourseDedupePreservesNonEmptyLocation() {
        JSObject a = new JSObject();
        a.put("id", "official:1");
        a.put("title", "思想道德与法治");
        a.put("startTime", "2026-11-04T12:55:00+08:00");
        a.put("endTime", "2026-11-04T15:40:00+08:00");
        a.put("location", "");
        a.put("courseName", "正式课表");
        a.put("type", "course");

        JSObject b = new JSObject();
        b.put("id", "official:2");
        b.put("title", " 思想道德与法治 ");
        b.put("startTime", "2026-11-04T12:55:00+08:00");
        b.put("endTime", "2026-11-04T15:40:00+08:00");
        b.put("location", "东中院 2-106");
        b.put("courseName", "东中院 2-106");
        b.put("type", "course");

        JSArray raw = new JSArray();
        raw.put(a);
        raw.put(b);
        JSArray deduped = SjtuCanvasPlugin.dedupeOfficialEvents(raw);
        assertEquals(1, deduped.length());
        assertEquals("东中院 2-106", deduped.optJSONObject(0).optString("location"));
    }
}
