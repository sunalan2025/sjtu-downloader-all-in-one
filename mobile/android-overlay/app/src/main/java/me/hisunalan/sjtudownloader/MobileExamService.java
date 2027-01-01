package me.hisunalan.sjtudownloader;

import android.webkit.CookieManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Comparator;
import java.util.GregorianCalendar;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Mirrors desktop exam-service: primary j.sjtu.edu.cn study exam JSON with a
 * 3-second hedged fallback to i.sjtu.edu.cn registrar exam listing, plus
 * deduplication across sources. Both have independent SSO sessions. No
 * credentials are logged, forwarded or persisted here.
 */
final class MobileExamService {
    private static final String STUDY = "https://j.sjtu.edu.cn";
    private static final String JIAOWU = "https://i.sjtu.edu.cn";
    private static final TimeZone SHANGHAI = TimeZone.getTimeZone("Asia/Shanghai");
    private static final long CACHE_MS = 5 * 60_000L;
    private static final long EXAM_HEDGE_DELAY_MS = 3_000L;
    private static final long EXAM_HEDGE_JOIN_WAIT_MS = 1_500L;
    private static final int CALENDAR_INFO_CONNECT_MS = 4_500;
    private static final int CALENDAR_INFO_READ_MS = 5_500;
    private static final int EXAM_CONNECT_MS = 5_500;
    private static final int EXAM_READ_MS = 7_500;
    private static final ExecutorService HEDGE_IO = Executors.newCachedThreadPool(runnable -> {
        Thread thread = new Thread(runnable, "sjtu-exam-hedge");
        thread.setDaemon(true);
        return thread;
    });

    private static final class SourceOutcome {
        final boolean authorized;
        final JSArray items;

        SourceOutcome(boolean authorized, JSArray items) {
            this.authorized = authorized;
            this.items = items == null ? new JSArray() : items;
        }
    }

    private JSObject cached;
    private long cacheUntil;
    // Only status/response category; never cookies, redirect URLs or account IDs.
    private volatile String registrarDiagnostic = "尚未请求";
    private volatile String studyDiagnostic = "尚未请求";

    private void describe(String host, String value) {
        if ("i.sjtu.edu.cn".equals(host)) registrarDiagnostic = value;
        if ("j.sjtu.edu.cn".equals(host)) studyDiagnostic = value;
    }

    synchronized void invalidate() {
        cached = null;
        cacheUntil = 0;
    }

    private SourceOutcome fetchStudyOutcome() {
        try {
            JSONObject study = requestStudyExams();
            if (study != null) {
                return new SourceOutcome(true, dedupeExams(parseStudy(study)));
            }
        } catch (Exception ignored) {
            if ("尚未请求".equals(studyDiagnostic)) studyDiagnostic = "请求异常";
        }
        return new SourceOutcome(false, new JSArray());
    }

    private SourceOutcome fetchRegistrarOutcome() {
        try {
            JSONObject registrar = requestRegistrarExams();
            if (registrar != null) {
                return new SourceOutcome(true, dedupeExams(parseRegistrar(registrar)));
            }
        } catch (Exception ignored) {
            if ("尚未请求".equals(registrarDiagnostic)) registrarDiagnostic = "请求异常";
        }
        return new SourceOutcome(false, new JSArray());
    }

