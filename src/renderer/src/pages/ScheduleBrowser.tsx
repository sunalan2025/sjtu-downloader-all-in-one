import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useAppStore } from '../store/app'
import { isAuthSessionError } from '@shared/utils'
import { useRelogin } from '../hooks/useSharedBrowserHooks'
import { Spinner } from '../components/Spinner'
import type {
  ScheduleEvent,
  ScheduleWeek,
  IcsExportOptions,
  JiaowuCourseItem,
  JiaowuScheduleResult,
  JournalExportOptions
} from '@shared/types'

export * from './schedule/schedule-types'
export * from './schedule/schedule-helpers'

import type { SemesterCourseDetail } from './schedule/schedule-types'
import {
  getEventDateStr,
  formatEventTime,
  buildScheduleEventSearchText,
  matchesMultiTermQuery
} from './schedule/schedule-helpers'

export { LockDeadlineBadge, AssignmentStatusBadge } from './schedule/components/ScheduleBadges'
import { ScheduleExportModal } from './schedule/components/ScheduleExportModal'
import { CourseDetailModal } from './schedule/components/CourseDetailModal'
import { CourseHoverPopover } from './schedule/components/CourseHoverPopover'
import { ScheduleHeaderBar } from './schedule/components/ScheduleHeaderBar'
import { WeekScheduleView } from './schedule/components/WeekScheduleView'
import { SemesterScheduleView } from './schedule/components/SemesterScheduleView'
import { TodoBoardView } from './schedule/components/TodoBoardView'
import { JournalBoardView } from './schedule/components/JournalBoardView'
import { QuickAddTodoFab } from './schedule/components/QuickAddTodoFab'
import { hasJournalContent } from '@shared/planner-utils'
import { getTodayLocalDateKey } from './schedule/calendar-utils'
import { buildMergedTodoItems, getUrgentTodoCount } from './schedule/todo-utils'
import { useScheduleWeekGrid, useScheduleSemesterGrid } from './schedule/useScheduleGridData'

