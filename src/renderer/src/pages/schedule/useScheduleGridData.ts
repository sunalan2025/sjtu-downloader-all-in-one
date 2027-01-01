import { useMemo } from 'react'
import type { ScheduleEvent, ScheduleWeek, JiaowuScheduleResult } from '@shared/types'
import { cleanParenthesesInTitle } from '@shared/utils'
import type { PlacedEvent, DayEventCluster } from './schedule-types'
import {
  getSlotRangeFromJc,
  getSlotRangeFromTime,
  clusterDayEvents,
  isWeekInZcd,
  parseWeekNumber,
  formatWeeksRange,
  getEventDateStr,
  formatEventTime,
  normalizeCourseMatchName,
  parseScheduleDate
} from './schedule-helpers'

/** 对单日周视图内完全重合的同名排课条目去重合并（兼容历史缓存快照与教务双师/合班课） */
function dedupePlacedDayCourses(list: PlacedEvent[]): PlacedEvent[] {
  if (list.length <= 1) return list
  const out: PlacedEvent[] = []
  const courseIdxByKey = new Map<string, number>()

  for (const item of list) {
    if (item.type !== 'course') {
      out.push(item)
      continue
    }
    const titleKey = normalizeCourseMatchName(
      cleanParenthesesInTitle(item.courseName || item.title || '')
    )
    const startClock = formatEventTime(item.startTime) || item.startTime.trim()
    const endClock = formatEventTime(item.endTime || '') || (item.endTime || '').trim()
    const key = `${titleKey}|${item.startSlot}|${item.endSlot}|${startClock}|${endClock}`
    const existingIdx = courseIdxByKey.get(key)
    if (existingIdx !== undefined) {
      const prev = out[existingIdx]
      const mergedTeacher =
        prev.teacher && item.teacher && !prev.teacher.includes(item.teacher)
          ? `${prev.teacher} / ${item.teacher}`
          : prev.teacher || item.teacher
      out[existingIdx] = {
        ...prev,
        location: prev.location || item.location,
        teacher: mergedTeacher,
        description: prev.description || item.description,
        xf: prev.xf || item.xf,
        jxbmc: prev.jxbmc || item.jxbmc
      }
      continue
    }
    courseIdxByKey.set(key, out.length)
    out.push(item)
  }

  return out
}

export interface WeekGridDayInfo {
  dayIndex: number
  dateStr: string
  dayLabel: string
  shortDate: string
  isToday: boolean
}

