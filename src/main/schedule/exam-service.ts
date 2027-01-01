import type Electron from 'electron'
import type { ScheduleEvent } from '../../shared/types'
import { safeFetch } from '../canvas/safe-fetch'
import {
  ensureJiaowuLoggedIn,
  parseJiaowuExams,
  JIAOWU_BASE,
  JIAOWU_EXAM_URL
} from './jiaowu-adapter'
import {
  ensureStudyAtSjtuLoggedIn,
  parseStudyAtSjtuExams,
  STUDY_BASE,
  STUDY_EXAM_URL,
  STUDY_REFERER,
  STUDY_CALENDAR_INFO_URL
} from './study-adapter'

const EXAM_CACHE_TTL_MS = 5 * 60 * 1000
const MAX_EXAM_CACHE_ENTRIES = 24
const _examCacheByKey = new Map<string, { events: ScheduleEvent[]; time: number }>()
const _inflightExamByKey = new Map<string, Promise<ScheduleEvent[]>>()
let _examCacheEpoch = 0

function pruneExamCache(now: number): void {
  for (const [k, v] of _examCacheByKey) {
    if (now - v.time >= EXAM_CACHE_TTL_MS) _examCacheByKey.delete(k)
  }
  while (_examCacheByKey.size >= MAX_EXAM_CACHE_ENTRIES) {
    const oldestKey = _examCacheByKey.keys().next().value
    if (oldestKey === undefined) break
    _examCacheByKey.delete(oldestKey)
  }
}

/** 清除考试日程内存缓存（递增 epoch 防止已失效的在途请求写回陈旧数据，P2-14） */
export function invalidateExamEventsCache(): void {
  _examCacheEpoch++
  _examCacheByKey.clear()
  _inflightExamByKey.clear()
}

/** 将传入的学年/学期参数归一化为学在交大与正方教务通用参数 */
export function normalizeExamTermParams(
  year?: string,
  semester?: string
): { studyYear?: string; studySem?: '1' | '2' | '3'; jwXnm?: string; jwXqm?: '3' | '12' | '16' } {
  let studyYear: string | undefined
  let jwXnm: string | undefined
  if (year) {
    const trimmed = String(year).trim()
    const rangeMatch = trimmed.match(/^(\d{4})-(\d{4})$/)
    const singleMatch = trimmed.match(/^(\d{4})$/)
    if (rangeMatch) {
      studyYear = `${rangeMatch[1]}-${rangeMatch[2]}`
      jwXnm = rangeMatch[1]
    } else if (singleMatch) {
      const y = Number(singleMatch[1])
      studyYear = `${y}-${y + 1}`
      jwXnm = String(y)
    }
  }

  let studySem: '1' | '2' | '3' | undefined
  let jwXqm: '3' | '12' | '16' | undefined
  if (semester) {
    const s = String(semester).trim()
    if (s === '1' || s === '3') {
      studySem = '1'
      jwXqm = '3'
    } else if (s === '2' || s === '12') {
      studySem = '2'
      jwXqm = '12'
    } else if (s === '3' || s === '16') {
      // 注：仅 '16' 无歧义；学在交大夏季学期也是 '3'，而在教务中 '3' 代表秋季。若传入学年区间 YYYY-YYYY 优先按学在交大语义处理，仅在显式 xqm='16' 时视作夏季。
      studySem = '1'
      jwXqm = '3'
    }
  }

  // 处理学在交大 '3'（夏季）与正方教务 '3'（秋季）的歧义：
  // 只有当 caller 传 '16' 时一定是夏季；若 caller 传 'YYYY-YYYY' + '3' 时一定是学在交大夏季；若传 'YYYY' + '3' 时是正方教务秋季。
  if (semester) {
    const s = String(semester).trim()
    if (s === '16') {
      studySem = '3'
      jwXqm = '16'
    } else if (s === '3' && year && /^\d{4}-\d{4}$/.test(String(year).trim())) {
      studySem = '3'
      jwXqm = '16'
    }
  }

  return { studyYear, studySem, jwXnm, jwXqm }
}

/** 为考试事件标注与其时段重叠的日常排课，每次重算先清旧标记防止残留（P2-14） */
export function tagExamCourseConflicts(examEvents: ScheduleEvent[], courseEvents: ScheduleEvent[]): void {
  for (const exam of examEvents) {
    exam.conflictCourseTitle = undefined
    if (!exam.startTime || !exam.endTime) continue
    const examStart = new Date(exam.startTime.replace(/-/g, '/')).getTime()
    const examEnd = new Date(exam.endTime.replace(/-/g, '/')).getTime()
    if (isNaN(examStart) || isNaN(examEnd)) continue

    const conflicting = courseEvents.find(c => {
      if (c.type !== 'course' || !c.startTime || !c.endTime) return false
      const cStart = new Date(c.startTime.replace(/-/g, '/')).getTime()
      const cEnd = new Date(c.endTime.replace(/-/g, '/')).getTime()
      if (isNaN(cStart) || isNaN(cEnd)) return false
      // 时段重叠判定：examStart < cEnd && examEnd > cStart
      return examStart < cEnd && examEnd > cStart
    })

    if (conflicting) {
      exam.conflictCourseTitle = conflicting.courseName || conflicting.title
    }
  }
}