    synchronized JSObject fetch(boolean force) {
        long now = System.currentTimeMillis();
        if (!force && cached != null && now < cacheUntil) return cached;
        JSArray exams = new JSArray();
        boolean authorized = false;
        String source = "";
        registrarDiagnostic = "尚未请求";
        studyDiagnostic = "尚未请求";

        // Primary: StudyAtSJTU (j.sjtu.edu.cn). If it responds within 3s with
        // exams, return immediately; if slow (>3s), unauthorized, or empty,
        // hedge/fallback to registrar (i.sjtu.edu.cn) and deduplicate both.
        Future<SourceOutcome> studyFuture = HEDGE_IO.submit(this::fetchStudyOutcome);
        SourceOutcome studyOutcome = null;
        boolean studyTimedOut = false;
        try {
            studyOutcome = studyFuture.get(EXAM_HEDGE_DELAY_MS, TimeUnit.MILLISECONDS);
        } catch (TimeoutException slow) {
            studyTimedOut = true;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            studyOutcome = new SourceOutcome(false, new JSArray());
        } catch (Exception failed) {
            studyOutcome = new SourceOutcome(false, new JSArray());
        }

        SourceOutcome registrarOutcome = null;
        if (!studyTimedOut && studyOutcome != null
                && studyOutcome.authorized && studyOutcome.items.length() > 0) {
            exams = studyOutcome.items;
            authorized = true;
            source = "学在交大";
        } else {
            registrarOutcome = fetchRegistrarOutcome();
            if (studyTimedOut) {
                long joinMs = (registrarOutcome.authorized && registrarOutcome.items.length() > 0)
                    ? EXAM_HEDGE_JOIN_WAIT_MS : 6_500L;
                try {
                    studyOutcome = studyFuture.get(joinMs, TimeUnit.MILLISECONDS);
                } catch (TimeoutException stillSlow) {
                    studyOutcome = new SourceOutcome(false, new JSArray());
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    studyOutcome = new SourceOutcome(false, new JSArray());
                } catch (Exception failed) {
                    studyOutcome = new SourceOutcome(false, new JSArray());
                }
            }

            boolean studyOk = studyOutcome != null && studyOutcome.authorized;
            boolean regOk = registrarOutcome != null && registrarOutcome.authorized;
            boolean studyHas = studyOk && studyOutcome.items.length() > 0;
            boolean regHas = regOk && registrarOutcome.items.length() > 0;

            if (studyHas && regHas) {
                exams = dedupeExams(studyOutcome.items, registrarOutcome.items);
                authorized = true;
                source = "学在交大";
            } else if (studyHas) {
                exams = studyOutcome.items;
                authorized = true;
                source = "学在交大";
            } else if (regHas) {
                exams = registrarOutcome.items;
                authorized = true;
                source = "教务信息服务网";
            } else if (studyOk) {
                exams = studyOutcome.items;
                authorized = true;
                source = "学在交大";
            } else if (regOk) {
                exams = registrarOutcome.items;
                authorized = true;
                source = "教务信息服务网";
            }
        }

        JSObject result = new JSObject();
        result.put("items", exams);
        result.put("connected", authorized);
        result.put("source", source);
        if (!authorized) {
            // The UI can distinguish a missing service cookie from an
            // authenticated-looking cookie whose API still returns a login
            // redirect/HTML. Never expose actual cookie values.
            boolean iCookie = !SchoolWebSession.cookie(JIAOWU
                + "/kwgl/kscx_cxXsksxxIndex.html").isEmpty();
            boolean studyCookie = !SchoolWebSession.cookie(STUDY
                + "/app/stu/exam/semester/list").isEmpty();
            String explanation = !iCookie && !studyCookie
                ? "考试站点尚未建立会话，正在尝试正常的 jAccount 单点登录"
                : "已读取到学校站点 Cookie，但考试接口尚未完成验证";
            result.put("warning", explanation + "；学在交大：" + studyDiagnostic
                + "；教务：" + registrarDiagnostic);
            result.put("registrarCookiePresent", iCookie);
            result.put("studyCookiePresent", studyCookie);
        }
        cached = result;
        cacheUntil = System.currentTimeMillis() + (authorized ? CACHE_MS : 15_000L);
        return result;
    }

    private JSONObject jsonRequest(String address, String referer,
                                   String body) throws Exception {
        return jsonRequest(address, referer, body, EXAM_CONNECT_MS, EXAM_READ_MS);
    }