export function useScheduleWeekGrid(
  isCurrentMode: boolean,
  activeEvents: ScheduleEvent[],
  weekDays: WeekGridDayInfo[],
  currentJiaowuResult: JiaowuScheduleResult | null,
  selectedJiaowuWeek: number
) {
  return useMemo(() => {
    const topEvents = new Map<string, ScheduleEvent[]>()
    for (const d of weekDays) {
      topEvents.set(d.dateStr, [])
    }
    const dayEventMap = new Map<number, PlacedEvent[]>()
    for (let i = 0; i < 7; i++) {
      dayEventMap.set(i, [])
    }

    if (isCurrentMode) {
      for (const e of activeEvents) {
        const dateStr = getEventDateStr(e.startTime)
        const dayIdx = weekDays.findIndex(d => d.dateStr === dateStr)
        if (dayIdx === -1) continue

        if (e.type === 'assignment_ddl' || e.allDay) {
          topEvents.get(dateStr)!.push(e)
        } else {
          const range = getSlotRangeFromTime(e.startTime, e.endTime)
          const placed: PlacedEvent = {
            ...e,
            dayIndex: dayIdx,
            startSlot: range.startSlot,
            endSlot: range.endSlot,
            span: range.span,
            badge: range.badge,
            isLabOrLongSession: range.isLabOrLongSession
          }
          dayEventMap.get(dayIdx)!.push(placed)
        }
      }
    } else if (currentJiaowuResult?.courses) {
      const matchedCourses = currentJiaowuResult.courses.filter(c =>
        isWeekInZcd(selectedJiaowuWeek, c.zcd)
      )

      for (const c of matchedCourses) {
        const xqjNum = parseInt(c.xqj, 10)
        const dayIdx = xqjNum >= 1 && xqjNum <= 7 ? xqjNum - 1 : 0
        const range = getSlotRangeFromJc(c.jc)

        const placed: PlacedEvent = {
          id: `jiaowu-${c.kch || c.kcmc}-${c.xqj}-${c.jc}-${selectedJiaowuWeek}`,
          title: c.kcmc,
          location: c.cdmc,
          teacher: c.xm,
          startTime: c.jc,
          endTime: c.zcd,
          type: 'course',
          description: c.jxbmc ? `教学班: ${c.jxbmc} | 学分: ${c.xf || '-'}` : undefined,
          dayIndex: dayIdx,
          startSlot: range.startSlot,
          endSlot: range.endSlot,
          span: range.span,
          badge: range.badge,
          isLabOrLongSession: range.isLabOrLongSession,
          xf: c.xf,
          jxbmc: c.jxbmc
        }

        dayEventMap.get(dayIdx)!.push(placed)
      }
    }

    const clustersMap = new Map<number, DayEventCluster[]>()
    const occupied = new Set<string>()

    for (let i = 0; i < 7; i++) {
      const list = dedupePlacedDayCourses(dayEventMap.get(i) || [])
      const clusters = clusterDayEvents(list)
      clustersMap.set(i, clusters)

      for (const cl of clusters) {
        for (let s = cl.startSlot; s <= cl.endSlot; s++) {
          occupied.add(`${i}-${s}`)
        }
      }
    }

    let topCount = 0
    for (const arr of topEvents.values()) {
      topCount += arr.length
    }

    const hasNoon = weekDays.some(d => occupied.has(`${d.dayIndex}-3`))

    return {
      dayClusters: clustersMap,
      dayTopEvents: topEvents,
      hasAnyTopEvents: topCount > 0,
      occupiedSlots: occupied,
      hasNoonEvents: hasNoon
    }
  }, [isCurrentMode, activeEvents, currentJiaowuResult, selectedJiaowuWeek, weekDays])
}