export function buildExamDedupeKey(ev: Pick<ScheduleEvent, 'courseName' | 'title' | 'startTime'>): string {
  const name = String(ev.courseName || ev.title || '')
    .replace(/^\[考试\]\s*/, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim()
    .toLowerCase()
  const day = String(ev.startTime || '').slice(0, 10)
  const hhmm = String(ev.startTime || '').slice(11, 16)
  return `${name}|${day}|${hhmm}`
}

export function dedupeExamEvents(events: ScheduleEvent[]): ScheduleEvent[] {
  const seen = new Set<string>()
  const out: ScheduleEvent[] = []
  for (const ev of events) {
    const key = buildExamDedupeKey(ev)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ev)
  }
  return out.sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))
}

export async function fetchExamEvents(
  ses: Electron.Session,
  year?: string,
  semester?: string,
  force = false
): Promise<ScheduleEvent[]> {
  const now = Date.now()
  const reqKey = `${year || ''}|${semester || ''}`
  const cached = _examCacheByKey.get(reqKey)
  if (!force && cached && now - cached.time < 5 * 60 * 1000) {
    return cached.events.map(e => ({ ...e }))
  }
  const existing = !force ? _inflightExamByKey.get(reqKey) : undefined
  if (existing) {
    const res = await existing
    return res.map(e => ({ ...e }))
  }

  const epoch = _examCacheEpoch
  let job: Promise<ScheduleEvent[]> | null = null
  job = (async () => {
    try {
      const res = await doFetchExamEvents(ses, year, semester)
      if (epoch === _examCacheEpoch) {
        const ts = Date.now()
        pruneExamCache(ts)
        _examCacheByKey.set(reqKey, { events: res, time: ts })
      }
      return res
    } finally {
      if (_inflightExamByKey.get(reqKey) === job) {
        _inflightExamByKey.delete(reqKey)
      }
    }
  })()
  _inflightExamByKey.set(reqKey, job)

  const res = await job
  return res.map(e => ({ ...e }))
}

/** 批量查询多个学期的考试安排（有界并发 3，去重避免主备源双份） */
export async function fetchExamEventsForTerms(
  ses: Electron.Session,
  terms: Array<{ xnm: string; xqm: '3' | '12' | '16' }>,
  force = false
): Promise<{ events: ScheduleEvent[]; partial: boolean }> {
  if (!Array.isArray(terms) || terms.length === 0) {
    return { events: [], partial: false }
  }
  const CONCURRENCY = 3
  let cursor = 0
  let partial = false
  const collected: ScheduleEvent[] = []

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, terms.length) }, async () => {
      while (cursor < terms.length) {
        const term = terms[cursor++]
        try {
          const list = await fetchExamEvents(ses, term.xnm, term.xqm, force)
          collected.push(...list)
        } catch {
          partial = true
        }
      }
    })
  )

  return { events: dedupeExamEvents(collected), partial }
}

const STUDY_CALENDAR_INFO_TIMEOUT_MS = 6_000
const EXAM_API_TIMEOUT_MS = 8_000
const EXAM_HEDGE_DELAY_MS = 3_000
const EXAM_HEDGE_JOIN_WAIT_MS = 1_500

async function fetchStudyExamSource(
  ses: Electron.Session,
  norm: ReturnType<typeof normalizeExamTermParams>
): Promise<ScheduleEvent[]> {
  try {
    const studyOk = await ensureStudyAtSjtuLoggedIn(ses)
    if (!studyOk) return []

    let targetYear = norm.studyYear
    let targetSem: string | undefined = norm.studySem

    if (!targetYear || !targetSem) {
      try {
        const calInfoResp = await safeFetch(
          ses,
          STUDY_CALENDAR_INFO_URL,
          {
            method: 'GET',
            headers: { Accept: 'application/json', Referer: STUDY_REFERER }
          },
          1,
          STUDY_CALENDAR_INFO_TIMEOUT_MS
        )
        if (calInfoResp.ok) {
          const calJson = (await calInfoResp.json()) as { data?: { year?: string; semester?: string } }
          if (!targetYear && calJson?.data?.year) targetYear = calJson.data.year
          if (!targetSem && calJson?.data?.semester) targetSem = calJson.data.semester
        }
      } catch { /* ignore */ }
    }

    // 若未探明学期，根据当前自然月份推算春/秋/夏学期
    if (!targetYear || !targetSem) {
      const now = new Date()
      const y = now.getFullYear()
      const m = now.getMonth() + 1
      if (m >= 2 && m <= 6) {
        targetYear = `${y - 1}-${y}`
        targetSem = '2'
      } else if (m >= 7 && m <= 8) {
        targetYear = `${y - 1}-${y}`
        targetSem = '3'
      } else if (m === 1) {
        targetYear = `${y - 1}-${y}`
        targetSem = '1'
      } else {
        targetYear = `${y}-${y + 1}`
        targetSem = '1'
      }
    }

    const examListUrl = `${STUDY_EXAM_URL}?locale=zh&year=${encodeURIComponent(targetYear)}&semester=${encodeURIComponent(targetSem)}`
    const resp = await safeFetch(
      ses,
      examListUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Referer: `${STUDY_BASE}/app/ui/exam`
        }
      },
      1,
      EXAM_API_TIMEOUT_MS
    )

    if (resp.ok) {
      const json = await resp.json()
      const parsed = parseStudyAtSjtuExams(json)
      if (parsed.length > 0) {
        console.log(`[schedule] 从学在交大成功获取 ${parsed.length} 门考试安排 (${targetYear}-${targetSem})`)
        return parsed
      }
    }
  } catch (err) {
    console.warn('[schedule] 从学在交大拉取考试信息异常，启用正方教务系统备源:', err)
  }
  return []
}