export function ScheduleBrowser() {
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [events, setEvents] = useState<ScheduleEvent[]>([])
  const [weeks, setWeeks] = useState<ScheduleWeek[]>([])
  const [currentWeek, setCurrentWeek] = useState<string>('')
  const [selectedWeekKey, setSelectedWeekKey] = useState<string>('')
  const [semesterTitle, setSemesterTitle] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [scheduleRefreshNonce, setScheduleRefreshNonce] = useState(0)
  const handleRelogin = useRelogin()

  // 学期选择器状态：'current' 为实时交我办+Canvas，其余如 '2026_3' 为教务系统历年课表（已持久化）
  const selectedSemesterKey = useAppStore(s => s.scheduleSelectedSemesterKey)
  const setSelectedSemesterKey = useAppStore(s => s.setScheduleSelectedSemesterKey)
  const [jiaowuCache, setJiaowuCache] = useState<Record<string, JiaowuScheduleResult>>({})
  const [jiaowuLoading, setJiaowuLoading] = useState(false)
  const [selectedJiaowuWeek, setSelectedJiaowuWeek] = useState<number>(5)
  const [enrollmentYear, setEnrollmentYear] = useState<number>(2025)

  // 视图模式：'week' (周视图) | 'semester' (学期总览)（已持久化）
  const viewMode = useAppStore(s => s.scheduleViewMode)
  const setViewMode = useAppStore(s => s.setScheduleViewMode)
  const expandNoonSlot = useAppStore(s => s.scheduleExpandNoonSlot)
  const setExpandNoonSlot = useAppStore(s => s.setScheduleExpandNoonSlot)
  const setScheduleEventsCache = useAppStore(s => s.setScheduleEventsCache)
  const manualTodos = useAppStore(s => s.manualTodos)
  const todoCompletedIds = useAppStore(s => s.todoCompletedIds)
  const journalByDate = useAppStore(s => s.journalByDate)
  const lastJournalCloudSyncAt = useAppStore(s => s.lastJournalCloudSyncAt)
  const selectedScheduleDate = useAppStore(s => s.selectedScheduleDate)
  const setSelectedScheduleDate = useAppStore(s => s.setSelectedScheduleDate)
  const applyPlannerSnapshot = useAppStore(s => s.applyPlannerSnapshot)
  const cloudDestRoot = useAppStore(s => s.cloudDestRoot)
  const pendingJumpTarget = useAppStore(s => s.pendingJumpTarget)
  const setPendingJumpTarget = useAppStore(s => s.setPendingJumpTarget)
  const activeTab = useAppStore(s => s.activeTab)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setGlobalSearchQuery = useAppStore(s => s.setGlobalSearchQuery)

  const pendingTodoCount = useMemo(
    () => getUrgentTodoCount(buildMergedTodoItems(events, manualTodos, todoCompletedIds), 48),
    [events, manualTodos, todoCompletedIds]
  )

  const journalCount = useMemo(
    () => Object.values(journalByDate).filter(e => hasJournalContent(e)).length,
    [journalByDate]
  )

  useEffect(() => {
    if (pendingJumpTarget?.tab === 'schedule') {
      if (pendingJumpTarget.scheduleViewMode) {
        setViewMode(pendingJumpTarget.scheduleViewMode)
      }
      if (pendingJumpTarget.scheduleOverviewTab) {
        setOverviewTab(pendingJumpTarget.scheduleOverviewTab)
      }
      if (pendingJumpTarget.selectedDate) {
        setSelectedScheduleDate(pendingJumpTarget.selectedDate)
      }
      if (pendingJumpTarget.query) {
        setGlobalSearchQuery(pendingJumpTarget.query)
      }
      setPendingJumpTarget(null)
    }
  }, [pendingJumpTarget, setViewMode, setSelectedScheduleDate, setGlobalSearchQuery, setPendingJumpTarget])

  // 学期总览子标签：'courses' (按课程聚合) | 'activities' (讲座与活动) | 'assignments' (作业时间轴)
  const [overviewTab, setOverviewTab] = useState<'courses' | 'activities' | 'assignments'>('courses')
  // 学期总览课程子视图：'grid' (全景作息网格，默认直观展示) | 'cards' (课程清单卡片)
  const [overviewCourseView, setOverviewCourseView] = useState<'grid' | 'cards'>('grid')
  const [selectedCourseForModal, setSelectedCourseForModal] = useState<SemesterCourseDetail | null>(null)
  const [expandSemesterNoonSlot, setExpandSemesterNoonSlot] = useState<boolean>(false)
  const searchQuery = activeTab === 'schedule' ? globalSearchQuery : ''
  const [expandedCourseNames, setExpandedCourseNames] = useState<Set<string>>(new Set())

  // Apple 风格悬浮卡片 (Hover Popover)
  const [hoveredCourseItem, setHoveredCourseItem] = useState<{
    item: ScheduleEvent
    rect: DOMRect
  } | null>(null)
  const hoverTimerRef = useRef<NodeJS.Timeout | null>(null)

  const handleCardMouseEnter = useCallback((item: ScheduleEvent, e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = setTimeout(() => {
      setHoveredCourseItem({ item, rect })
    }, 150)
  }, [])

  const handleCardMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setHoveredCourseItem(null)
  }, [])

  // 导出设置与状态
  const [includeCourses, setIncludeCourses] = useState(true)
  const [includeActivities, setIncludeActivities] = useState(true)
  const [includeDdl, setIncludeDdl] = useState(true)
  const [includeExams, setIncludeExams] = useState(true)
  const [includePersonalTodos, setIncludePersonalTodos] = useState(true)
  const [includeJournalSummary, setIncludeJournalSummary] = useState(false)
  const [alarmMinutesBefore, setAlarmMinutesBefore] = useState(20)
  const [alarmDdlHoursBefore, setAlarmDdlHoursBefore] = useState(24)
  const [exporting, setExporting] = useState(false)
  const [exportedPath, setExportedPath] = useState<string | null>(null)
  const [exportCount, setExportCount] = useState<number>(0)
  const [showExportModal, setShowExportModal] = useState(false)

  // 加载当前学期（交我办 + Canvas）
  const loadSchedule = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true)
      setScheduleRefreshNonce(n => n + 1)
    } else {
      setLoading(true)
    }
    setError(null)
    try {
      const res = await window.api.schedule.fetchEvents()
      if (!res.ok) {
        if (res.error === 'NEED_LOGIN') {
          setError('jAccount 登录已过期，请重新登录后再同步课表')
        } else {
          setError(res.error || '拉取课表数据失败')
        }
      } else {
        const fetched = res.events || []
        setEvents(fetched)
        setScheduleEventsCache(fetched)
        const rawWeeks = res.weeks || []
        setWeeks(rawWeeks)
        if (res.semesterTitle) setSemesterTitle(res.semesterTitle)

        // 默认定位当前周
        const cWeek = res.currentWeek
        if (cWeek) {
          setCurrentWeek(cWeek)
          const matched =
            rawWeeks.find(w => w.week === cWeek && (!res.semesterTitle || w.title === res.semesterTitle)) ||
            rawWeeks.find(w => w.week === cWeek) ||
            rawWeeks[0]
          if (matched) {
            setSelectedWeekKey(`${matched.title || ''}_${matched.week}`)
          }
          // 同步提取数字供教务周次参考
          const numMatch = cWeek.match(/\d+/)
          if (numMatch) {
            setSelectedJiaowuWeek(parseInt(numMatch[0], 10))
          }
        } else if (rawWeeks.length > 0) {
          setSelectedWeekKey(`${rawWeeks[0].title || ''}_${rawWeeks[0].week}`)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '拉取课表数据失败')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [setScheduleEventsCache])

  // 加载教务系统历年课表
  const loadJiaowuSemester = useCallback(
    async (key: string, force = false) => {
      if (!force && jiaowuCache[key]) {
        return
      }
      const [xnm, xqm] = key.split('_')
      if (!xnm || !xqm) return

      setJiaowuLoading(true)
      setError(null)
      try {
        const res = await window.api.schedule.fetchJiaowu(xnm, xqm)
        if (!res.ok) {
          if (res.error === 'NEED_LOGIN') {
            setError('jAccount 登录已过期，请重新登录后查询教务课表')
          } else {
            setError(res.error || '查询历年课表失败')
          }
        } else {
          setJiaowuCache(prev => ({ ...prev, [key]: res }))
          if (res.studentGrade) {
            const y = parseInt(res.studentGrade, 10)
            if (!isNaN(y) && y >= 2000 && y <= 2035) {
              setEnrollmentYear(y)
            }
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '查询历年课表失败')
      } finally {
        setJiaowuLoading(false)
      }
    },
    [jiaowuCache]
  )

  const loadJiaowuSemesterRef = useRef(loadJiaowuSemester)
  loadJiaowuSemesterRef.current = loadJiaowuSemester
  const initialSemesterKeyRef = useRef(selectedSemesterKey)

  useEffect(() => {
    void loadSchedule()
    const initialKey = initialSemesterKeyRef.current
    if (initialKey && initialKey !== 'current') {
      void loadJiaowuSemesterRef.current(initialKey)
      return
    }
    // 静默预提取学籍与教务当前学期课表（不打扰主视图错误状态）
    window.api.schedule
      .fetchJiaowu('2026', '3')
      .then(res => {
        if (res && res.ok) {
          setJiaowuCache(prev => ({ ...prev, '2026_3': res }))
          if (res.studentGrade) {
            const y = parseInt(res.studentGrade, 10)
            if (!isNaN(y) && y >= 2000 && y <= 2035) {
              setEnrollmentYear(y)
            }
          }
        }
      })
      .catch(() => {})
  }, [loadSchedule])

  // 监听教务系统返回的学籍信息自动提取入学年份 (例如 "2025")
  useEffect(() => {
    for (const res of Object.values(jiaowuCache)) {
      if (res.studentGrade) {
        const y = parseInt(res.studentGrade, 10)
        if (!isNaN(y) && y >= 2000 && y <= 2035) {
          setEnrollmentYear(y)
          break
        }
      }
    }
  }, [jiaowuCache])

  // 监听 Esc 键关闭课程详情弹窗与悬浮卡片
  useEffect(() => {
    if (activeTab !== 'schedule' || (!selectedCourseForModal && !hoveredCourseItem)) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCourseForModal(null)
        handleCardMouseLeave()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeTab, selectedCourseForModal, hoveredCourseItem, handleCardMouseLeave])


  // 根据入学年份（如 2025 级）动态生成学期列表，只展示入学以来的学期，彻底隐藏入学前的空学期
  const dynamicJiaowuSemesters = useMemo(() => {
    const currentXnm = 2026
    const list: Array<{ key: string; label: string }> = []
    for (let y = currentXnm; y >= enrollmentYear; y--) {
      if (y === currentXnm) {
        list.push({ key: `${y}_3`, label: `${y}-${y + 1} 秋季学期` })
      } else {
        list.push({ key: `${y}_16`, label: `${y}-${y + 1} 夏季小学期` })
        list.push({ key: `${y}_12`, label: `${y}-${y + 1} 春季学期` })
        list.push({
          key: `${y}_3`,
          label: `${y}-${y + 1} 秋季学期`
        })
      }
    }
    return list
  }, [enrollmentYear])

  const handleSemesterChange = (key: string) => {
    setSelectedSemesterKey(key)
    if (key !== 'current') {
      void loadJiaowuSemester(key)
    }
  }

  const isCurrentMode = selectedSemesterKey === 'current'
  const currentJiaowuResult = !isCurrentMode ? jiaowuCache[selectedSemesterKey] : null

  // 四大类事件分流（当前学期模式）
  const courseEvents = useMemo(() => events.filter(e => e.type === 'course'), [events])
  const activityEvents = useMemo(() => events.filter(e => e.type === 'activity'), [events])
  const ddlEvents = useMemo(() => events.filter(e => e.type === 'assignment_ddl'), [events])
  const examEvents = useMemo(() => events.filter(e => e.type === 'exam'), [events])

  const uniqueCourseNames = useMemo(() => {
    const set = new Set<string>()
    for (const e of courseEvents) {
      if (e.title) set.add(e.title)
    }
    return Array.from(set)
  }, [courseEvents])

  // 周次分组：正式学期周次 vs 假期周次
  const { regularTermWeeks, breakWeeks } = useMemo(() => {
    const regular: ScheduleWeek[] = []
    const breaks: ScheduleWeek[] = []
    for (const w of weeks) {
      if (w.title && (w.title.includes('寒假') || w.title.includes('暑假'))) {
        breaks.push(w)
      } else {
        regular.push(w)
      }
    }
    return { regularTermWeeks: regular, breakWeeks: breaks }
  }, [weeks])

  // 当前选中的周次对象
  const selectedWeekObj = useMemo(() => {
    if (weeks.length === 0) return null
    if (!selectedWeekKey) return weeks[0]
    return weeks.find(w => `${w.title || ''}_${w.week}` === selectedWeekKey) || weeks[0]
  }, [selectedWeekKey, weeks])

  const selectedWeekIndex = useMemo(() => {
    if (!selectedWeekObj || weeks.length === 0) return -1
    return weeks.findIndex(
      w => `${w.title || ''}_${w.week}` === `${selectedWeekObj.title || ''}_${selectedWeekObj.week}`
    )
  }, [selectedWeekObj, weeks])

  // 周视图 7 天列数据构建
  const weekDays = useMemo(() => {
    let baseMonday: Date
    if (isCurrentMode && selectedWeekObj?.startTime) {
      baseMonday = new Date(selectedWeekObj.startTime.replace(/-/g, '/'))
    } else {
      const now = new Date()
      const day = (now.getDay() + 6) % 7 // Monday = 0
      baseMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day, 0, 0, 0)
    }

    const todayStr = getTodayLocalDateKey()
    const dayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
    const pad = (n: number) => String(n).padStart(2, '0')

    return dayNames.map((name, i) => {
      const cur = new Date(baseMonday.getTime() + i * 86400000)
      const dateStr = `${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}`
      return {
        dayIndex: i, // 0..6 (周一至周日)
        dayLabel: name,
        dateStr,
        displayDate: `${cur.getMonth() + 1}月${cur.getDate()}日`,
        shortDate: `${cur.getMonth() + 1}/${cur.getDate()}`,
        isToday: dateStr === todayStr
      }
    })
  }, [isCurrentMode, selectedWeekObj])

  // 默认全量展示（已移除图层过滤）
  const { dayClusters, dayTopEvents, hasAnyTopEvents, occupiedSlots, hasNoonEvents } =
    useScheduleWeekGrid(
      isCurrentMode,
      events,
      weekDays,
      currentJiaowuResult,
      selectedJiaowuWeek
    )

  // 教务系统学期总览数据提取
  const jiaowuOverview = useMemo(() => {
    if (!currentJiaowuResult?.courses) return null
    const map = new Map<string, JiaowuCourseItem[]>()
    for (const c of currentJiaowuResult.courses) {
      if (!map.has(c.kcmc)) {
        map.set(c.kcmc, [])
      }
      map.get(c.kcmc)!.push(c)
    }

    const uniqueCourses = Array.from(map.entries()).map(([name, items]) => {
      const first = items[0]
      const teachers = Array.from(new Set(items.map(i => i.xm).filter(Boolean))).join(', ')
      const locations = Array.from(new Set(items.map(i => i.cdmc).filter(Boolean))).join(', ')
      const periodAndWeeks = items.map(i => `${i.xqjmc} ${i.jc} (${i.zcd})`).join('; ')
      return {
        name,
        kch: first.kch,
        xf: first.xf,
        kcbj: first.kcbj,
        kclbmc: first.kclbmc,
        jxbmc: first.jxbmc,
        teachers,
        locations,
        periodAndWeeks,
        items
      }
    })

    const totalCredits = uniqueCourses.reduce((sum, c) => sum + (parseFloat(c.xf || '0') || 0), 0)
    const uniqueTeachers = Array.from(
      new Set(currentJiaowuResult.courses.map(c => c.xm).filter(Boolean))
    )

    return { uniqueCourses, totalCredits, uniqueTeachers }
  }, [currentJiaowuResult])

  // 当前学期按真实选修课程维度聚合
  const courseCards = useMemo(() => {
    const map = new Map<
      string,
      {
        courseName: string
        titleEn?: string
        teacher?: string
        locations: Set<string>
        events: ScheduleEvent[]
        assignments: ScheduleEvent[]
      }
    >()

    for (const e of courseEvents) {
      if (!map.has(e.title)) {
        map.set(e.title, {
          courseName: e.title,
          titleEn: e.titleEn,
          teacher: e.teacher,
          locations: new Set(),
          events: [],
          assignments: []
        })
      }
      const item = map.get(e.title)!
      if (e.location && e.location !== '不排教室') {
        item.locations.add(e.location)
      }
      if (!item.teacher && e.teacher) {
        item.teacher = e.teacher
      }
      item.events.push(e)
    }

    const normalizeCourseMatchName = (name: string): string =>
      name.trim().toLowerCase().replace(/\s+/g, '')

    for (const a of ddlEvents) {
      const rawMatchName = (a.courseName || '').trim()
      if (!rawMatchName) continue
      const normMatch = normalizeCourseMatchName(rawMatchName)
      let matchedItem: (typeof map extends Map<string, infer V> ? V : never) | undefined
      for (const [cName, item] of map.entries()) {
        if (normalizeCourseMatchName(cName) === normMatch) {
          matchedItem = item
          break
        }
      }
      if (!matchedItem) {
        for (const [cName, item] of map.entries()) {
          const normCourse = normalizeCourseMatchName(cName)
          if (normCourse && (normMatch.includes(normCourse) || normCourse.includes(normMatch))) {
            matchedItem = item
            break
          }
        }
      }
      if (matchedItem) matchedItem.assignments.push(a)
    }

    return Array.from(map.values()).map(g => ({
      ...g,
      locationsList: Array.from(g.locations),
      events: g.events.sort((a, b) => a.startTime.localeCompare(b.startTime)),
      assignments: g.assignments.sort((a, b) => {
        if (!a.startTime && !b.startTime) return a.title.localeCompare(b.title)
        if (!a.startTime) return 1
        if (!b.startTime) return -1
        return a.startTime.localeCompare(b.startTime)
      })
    }))
  }, [courseEvents, ddlEvents])

  // 多词全细节检索过滤（课程、教师、教室、日期、周次、作业、状态、描述、教学班）
  const filteredCourseCards = useMemo(() => {
    if (!searchQuery.trim()) return courseCards
    return courseCards.filter(g => {
      const hay = [
        g.courseName,
        g.titleEn,
        g.teacher,
        ...g.locationsList,
        ...g.events.map(buildScheduleEventSearchText),
        ...g.assignments.map(buildScheduleEventSearchText)
      ]
        .filter(Boolean)
        .join(' ')
      return matchesMultiTermQuery(hay, searchQuery)
    })
  }, [courseCards, searchQuery])

  const filteredJiaowuCourses = useMemo(() => {
    if (!jiaowuOverview) return []
    if (!searchQuery.trim()) return jiaowuOverview.uniqueCourses
    return jiaowuOverview.uniqueCourses.filter(c => {
      const hay = [
        c.name,
        c.kch,
        c.kcbj,
        c.kclbmc,
        c.jxbmc,
        c.xf,
        c.teachers,
        c.locations,
        c.periodAndWeeks,
        ...c.items.map(it => `${it.xqjmc || ''} ${it.jc || ''} ${it.zcd || ''} ${it.cdmc || ''} ${it.xm || ''}`)
      ]
        .filter(Boolean)
        .join(' ')
      return matchesMultiTermQuery(hay, searchQuery)
    })
  }, [jiaowuOverview, searchQuery])

  const filteredActivities = useMemo(() => {
    const list = [...activityEvents].sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (!searchQuery.trim()) return list
    return list.filter(e => matchesMultiTermQuery(buildScheduleEventSearchText(e), searchQuery))
  }, [activityEvents, searchQuery])

  const filteredAssignments = useMemo(() => {
    const list = [...ddlEvents].sort((a, b) => {
      if (!a.startTime && !b.startTime) return a.title.localeCompare(b.title)
      if (!a.startTime) return 1
      if (!b.startTime) return -1
      return a.startTime.localeCompare(b.startTime)
    })
    if (!searchQuery.trim()) return list
    return list.filter(e => matchesMultiTermQuery(buildScheduleEventSearchText(e), searchQuery))
  }, [ddlEvents, searchQuery])

  const toggleCourseExpand = (name: string) => {
    setExpandedCourseNames(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  // 学期全景作息网格数据生成 (Semester Timetable Grid Data)
  const { semesterDayClusters, semesterOccupiedSlots, hasSemesterNoonEvents } =
    useScheduleSemesterGrid(isCurrentMode, courseEvents, weeks, currentJiaowuResult)

  // 打开课程全学期详情弹窗
  const handleOpenCourseModal = useCallback(
    (courseName: string) => {
      handleCardMouseLeave()
      if (isCurrentMode) {
        const matchedEvents = courseEvents.filter(e => e.title === courseName)
        const matchedDdl = ddlEvents.filter(d => d.courseName === courseName)
        const matchedExams = examEvents.filter(
          e => e.title === courseName || (e.courseName && e.courseName === courseName)
        )

        if (matchedEvents.length === 0 && matchedExams.length > 0) {
          const firstExam = matchedExams[0]
          setSelectedCourseForModal({
            courseName,
            titleEn: firstExam.titleEn,
            teachers: firstExam.teacher || '主讲教学团队',
            locations: firstExam.location || '考场地点待公布',
            periodAndWeeks: `共 ${matchedExams.length} 场考试安排`,
            scheduleSessions: matchedExams.map(ex => ({
              dateStr: getEventDateStr(ex.startTime),
              timeStr: `${formatEventTime(ex.startTime)} ~ ${formatEventTime(ex.endTime || '')}`,
              location: ex.location,
              teacher: ex.teacher,
              weekHint: ex.examType || '考试'
            })),
            assignments: matchedDdl,
            exams: matchedExams
          })
          return
        }

        const first = matchedEvents[0]
        const locations = Array.from(new Set(matchedEvents.map(e => e.location).filter(Boolean))).join(' / ')
        const teachers = Array.from(new Set(matchedEvents.map(e => e.teacher).filter(Boolean))).join(', ')

        const sessions = matchedEvents.map((ev, idx) => ({
          dateStr: getEventDateStr(ev.startTime),
          timeStr: `${formatEventTime(ev.startTime)} ~ ${formatEventTime(ev.endTime || '')}`,
          location: ev.location,
          teacher: ev.teacher,
          weekHint: `第 ${idx + 1} 讲`
        }))

        setSelectedCourseForModal({
          courseName,
          titleEn: first?.titleEn || first?.calendarName,
          teachers: teachers || first?.teacher || '主讲教师团队',
          locations: locations || first?.location || '校内教室',
          periodAndWeeks: `全学期共 ${matchedEvents.length} 讲课时`,
          scheduleSessions: sessions,
          assignments: matchedDdl,
          exams: matchedExams
        })
      } else if (currentJiaowuResult?.courses) {
        const items = currentJiaowuResult.courses.filter(c => c.kcmc === courseName)
        if (items.length === 0) return
        const first = items[0]
        const teachers = Array.from(new Set(items.map(i => i.xm).filter(Boolean))).join(', ')
        const locations = Array.from(new Set(items.map(i => i.cdmc).filter(Boolean))).join(', ')
        const periodAndWeeks = items.map(i => `${i.xqjmc} ${i.jc} (${i.zcd})`).join('; ')

        const sessions = items.map(item => ({
          timeStr: `${item.xqjmc} ${item.jc}`,
          location: item.cdmc,
          teacher: item.xm,
          weekHint: item.zcd
        }))

        setSelectedCourseForModal({
          courseName,
          kch: first.kch,
          kcbj: first.kcbj,
          xf: first.xf,
          kclbmc: first.kclbmc,
          jxbmc: first.jxbmc,
          teachers,
          locations,
          periodAndWeeks,
          scheduleSessions: sessions
        })
      }
    },
    [isCurrentMode, courseEvents, ddlEvents, examEvents, currentJiaowuResult, handleCardMouseLeave]
  )

  // 导出 ICS 日历
  const handleExport = async () => {
    const journalCount = Object.keys(journalByDate).length
    if (
      events.length === 0 &&
      !(includePersonalTodos && manualTodos.length > 0) &&
      !(includeJournalSummary && journalCount > 0)
    ) {
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: '当前暂无可导出的日程', type: 'info' } }))
      return
    }
    setExporting(true)
    setExportedPath(null)
    try {
      const options: IcsExportOptions = {
        includeCourses,
        includeActivities,
        includeDdl,
        includeExams,
        includePersonalTodos,
        includeJournalSummary,
        personalTodos: includePersonalTodos ? manualTodos : undefined,
        journals: includeJournalSummary ? journalByDate : undefined,
        alarmMinutesBefore,
        alarmDdlHoursBefore
      }
      const res = await window.api.schedule.exportIcs(options, events)
      if (res.cancelled) return
      if (!res.ok || !res.path) {
        throw new Error(res.error || '导出日历失败，请检查保存路径或权限')
      }
      setExportedPath(res.path)
      setExportCount(res.count || 0)
      const count = res.count || 0
      const skipped = res.skippedCount || 0
      window.dispatchEvent(
        new CustomEvent('app:toast', {
          detail: {
            message: `日历已导出（${count} 条${skipped > 0 ? `，已跳过 ${skipped} 条无具体时间条目` : ''}）`,
            type: 'success'
          }
        })
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出日历失败，请检查保存路径或权限'
      setError(msg)
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: msg, type: 'error' } }))
    } finally {
      setExporting(false)
    }
  }

  const handleExportJournals = async (opts: Omit<JournalExportOptions, 'scheduleEvents'>) => {
    try {
      const res = await window.api.planner.exportJournals({
        ...opts,
        scheduleEvents: events
      })
      if (res.cancelled) return
      if (!res.ok || !res.path) {
        throw new Error(res.error || '导出学习手账失败')
      }
      setExportedPath(res.path)
      setExportCount(res.count || 0)
      window.dispatchEvent(
        new CustomEvent('app:toast', {
          detail: {
            message: `已导出学习手账（${res.count || 0} 篇日记）`,
            type: 'success'
          }
        })
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出学习手账失败'
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: msg, type: 'error' } }))
    }
  }

  const handleSyncPlannerCloud = async () => {
    try {
      const res = await window.api.planner.syncCloud({
        cloudDestRoot,
        scheduleEvents: events
      })
      if (!res.ok) {
        throw new Error(res.error || '同步至交大云盘失败')
      }
      if (res.snapshot) applyPlannerSnapshot(res.snapshot)
      window.dispatchEvent(
        new CustomEvent('app:toast', {
          detail: {
            message: `已同步至交大云盘 ${res.remotePath || ''}（更新 ${res.uploadedFiles} 份文件）`,
            type: 'success'
          }
        })
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步至交大云盘失败'
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: msg, type: 'error' } }))
    }
  }

  const ddlSubmittedCount = useMemo(() => {
    return ddlEvents.filter(
      d => d.submissionStatus === 'submitted' || d.submissionStatus === 'graded'
    ).length
  }, [ddlEvents])

  return (
    <div className="ui-page">
      <ScheduleHeaderBar
        selectedSemesterKey={selectedSemesterKey}
        onSemesterChange={handleSemesterChange}
        semesters={dynamicJiaowuSemesters}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        pendingTodoCount={pendingTodoCount}
        journalCount={journalCount}
        isCurrentMode={isCurrentMode}
        studentName={currentJiaowuResult?.studentName}
        studentId={currentJiaowuResult?.studentId}
        onOpenExportModal={() => setShowExportModal(true)}
        onRefresh={() => {
          if (isCurrentMode) {
            void loadSchedule(true)
          } else {
            void loadJiaowuSemester(selectedSemesterKey, true)
          }
        }}
        loading={loading}
        refreshing={refreshing}
        jiaowuLoading={jiaowuLoading}
      />

      {/* ─── 主体区（日记视图采用全铺无外框两栏布局） ─── */}
      <div
        className={
          viewMode === 'journal' && !loading && !jiaowuLoading && !error
            ? 'min-h-0 min-w-0 flex-1 overflow-hidden flex flex-col'
            : 'ui-content space-y-4'
        }
      >
        {loading || jiaowuLoading ? (
          <div className="flex h-72 flex-col items-center justify-center gap-3 text-text-3">
            <Spinner className="h-8 w-8 text-accent" />
            <span className="text-sm font-medium">
              {isCurrentMode
                ? '正在智能同步交我办排课、校历与全量 Canvas 作业…'
                : '正在连接交大教学信息服务网查询官方课表…'}
            </span>
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-warning/30 bg-warning/10 p-6 text-sm text-text-1 shadow-2xs">
            <div className="font-semibold text-warning">课表与日程提示：</div>
            <div className="mt-1 font-mono text-xs text-text-2">{error}</div>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  if (isCurrentMode) void loadSchedule(true)
                  else void loadJiaowuSemester(selectedSemesterKey, true)
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-1.5 text-xs font-medium text-white hover:bg-accent/90 transition-all cursor-pointer shadow-2xs"
              >
                ↻ 重新同步
              </button>
              {isAuthSessionError(error) && (
                <button
                  type="button"
                  onClick={handleRelogin}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-bd bg-surface-2 px-4 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-1 hover:border-bd-strong transition-all cursor-pointer shadow-2xs"
                >
                  重新登录
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'week' ? (
          <WeekScheduleView
            isCurrentMode={isCurrentMode}
            examEvents={examEvents}
            weeks={weeks}
            selectedWeekKey={selectedWeekKey}
            setSelectedWeekKey={setSelectedWeekKey}
            selectedWeekIndex={selectedWeekIndex}
            regularTermWeeks={regularTermWeeks}
            breakWeeks={breakWeeks}
            currentWeek={currentWeek}
            semesterTitle={semesterTitle}
            selectedWeekObj={selectedWeekObj}
            currentJiaowuResult={currentJiaowuResult}
            selectedJiaowuWeek={selectedJiaowuWeek}
            setSelectedJiaowuWeek={setSelectedJiaowuWeek}
            weekDays={weekDays}
            dayTopEvents={dayTopEvents}
            hasAnyTopEvents={hasAnyTopEvents}
            dayClusters={dayClusters}
            occupiedSlots={occupiedSlots}
            hasNoonEvents={hasNoonEvents}
            expandNoonSlot={expandNoonSlot}
            setExpandNoonSlot={setExpandNoonSlot}
            handleOpenCourseModal={handleOpenCourseModal}
            handleCardMouseEnter={handleCardMouseEnter}
            handleCardMouseLeave={handleCardMouseLeave}
            searchQuery={searchQuery}
          />
        ) : viewMode === 'todo' ? (
          <TodoBoardView
            events={events}
            weeks={weeks}
            searchQuery={searchQuery}
            refreshNonce={scheduleRefreshNonce}
            handleOpenCourseModal={handleOpenCourseModal}
          />
        ) : viewMode === 'journal' ? (
          <JournalBoardView
            events={events}
            searchQuery={searchQuery}
            onOpenCourseModal={handleOpenCourseModal}
            onExportDayMarkdown={dateKey =>
              handleExportJournals({
                format: 'md',
                scope: 'day',
                dateKey,
                includeCoursesAndTodos: true
              })
            }
          />
        ) : (
          <SemesterScheduleView
            isCurrentMode={isCurrentMode}
            semesterTitle={semesterTitle}
            uniqueCourseNames={uniqueCourseNames}
            courseEventsCount={courseEvents.length}
            activityEventsCount={activityEvents.length}
            ddlEventsCount={ddlEvents.length}
            ddlSubmittedCount={ddlSubmittedCount}
            currentJiaowuResult={currentJiaowuResult}
            jiaowuOverview={jiaowuOverview}
            overviewTab={overviewTab}
            setOverviewTab={setOverviewTab}
            overviewCourseView={overviewCourseView}
            setOverviewCourseView={setOverviewCourseView}
            searchQuery={searchQuery}
            hasSemesterNoonEvents={hasSemesterNoonEvents}
            expandSemesterNoonSlot={expandSemesterNoonSlot}
            setExpandSemesterNoonSlot={setExpandSemesterNoonSlot}
            semesterOccupiedSlots={semesterOccupiedSlots}
            semesterDayClusters={semesterDayClusters}
            courseCardsCount={courseCards.length}
            filteredCourseCards={filteredCourseCards}
            filteredJiaowuCourses={filteredJiaowuCourses}
            filteredActivities={filteredActivities}
            filteredAssignments={filteredAssignments}
            expandedCourseNames={expandedCourseNames}
            toggleCourseExpand={toggleCourseExpand}
            handleOpenCourseModal={handleOpenCourseModal}
            handleCardMouseEnter={handleCardMouseEnter}
            handleCardMouseLeave={handleCardMouseLeave}
          />
        )}
      </div>

      {/* ─── 右下角快捷添加日程浮钮（仅在课程与待办视图显示，避免与日记页直写入口争宠） ─── */}
      {viewMode !== 'journal' && <QuickAddTodoFab />}

      {/* ─── 导出日历配置弹窗 ─── */}
      <ScheduleExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        includeCourses={includeCourses}
        setIncludeCourses={setIncludeCourses}
        includeActivities={includeActivities}
        setIncludeActivities={setIncludeActivities}
        includeDdl={includeDdl}
        setIncludeDdl={setIncludeDdl}
        includeExams={includeExams}
        setIncludeExams={setIncludeExams}
        includePersonalTodos={includePersonalTodos}
        setIncludePersonalTodos={setIncludePersonalTodos}
        includeJournalSummary={includeJournalSummary}
        setIncludeJournalSummary={setIncludeJournalSummary}
        courseEventsCount={courseEvents.length}
        activityEventsCount={activityEvents.length}
        ddlEventsCount={ddlEvents.length}
        examEventsCount={examEvents.length}
        personalTodosCount={manualTodos.length}
        journalCount={Object.keys(journalByDate).length}
        alarmMinutesBefore={alarmMinutesBefore}
        setAlarmMinutesBefore={setAlarmMinutesBefore}
        alarmDdlHoursBefore={alarmDdlHoursBefore}
        setAlarmDdlHoursBefore={setAlarmDdlHoursBefore}
        exportedPath={exportedPath}
        exportCount={exportCount}
        exporting={exporting}
        onExport={() => void handleExport()}
        activeDateKey={selectedScheduleDate || getTodayLocalDateKey()}
        lastCloudSyncAt={lastJournalCloudSyncAt}
        onExportJournals={handleExportJournals}
        onSyncPlannerCloud={handleSyncPlannerCloud}
      />

      {/* ─── 课程全学期课表详情弹窗 ─── */}
      <CourseDetailModal
        course={selectedCourseForModal}
        onClose={() => setSelectedCourseForModal(null)}
      />

      {/* ─── Apple 风格鼠标悬停即显浮窗 ─── */}
      <CourseHoverPopover
        hoveredCourseItem={hoveredCourseItem}
        hasOpenModal={Boolean(selectedCourseForModal)}
      />
    </div>
  )
}