    private JSONObject jsonRequest(String address, String referer,
                                   String body, int connectTimeoutMs,
                                   int readTimeoutMs) throws Exception {
        URL url = new URL(address);
        String host = url.getHost();
        if (!"https".equalsIgnoreCase(url.getProtocol()) ||
            !("j.sjtu.edu.cn".equals(host) || "i.sjtu.edu.cn".equals(host)))
            throw new Exception("不支持的考试服务地址");
        String cookies = SchoolWebSession.cookie(address);
        if (cookies.isEmpty()) {
            describe(host, "无站点 Cookie");
            return null;
        }
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(connectTimeoutMs);
        connection.setReadTimeout(readTimeoutMs);
        connection.setUseCaches(false);
        connection.setRequestProperty("Accept", "application/json");
        // Match the mobile WebView that established the portal's CAS session.
        connection.setRequestProperty("User-Agent",
            "Mozilla/5.0 (Linux; Android " + android.os.Build.VERSION.RELEASE +
            "; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.0.0 Mobile Safari/537.36");
        connection.setRequestProperty("Cookie", cookies);
        connection.setRequestProperty("Referer", referer);
        connection.setRequestProperty("X-Requested-With", "XMLHttpRequest");
        try {
            if (body != null) {
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type",
                    "application/x-www-form-urlencoded;charset=UTF-8");
                try (OutputStream stream = connection.getOutputStream()) {
                    stream.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = connection.getResponseCode();
            // The exam backend may rotate its session via Set-Cookie on a
            // JSON response. HttpURLConnection does not automatically update
            // Android WebView's CookieManager; losing that rotation is a
            // second source of repeated "please sign in" after relaunch.
            for (java.util.Map.Entry<String,java.util.List<String>> header :
                    connection.getHeaderFields().entrySet()) {
                if (header.getKey() == null ||
                    !"Set-Cookie".equalsIgnoreCase(header.getKey()) ||
                    header.getValue() == null) continue;
                for (String value : header.getValue()) {
                    if (value != null && value.length() <= 8192)
                        CookieManager.getInstance().setCookie(
                            "https://" + host + "/", value);
                }
            }
            SchoolWebSession.flush();
            if (status != 200) {
                describe(host,status>=300&&status<400
                    ? "HTTP "+status+" 认证跳转":"HTTP "+status);
                return null;
            }
            String mime = connection.getContentType();
            if (mime != null && mime.toLowerCase(Locale.ROOT).contains("html")){
                describe(host,"HTTP 200 登录/HTML 页面");
                return null;
            }
            try (InputStream input = connection.getInputStream()) {
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] block = new byte[8192];
                int len;
                while ((len = input.read(block)) != -1) {
                    if (output.size() + len > 3 * 1024 * 1024)
                        throw new Exception("考试接口响应过大");
                    output.write(block, 0, len);
                }
                JSONObject json=new JSONObject(output.toString("UTF-8"));
                describe(host,"HTTP 200 JSON");
                return json;
            }
        } finally {
            connection.disconnect();
        }
    }

    /** Match desktop exam-service semester mapping:
     * Sep–Jan -> semester 1 (Fall), Feb–Jun -> semester 2 (Spring), Jul–Aug -> semester 3 (Summer). */
    static String[] termFor(int year, int month) {
        if (month >= 9) return new String[]{year + "-" + (year + 1), "1"};
        if (month == 1) return new String[]{(year - 1) + "-" + year, "1"};
        if (month <= 6) return new String[]{(year - 1) + "-" + year, "2"};
        return new String[]{(year - 1) + "-" + year, "3"};
    }

    private static String[] term() {
        Calendar now = new GregorianCalendar(SHANGHAI, Locale.ROOT);
        return termFor(now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1);
    }

    static String examDedupeKey(JSONObject item) {
        String raw = item.optString("courseName", "").trim();
        if (raw.isEmpty()) raw = item.optString("title", "").trim();
        String normalized = Normalizer.normalize(raw, Normalizer.Form.NFKC)
            .replaceFirst("^\\[考试\\]\\s*", "")
            .replaceFirst("\\s*\\([^)]*\\)\\s*$", "")
            .replaceAll("\\s+", "")
            .toLowerCase(Locale.ROOT);
        String start = item.optString("startTime", "").trim();
        String day = start.length() >= 10 ? start.substring(0, 10) : start;
        String hhmm = start.length() >= 16 ? start.substring(11, 16) : "";
        return normalized + "|" + day + "|" + hhmm;
    }