async function fetchJiaowuExamSource(
  ses: Electron.Session,
  norm: ReturnType<typeof normalizeExamTermParams>
): Promise<ScheduleEvent[]> {
  try {
    const jwOk = await ensureJiaowuLoggedIn(ses)
    if (!jwOk) return []

    let xnm = norm.jwXnm
    let xqm: string | undefined = norm.jwXqm
    if (!xnm || !xqm) {
      const now = new Date()
      const y = now.getFullYear()
      const m = now.getMonth() + 1
      if (!xnm) xnm = m >= 9 ? String(y) : String(y - 1)
      if (!xqm) {
        if (m >= 2 && m <= 6) xqm = '12'
        else if (m >= 7 && m <= 8) xqm = '16'
        else xqm = '3'
      }
    }

    const postBody = new URLSearchParams()
    postBody.append('xnm', xnm)
    postBody.append('xqm', xqm)
    postBody.append('queryModel.showCount', '50')
    postBody.append('queryModel.currentPage', '1')

    const jwResp = await safeFetch(
      ses,
      JIAOWU_EXAM_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          'Referer': `${JIAOWU_BASE}/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105&layout=default`
        },
        body: postBody.toString()
      },
      1,
      EXAM_API_TIMEOUT_MS
    )

    if (jwResp.ok) {
      const jwJson = await jwResp.json()
      const parsed = parseJiaowuExams(jwJson)
      console.log(`[schedule] 从正方教务系统获取 ${parsed.length} 门考试安排 (${xnm}-${xqm})`)
      return parsed
    }
  } catch (err) {
    console.warn('[schedule] 从教务信息服务网拉取考试信息失败:', err)
  }
  return []
}

async function doFetchExamEvents(
  ses: Electron.Session,
  year?: string,
  semester?: string,
  hedgeDelayMs = EXAM_HEDGE_DELAY_MS
): Promise<ScheduleEvent[]> {
  const norm = normalizeExamTermParams(year, semester)

  let studySettled = false
  let studyEvents: ScheduleEvent[] = []
  const studyPromise = fetchStudyExamSource(ses, norm).then(list => {
    studySettled = true
    studyEvents = list
    return list
  })

  // 等待主源最多 hedgeDelayMs（3 秒）：主源快速返回且有数据时直接命中，否则启动正方教务并行对冲
  let hedgeTimer: ReturnType<typeof setTimeout> | null = null
  const raceOutcome = await Promise.race([
    studyPromise.then(list => ({ kind: 'study' as const, list })),
    new Promise<{ kind: 'hedge' }>(resolve => {
      hedgeTimer = setTimeout(() => resolve({ kind: 'hedge' }), hedgeDelayMs)
    })
  ]).finally(() => {
    if (hedgeTimer) clearTimeout(hedgeTimer)
  })

  if (raceOutcome.kind === 'study') {
    if (raceOutcome.list.length > 0) return raceOutcome.list
    return fetchJiaowuExamSource(ses, norm)
  }

  console.log(`[schedule] 学在交大考试响应超过 ${hedgeDelayMs}ms，并行触发正方教务兜底…`)
  const jwPromise = fetchJiaowuExamSource(ses, norm)

  // 若正方教务先返回有效结果而学在交大仍在悬挂，额外宽容等待 1.5s 尝试合并去重，超时即先交付教务结果
  const jwEvents = await jwPromise
  if (!studySettled && jwEvents.length > 0) {
    let joinTimer: ReturnType<typeof setTimeout> | null = null
    await Promise.race([
      studyPromise,
      new Promise<void>(resolve => {
        joinTimer = setTimeout(() => resolve(), EXAM_HEDGE_JOIN_WAIT_MS)
      })
    ]).finally(() => {
      if (joinTimer) clearTimeout(joinTimer)
    })
  } else if (!studySettled) {
    await studyPromise
  }

  if (studyEvents.length > 0 && jwEvents.length > 0) {
    return dedupeExamEvents([...studyEvents, ...jwEvents])
  }
  return studyEvents.length > 0 ? studyEvents : jwEvents
}