export function useScheduleSemesterGrid(
  isCurrentMode: boolean,
  courseEvents: ScheduleEvent[],
  weeks: ScheduleWeek[],
  currentJiaowuResult: JiaowuScheduleResult | null
) {
  return useMemo(() => {
    const dayEventMap = new Map<number, PlacedEvent[]>()
    for (let i = 0; i < 7; i++) {
      dayEventMap.set(i, [])
    }

    if (isCurrentMode) {
      // 锁定当前活跃学期教学周（剔除假期与跨学期周次，杜绝春季预选课混入秋季学期）
      const todayMs = Date.now()
      const activeTitle =
        weeks.find(w => {
          if ((w.title && w.title.includes('假')) || !w.startTime || !w.endTime) return false
          const s = parseScheduleDate(w.startTime)?.getTime()
          const e = parseScheduleDate(w.endTime)?.getTime()
          if (s === undefined || e === undefined) return false
          return todayMs >= s && todayMs <= e
        })?.title ||
        weeks.find(w => w.title && !w.title.includes('假'))?.title

      const activeWeeks = weeks.filter(
        w => !w.title?.includes('假') && (!activeTitle || !w.title || w.title === activeTitle)
      )

      const courseMap = new Map<
        string,
        {
          courseName: string
          dayOfWeek: number
          startSlot: number
          endSlot: number
          span: number
          badge?: string
          isLabOrLongSession: boolean
          location?: string
          teacher?: string
          weekNums: Set<number>
          timeStr: string
          sampleEvent: ScheduleEvent
        }
      >()

      for (const e of courseEvents) {
        if (!e.startTime) continue
        const dateStr = getEventDateStr(e.startTime)
        if (!dateStr) continue

        let matchedWeek: ScheduleWeek | undefined
        if (activeWeeks.length > 0) {
          matchedWeek = activeWeeks.find(
            w => dateStr >= w.startTime.slice(0, 10) && dateStr <= w.endTime.slice(0, 10)
          )
          // 若存在明确学期周次边界但本排课不属于本学期活跃周（如跨学期预选课），直接剔除
          if (!matchedWeek) continue
        }

        const d = parseScheduleDate(e.startTime)
        if (!d) continue
        const dayOfWeek = (d.getDay() + 6) % 7 // Monday = 0
        const range = getSlotRangeFromTime(e.startTime, e.endTime)
        const key = `${e.title}_${dayOfWeek}_${range.startSlot}_${range.endSlot}`

        if (!courseMap.has(key)) {
          courseMap.set(key, {
            courseName: e.title,
            dayOfWeek,
            startSlot: range.startSlot,
            endSlot: range.endSlot,
            span: range.span,
            badge: range.badge,
            isLabOrLongSession: range.isLabOrLongSession,
            location: e.location,
            teacher: e.teacher,
            weekNums: new Set<number>(),
            timeStr: `${formatEventTime(e.startTime)} ~ ${formatEventTime(e.endTime || '')}`,
            sampleEvent: e
          })
        }

        const entry = courseMap.get(key)!

        if (matchedWeek) {
          const wNum = parseWeekNumber(matchedWeek.week, matchedWeek.weekEn)
          if (wNum !== null) entry.weekNums.add(wNum)
        }
      }

      for (const entry of courseMap.values()) {
        const weekNumsArr = Array.from(entry.weekNums).sort((a, b) => a - b)
        const weekRangeStr = formatWeeksRange(weekNumsArr) || '整学期'

        const placed: PlacedEvent = {
          id: `sem-${entry.courseName}-${entry.dayOfWeek}-${entry.startSlot}`,
          title: entry.courseName,
          location: entry.location,
          teacher: entry.teacher,
          startTime: entry.timeStr,
          endTime: weekRangeStr,
          type: 'course',
          dayIndex: entry.dayOfWeek,
          startSlot: entry.startSlot,
          endSlot: entry.endSlot,
          span: entry.span,
          badge: entry.badge,
          isLabOrLongSession: entry.isLabOrLongSession,
          description: weekRangeStr
        }

        const bucket = dayEventMap.get(entry.dayOfWeek)
        if (bucket) bucket.push(placed)
      }
    } else if (currentJiaowuResult?.courses) {
      for (const c of currentJiaowuResult.courses) {
        const xqjNum = parseInt(c.xqj, 10)
        const dayIdx = xqjNum >= 1 && xqjNum <= 7 ? xqjNum - 1 : 0
        const range = getSlotRangeFromJc(c.jc)

        const placed: PlacedEvent = {
          id: `sem-jw-${c.kch || c.kcmc}-${c.xqj}-${c.jc}-${c.zcd || ''}-${c.xm || ''}`,
          title: c.kcmc,
          location: c.cdmc,
          teacher: c.xm,
          startTime: c.jc,
          endTime: c.zcd,
          type: 'course',
          dayIndex: dayIdx,
          startSlot: range.startSlot,
          endSlot: range.endSlot,
          span: range.span,
          badge: range.badge,
          isLabOrLongSession: range.isLabOrLongSession,
          xf: c.xf,
          jxbmc: c.jxbmc,
          description: c.jxbmc ? `教学班: ${c.jxbmc} | 学分: ${c.xf || '-'}` : undefined
        }

        dayEventMap.get(dayIdx)!.push(placed)
      }
    }

    const clustersMap = new Map<number, DayEventCluster[]>()
    const occupied = new Set<string>()

    for (let i = 0; i < 7; i++) {
      const list = dedupePlacedDayCourses(dayEventMap.get(i) || [])
      const clusters = clusterDayEvents(list)
      clustersMap.set(i, clusters)

      for (const cl of clusters) {
        for (let s = cl.startSlot; s <= cl.endSlot; s++) {
          occupied.add(`${i}-${s}`)
        }
      }
    }

    const hasNoon = [0, 1, 2, 3, 4, 5, 6].some(d => occupied.has(`${d}-3`))

    return {
      semesterDayClusters: clustersMap,
      semesterOccupiedSlots: occupied,
      hasSemesterNoonEvents: hasNoon
    }
  }, [isCurrentMode, courseEvents, weeks, currentJiaowuResult])
}
