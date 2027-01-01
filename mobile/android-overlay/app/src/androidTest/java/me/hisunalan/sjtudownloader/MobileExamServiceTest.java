package me.hisunalan.sjtudownloader;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class MobileExamServiceTest {
    @Test public void termMappingMatchesDesktopSjtuCalendar() {
        assertArrayEquals(new String[]{"2026-2027", "1"}, MobileExamService.termFor(2026, 9));
        assertArrayEquals(new String[]{"2026-2027", "1"}, MobileExamService.termFor(2026, 12));
        assertArrayEquals(new String[]{"2026-2027", "1"}, MobileExamService.termFor(2027, 1));
        assertArrayEquals(new String[]{"2026-2027", "2"}, MobileExamService.termFor(2027, 2));
        assertArrayEquals(new String[]{"2026-2027", "2"}, MobileExamService.termFor(2027, 6));
        assertArrayEquals(new String[]{"2026-2027", "3"}, MobileExamService.termFor(2027, 7));
        assertArrayEquals(new String[]{"2026-2027", "3"}, MobileExamService.termFor(2027, 8));
    }

    @Test public void dedupeExamsMergesCrossSourceEntriesAndPreservesMetadata() {
        JSObject study = new JSObject();
        study.put("id", "exam:study:1");
        study.put("title", "大学物理");
        study.put("courseName", "大学物理");
        study.put("startTime", "2027-01-08T13:10:00+08:00");
        study.put("endTime", "2027-01-08T15:10:00+08:00");
        study.put("location", "");
        study.put("examType", "期末考试");
        study.put("type", "exam");

        JSObject jiaowu = new JSObject();
        jiaowu.put("id", "exam:jiaowu:1");
        jiaowu.put("title", "[考试] 大学物理（期末）");
        jiaowu.put("courseName", "");
        jiaowu.put("startTime", "2027-01-08T13:10:00+08:00");
        jiaowu.put("endTime", "2027-01-08T15:10:00+08:00");
        jiaowu.put("location", "东下院 115");
        jiaowu.put("examType", "");
        jiaowu.put("type", "exam");

        JSArray studyArr = new JSArray();
        studyArr.put(study);
        JSArray jiaowuArr = new JSArray();
        jiaowuArr.put(jiaowu);

        JSArray merged = MobileExamService.dedupeExams(studyArr, jiaowuArr);
        assertEquals(1, merged.length());
        assertEquals("东下院 115", merged.optJSONObject(0).optString("location"));
        assertEquals("期末考试", merged.optJSONObject(0).optString("examType"));
    }
}