    private static JSObject copyJsObject(JSONObject source) {
        JSObject copy = new JSObject();
        Iterator<String> keys = source.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                copy.put(key, source.get(key));
            } catch (Exception ignored) { }
        }
        return copy;
    }

    static JSArray dedupeExams(JSArray... sources) {
        LinkedHashMap<String, JSObject> byKey = new LinkedHashMap<>();
        for (JSArray source : sources) {
            if (source == null) continue;
            for (int i = 0; i < source.length(); i++) {
                JSONObject item = source.optJSONObject(i);
                if (item == null) continue;
                String key = examDedupeKey(item);
                JSObject existing = byKey.get(key);
                if (existing == null) {
                    byKey.put(key, copyJsObject(item));
                } else {
                    String nextLoc = item.optString("location", "").trim();
                    if (existing.optString("location", "").trim().isEmpty() && !nextLoc.isEmpty()) {
                        existing.put("location", nextLoc);
                    }
                    String nextType = item.optString("examType", "").trim();
                    if (existing.optString("examType", "").trim().isEmpty() && !nextType.isEmpty()) {
                        existing.put("examType", nextType);
                    }
                }
            }
        }
        List<JSObject> sorted = new ArrayList<>(byKey.values());
        sorted.sort(Comparator.comparing(obj -> obj.optString("startTime", "")));
        JSArray out = new JSArray();
        for (JSObject obj : sorted) out.put(obj);
        return out;
    }

    private JSONObject requestStudyExams() throws Exception {
        if (SchoolWebSession.cookie(STUDY + "/app/stu/exam/semester/list").isEmpty()) {
            studyDiagnostic = "缺少 /app 会话 Cookie";
            return null;
        }
        String[] term = term();
        try {
            JSONObject info = jsonRequest(
                STUDY + "/app/stu/school/calendar/info",
                STUDY + "/app/ui/index",
                null,
                CALENDAR_INFO_CONNECT_MS,
                CALENDAR_INFO_READ_MS
            );
            if (info != null) {
                JSONObject details = info.optJSONObject("data");
                if (details != null) {
                    String year = details.optString("year", "");
                    String semester = details.optString("semester", "");
                    if (year.matches("20\\d{2}-20\\d{2}")) term[0] = year;
                    if (semester.matches("[123]")) term[1] = semester;
                }
            }
        } catch (Exception ignored) {
            // Fall back to locally inferred Shanghai semester if calendar/info times out.
        }
        String address = STUDY + "/app/stu/exam/semester/list?locale=zh&year=" +
            URLEncoder.encode(term[0], "UTF-8") + "&semester=" +
            URLEncoder.encode(term[1], "UTF-8");
        JSONObject result = jsonRequest(address, STUDY + "/app/ui/exam", null);
        if (result == null || result.optJSONObject("data") == null) {
            if (result != null) studyDiagnostic = "HTTP 200 JSON 格式变化";
            return null;
        }
        return result;
    }

    private JSONObject requestRegistrarExams() throws Exception {
        if (SchoolWebSession.cookie(JIAOWU + "/kwgl/kscx_cxXsksxxIndex.html").isEmpty()){
            registrarDiagnostic="缺少 /kwgl 会话 Cookie";
            return null;
        }
        String[] yearSem = term();
        int startYear = Integer.parseInt(yearSem[0].substring(0,4));
        String xqm = "1".equals(yearSem[1]) ? "3" :
            "2".equals(yearSem[1]) ? "12" : "16";
        // The registrar requires its complete exam-query form. Omitting
        // these fields can yield a 200 page with no useful exam JSON.
        String form = "xnm=" + URLEncoder.encode(String.valueOf(startYear),"UTF-8") +
            "&xqm=" + URLEncoder.encode(xqm,"UTF-8") +
            "&ksmcdmb_id=&kch=&kc=&ksrq=&kkbm_id=&_search=false&time=5" +
            "&queryModel.showCount=200&queryModel.currentPage=1" +
            "&queryModel.sortName=&queryModel.sortOrder=asc";
        JSONObject result = jsonRequest(
            JIAOWU + "/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105",
            JIAOWU + "/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105&layout=default", form);
        if (result == null || result.optJSONArray("items") == null){
            if(result!=null)registrarDiagnostic="HTTP 200 JSON 格式变化";
            return null;
        }
        return result;
    }

    private static String iso(String day, String time) {
        if (!day.matches("20[0-9]{2}-[0-9]{2}-[0-9]{2}")) return "";
        String part = time == null ? "" : time.trim();
        if (part.matches("[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?")) {
            String[] values = part.split(":");
            String hour = String.format(Locale.ROOT,"%02d",Integer.parseInt(values[0]));
            return day + "T" + hour + ":" + values[1] +
                (values.length > 2 ? ":" + values[2] : ":00") + "+08:00";
        }
        return day;
    }

    private static JSArray parseStudy(JSONObject result) {
        JSArray items = new JSArray();
        JSONObject data = result.optJSONObject("data");
        if (data == null) return items;
        java.util.Iterator<String> fields = data.keys();
        int limit = 0;
        while (fields.hasNext() && limit < 500) {
            String category = fields.next();
            JSONArray exams = data.optJSONArray(category);
            if (exams == null) continue;
            for (int i=0; i<exams.length() && limit<500; i++) {
                JSONObject raw = exams.optJSONObject(i);
                if (raw == null) continue;
                String title = raw.optString("name","").trim();
                String day = raw.optString("day","").trim();
                String start = iso(day,raw.optString("startTime",""));
                if (title.isEmpty() || start.isEmpty()) continue;
                String end = iso(day,raw.optString("endTime",""));
                String examType = raw.optString("examType",category);
                JSObject item = new JSObject();
                item.put("id","exam:study:"+day+":"+raw.optString("semester","")+":"+title+":"+start);
                item.put("title",title);
                item.put("courseName",title);
                item.put("location",raw.optString("address","").trim());
                item.put("startTime",start);
                item.put("endTime",end.isEmpty()?start:end);
                item.put("type","exam");
                item.put("examType",examType);
                items.put(item);
                limit++;
            }
        }
        return items;
    }

    private static JSArray parseRegistrar(JSONObject result) {
        JSArray items = new JSArray();
        JSONArray list = result.optJSONArray("items");
        if (list == null) return items;
        Pattern pattern = Pattern.compile("(20[0-9]{2}-[0-9]{2}-[0-9]{2})[^0-9]*" +
            "([0-9]{1,2}:[0-9]{2})\\s*[-~至到]\\s*([0-9]{1,2}:[0-9]{2})");
        for (int i=0;i<list.length() && items.length()<500;i++) {
            JSONObject raw = list.optJSONObject(i);
            if (raw == null) continue;
            String name = raw.optString("kcmc","").trim();
            String time = raw.optString("kssj","");
            if (name.isEmpty()) continue;
            Matcher match = pattern.matcher(time);
            if (!match.find()) continue;
            String start = iso(match.group(1),match.group(2));
            String end = iso(match.group(1),match.group(3));
            String location = raw.optString("cdmc","").trim();
            String campus = raw.optString("cdxqmc","").trim();
            if (!campus.isEmpty() && !location.contains(campus))
                location += " (" + campus + ")";
            JSObject item = new JSObject();
            item.put("id","exam:jiaowu:"+start+":"+name);
            item.put("title",name);
            item.put("courseName",name);
            item.put("location",location.trim());
            item.put("startTime",start);
            item.put("endTime",end);
            item.put("type","exam");
            item.put("examType",raw.optString("ksmc","考试"));
            items.put(item);
        }
        return items;
    }
}
