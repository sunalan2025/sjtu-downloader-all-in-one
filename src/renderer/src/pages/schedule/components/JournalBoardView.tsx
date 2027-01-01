import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import type { DailyJournalEntry, JournalMood, ScheduleEvent } from '@shared/types'
import {
  JOURNAL_MOOD_META,
  JOURNAL_MOOD_OPTIONS,
  buildJournalExcerpt,
  countJournalChars,
  hasJournalContent,
  normalizeJournalTags
} from '@shared/planner-utils'
import { MarkdownRenderer } from '../../../components/MarkdownRenderer'
import { useClickOutside } from '../../../hooks/useClickOutside'
import { useAppStore } from '../../../store/app'
import { buildDateSearchAliases, matchesMultiTermQuery } from '../schedule-helpers'
import { buildMergedTodoItems } from '../todo-utils'
import {
  CALENDAR_WEEKDAYS_MON_FIRST,
  bucketScheduleEventsByDate,
  bucketTodosByDate,
  buildMonthGridCells,
  formatChineseDateMeta,
  formatShortCourseTitle,
  getTodayLocalDateKey,
  pad2,
  parseDateKeyParts,
  shiftMonth
} from '../calendar-utils'

export interface JournalBoardViewProps {
  events: ScheduleEvent[]
  searchQuery?: string
  onOpenCourseModal?: (title: string) => void
  onExportDayMarkdown?: (dateKey: string) => Promise<void>
}

const NOOP = (): void => {}

interface SlashCommandItem {
  id: 'time' | 'ai'
  icon: string
  label: string
  hint: string
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { id: 'time', icon: '🕒', label: '插入当前时间', hint: '添加 ### HH:MM 小节' },
  { id: 'ai', icon: '✨', label: 'AI 起草今日复盘', hint: '结合今日课程与待办生成草稿' }
]

function formatCurrentTimeStamp(): string {
  const d = new Date()
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function getSlashTriggerIndex(value: string, selectionStart: number | null): number {
  const pos = selectionStart ?? value.length
  const before = value.slice(0, pos)
  const match = before.match(/(?:^|\s)(\/)$/)
  if (!match) return -1
  return before.length - 1
}

export function JournalBoardView({
  events,
  searchQuery = '',
  onOpenCourseModal = NOOP,
  onExportDayMarkdown
}: JournalBoardViewProps) {
  const todayKey = getTodayLocalDateKey()
  const todayParts = useMemo(
    () => parseDateKeyParts(todayKey) || { year: 2026, month: 12, day: 20 },
    [todayKey]
  )

  const {
    journalByDate,
    selectedScheduleDate,
    setSelectedScheduleDate,
    upsertJournalEntry,
    appendJournalSnippet,
    deleteJournalEntry,
    manualTodos,
    todoCompletedIds,
    aiProviderPreset,
    aiEndpointUrl,
    aiModel
  } = useAppStore(
    useShallow(s => ({
      journalByDate: s.journalByDate,
      selectedScheduleDate: s.selectedScheduleDate,
      setSelectedScheduleDate: s.setSelectedScheduleDate,
      upsertJournalEntry: s.upsertJournalEntry,
      appendJournalSnippet: s.appendJournalSnippet,
      deleteJournalEntry: s.deleteJournalEntry,
      manualTodos: s.manualTodos,
      todoCompletedIds: s.todoCompletedIds,
      aiProviderPreset: s.aiProviderPreset,
      aiEndpointUrl: s.aiEndpointUrl,
      aiModel: s.aiModel
    }))
  )

  const activeDateKey = selectedScheduleDate || todayKey
  const currentEntry: DailyJournalEntry | undefined = journalByDate[activeDateKey]

  const [calMonthState, setCalMonthState] = useState<{ year: number; month: number }>(() => {
    const p = parseDateKeyParts(activeDateKey)
    return p ? { year: p.year, month: p.month } : { year: todayParts.year, month: todayParts.month }
  })

  // 外部（搜索/AI）跳转到指定日期时同步小月历所在月份
  useEffect(() => {
    const p = parseDateKeyParts(selectedScheduleDate)
    if (!p) return
    setCalMonthState(prev =>
      prev.year === p.year && prev.month === p.month ? prev : { year: p.year, month: p.month }
    )
  }, [selectedScheduleDate])

  const [moodFilter, setMoodFilter] = useState<'all' | JournalMood>('all')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [moodMenuOpen, setMoodMenuOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [isAddingTag, setIsAddingTag] = useState(false)
  const [tagInput, setTagInput] = useState('')

  const [draftContent, setDraftContent] = useState(currentEntry?.content ?? '')
  const [draftMood, setDraftMood] = useState<JournalMood | undefined>(currentEntry?.mood)
  const [draftTags, setDraftTags] = useState<string[]>(currentEntry?.tags ?? [])
  const [isBodyEditing, setIsBodyEditing] = useState(false)
  const [saveHint, setSaveHint] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [aiDrafting, setAiDrafting] = useState(false)
  const [aiDraftPreview, setAiDraftPreview] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  // 正文 `/` 斜杠命令菜单状态
  const [slashIndex, setSlashIndex] = useState<number>(-1)
  const [slashHighlight, setSlashHighlight] = useState(0)

  const filterWrapRef = useRef<HTMLDivElement>(null)
  const moodWrapRef = useRef<HTMLDivElement>(null)
  const moreWrapRef = useRef<HTMLDivElement>(null)
  const tagInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const debounceTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const mountGenRef = useRef(0)
  const activeDateKeyRef = useRef(activeDateKey)
  activeDateKeyRef.current = activeDateKey
  const lastSyncedDateKeyRef = useRef(activeDateKey)
  const aiDraftReqIdRef = useRef(0)
  const upsertJournalEntryRef = useRef(upsertJournalEntry)
  upsertJournalEntryRef.current = upsertJournalEntry
  const latestPayloadRef = useRef({
    dateKey: activeDateKey,
    content: currentEntry?.content ?? '',
    mood: currentEntry?.mood as JournalMood | undefined,
    tags: currentEntry?.tags ?? []
  })

  useClickOutside(filterWrapRef, () => setFilterOpen(false), { enabled: filterOpen })
  useClickOutside(moodWrapRef, () => setMoodMenuOpen(false), { enabled: moodMenuOpen })
  useClickOutside(
    moreWrapRef,
    () => {
      setMoreMenuOpen(false)
      setConfirmClear(false)
    },
    { enabled: moreMenuOpen }
  )

  const flushPendingSave = useCallback(() => {
    if (!debounceTimerRef.current) return
    window.clearTimeout(debounceTimerRef.current)
    debounceTimerRef.current = null
    const p = latestPayloadRef.current
    upsertJournalEntry({
      dateKey: p.dateKey,
      content: p.content,
      mood: p.mood ?? null,
      tags: p.tags
    })
  }, [upsertJournalEntry])

  const selectDate = useCallback(
    (dk: string) => {
      flushPendingSave()
      aiDraftReqIdRef.current++
      setAiDrafting(false)
      setIsBodyEditing(false)
      setSlashIndex(-1)
      setConfirmClear(false)
      setMoodMenuOpen(false)
      setMoreMenuOpen(false)
      setSelectedScheduleDate(dk)
      const p = parseDateKeyParts(dk)
      if (p) {
        setCalMonthState({ year: p.year, month: p.month })
      }
    },
    [flushPendingSave, setSelectedScheduleDate]
  )

  useEffect(() => {
    const dateChanged = lastSyncedDateKeyRef.current !== activeDateKey
    lastSyncedDateKeyRef.current = activeDateKey
    if (!dateChanged && debounceTimerRef.current !== null) {
      // 同一天存在尚未落盘的本地编辑时，避免外部同步/store 更新冲掉正在输入的内容
      return
    }
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const nextContent = currentEntry?.content ?? ''
    const nextMood = currentEntry?.mood
    const nextTags = currentEntry?.tags ?? []
    setDraftContent(nextContent)
    setDraftMood(nextMood)
    setDraftTags(nextTags)
    if (dateChanged) {
      setAiDraftPreview(null)
      setConfirmClear(false)
      setSlashIndex(-1)
    }
    setSaveHint(
      hasJournalContent({ content: nextContent, mood: nextMood, tags: nextTags }) ? 'saved' : 'idle'
    )
    latestPayloadRef.current = {
      dateKey: activeDateKey,
      content: nextContent,
      mood: nextMood,
      tags: nextTags
    }
  }, [activeDateKey, currentEntry?.updatedAt, currentEntry?.content, currentEntry?.mood, currentEntry?.tags])

  useEffect(() => {
    mountGenRef.current += 1
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
        const p = latestPayloadRef.current
        upsertJournalEntryRef.current({
          dateKey: p.dateKey,
          content: p.content,
          mood: p.mood ?? null,
          tags: p.tags
        })
      }
    }
  }, [])

  useEffect(() => {
    if (!isBodyEditing) return
    const el = textareaRef.current
    if (!el) return
    el.focus()
    const len = el.value.length
    el.setSelectionRange(len, len)
    el.style.height = 'auto'
    el.style.height = `${Math.max(360, el.scrollHeight + 8)}px`
  }, [isBodyEditing])

  useEffect(() => {
    if (isAddingTag) {
      tagInputRef.current?.focus()
    }
  }, [isAddingTag])

  const adjustTextareaHeight = () => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(360, el.scrollHeight + 8)}px`
  }

  const schedulePersist = (
    next: { content: string; mood?: JournalMood; tags: string[] },
    immediate = false
  ) => {
    latestPayloadRef.current = {
      dateKey: activeDateKey,
      content: next.content,
      mood: next.mood,
      tags: next.tags
    }
    setSaveHint('saving')
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const commit = () => {
      const p = latestPayloadRef.current
      upsertJournalEntry({
        dateKey: p.dateKey,
        content: p.content,
        mood: p.mood ?? null,
        tags: p.tags
      })
      setSaveHint(
        hasJournalContent({ content: p.content, mood: p.mood, tags: p.tags }) ? 'saved' : 'idle'
      )
    }
    if (immediate) {
      commit()
    } else {
      debounceTimerRef.current = window.setTimeout(commit, 320)
    }
  }

  const handleMoodSelect = (moodKey: JournalMood | undefined) => {
    const nextMood = draftMood === moodKey ? undefined : moodKey
    setDraftMood(nextMood)
    setMoodMenuOpen(false)
    schedulePersist({ content: draftContent, mood: nextMood, tags: draftTags }, true)
  }

  const handleAddTag = (rawTag: string) => {
    const cleaned = normalizeJournalTags([...draftTags, rawTag])
    setTagInput('')
    setIsAddingTag(false)
    if (cleaned.length === draftTags.length) return
    setDraftTags(cleaned)
    schedulePersist({ content: draftContent, mood: draftMood, tags: cleaned }, true)
  }

  const handleRemoveTag = (tagToRemove: string) => {
    const nextTags = draftTags.filter(t => t !== tagToRemove)
    setDraftTags(nextTags)
    schedulePersist({ content: draftContent, mood: draftMood, tags: nextTags }, true)
  }

  const handleInsertTimeBlock = (replaceSlashAt = -1) => {
    const stamp = formatCurrentTimeStamp()
    const block = `### ${stamp}\n`
    let nextText: string
    if (replaceSlashAt >= 0 && replaceSlashAt < draftContent.length) {
      const before = draftContent.slice(0, replaceSlashAt)
      const after = draftContent.slice(replaceSlashAt + 1)
      const prefixGap = before && !before.endsWith('\n') ? '\n' : ''
      nextText = `${before}${prefixGap}${block}${after}`
    } else {
      nextText = draftContent.trim() ? `${draftContent.trimEnd()}\n\n${block}` : block
    }
    setDraftContent(nextText)
    setSlashIndex(-1)
    setMoreMenuOpen(false)
    schedulePersist({ content: nextText, mood: draftMood, tags: draftTags }, true)
    setIsBodyEditing(true)
  }

  const handleClearDay = () => {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    deleteJournalEntry(activeDateKey)
    setDraftContent('')
    setDraftMood(undefined)
    setDraftTags([])
    setAiDraftPreview(null)
    setConfirmClear(false)
    setMoreMenuOpen(false)
    setIsBodyEditing(false)
    setSaveHint('idle')
  }

  const allValidEntries = useMemo(
    () =>
      Object.values(journalByDate)
        .filter(e => hasJournalContent(e))
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey)),
    [journalByDate]
  )

  const topTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const e of allValidEntries) {
      for (const t of e.tags) {
        counts.set(t, (counts.get(t) || 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([tag]) => tag)
  }, [allValidEntries])

  const hasActiveFilter = moodFilter !== 'all' || tagFilter !== null || Boolean(searchQuery.trim())

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim()
    return allValidEntries.filter(entry => {
      if (moodFilter !== 'all' && entry.mood !== moodFilter) return false
      if (tagFilter && !entry.tags.includes(tagFilter)) return false
      if (q) {
        const moodLabel = entry.mood ? JOURNAL_MOOD_META[entry.mood].label : ''
        const hay = `${entry.dateKey} ${buildDateSearchAliases(entry.dateKey)} ${moodLabel} ${entry.tags.join(' ')} ${entry.content}`
        if (!matchesMultiTermQuery(hay, q)) return false
      }
      return true
    })
  }, [allValidEntries, moodFilter, tagFilter, searchQuery])

  const activeYmPrefix = `${calMonthState.year}-${pad2(calMonthState.month)}-`

  // 常态按左栏小月历所在月份展示当月日记；搜索或筛选时跨月聚合全部匹配结果
  const timelineEntries = useMemo(() => {
    if (hasActiveFilter) return filteredEntries
    const inMonth = filteredEntries.filter(e => e.dateKey.startsWith(activeYmPrefix))
    const viewingTodayMonth =
      calMonthState.year === todayParts.year && calMonthState.month === todayParts.month
    if (viewingTodayMonth && !inMonth.some(e => e.dateKey === todayKey)) {
      const placeholderToday: DailyJournalEntry = {
        dateKey: todayKey,
        content: '',
        tags: [],
        createdAt: 0,
        updatedAt: 0
      }
      return [placeholderToday, ...inMonth].sort((a, b) => b.dateKey.localeCompare(a.dateKey))
    }
    return inMonth
  }, [filteredEntries, hasActiveFilter, activeYmPrefix, calMonthState.year, calMonthState.month, todayParts.year, todayParts.month, todayKey])

  const miniCalendarCells = useMemo(
    () => buildMonthGridCells(calMonthState.year, calMonthState.month, false),
    [calMonthState.year, calMonthState.month]
  )

  const mergedTodos = useMemo(
    () => buildMergedTodoItems(events, manualTodos, todoCompletedIds),
    [events, manualTodos, todoCompletedIds]
  )
  const { byDate: eventsByDate } = useMemo(() => bucketScheduleEventsByDate(events), [events])
  const { byDate: todosByDate } = useMemo(() => bucketTodosByDate(mergedTodos), [mergedTodos])

  const activeBucket = eventsByDate.get(activeDateKey)
  const dayCourses = useMemo(
    () => [...(activeBucket?.courses || []), ...(activeBucket?.activities || [])],
    [activeBucket]
  )
  const dayTodos = useMemo(() => todosByDate.get(activeDateKey) || [], [todosByDate, activeDateKey])

  const validTimelineCount = useMemo(
    () => timelineEntries.filter(e => hasJournalContent(e)).length,
    [timelineEntries]
  )

  const handleGenerateAiDraft = async (stripSlashAt = -1) => {
    if (stripSlashAt >= 0 && stripSlashAt < draftContent.length) {
      const cleaned = `${draftContent.slice(0, stripSlashAt)}${draftContent.slice(stripSlashAt + 1)}`
      setDraftContent(cleaned)
      schedulePersist({ content: cleaned, mood: draftMood, tags: draftTags }, true)
    }
    setSlashIndex(-1)
    setMoreMenuOpen(false)
    if (aiDrafting) return
    if (typeof window === 'undefined' || !window.api?.planner?.draftJournalReview) return
    const targetDateKey = activeDateKey
    const reqId = ++aiDraftReqIdRef.current
    const startMountGen = mountGenRef.current
    setAiDrafting(true)
    try {
      const res = await window.api.planner.draftJournalReview({
        dateKey: targetDateKey,
        courses: dayCourses,
        todos: dayTodos,
        provider: aiProviderPreset,
        endpointUrl: aiEndpointUrl,
        model: aiModel
      })
      if (
        !mountedRef.current ||
        startMountGen !== mountGenRef.current ||
        reqId !== aiDraftReqIdRef.current ||
        activeDateKeyRef.current !== targetDateKey
      ) {
        return
      }
      if (!res.ok || !res.draftMarkdown) {
        throw new Error(res.error || '生成今日复盘失败，请检查 AI 服务配置')
      }
      setAiDraftPreview(res.draftMarkdown)
    } catch (err) {
      if (
        !mountedRef.current ||
        startMountGen !== mountGenRef.current ||
        reqId !== aiDraftReqIdRef.current ||
        activeDateKeyRef.current !== targetDateKey
      ) {
        return
      }
      const msg = err instanceof Error ? err.message : '生成今日复盘失败'
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: msg, type: 'error' } }))
    } finally {
      if (mountedRef.current && startMountGen === mountGenRef.current && reqId === aiDraftReqIdRef.current) {
        setAiDrafting(false)
      }
    }
  }

  const handleApplyAiDraft = () => {
    if (!aiDraftPreview) return
    flushPendingSave()
    appendJournalSnippet({
      dateKey: activeDateKey,
      snippet: aiDraftPreview,
      mood: draftMood,
      tags: draftTags
    })
    setAiDraftPreview(null)
    window.dispatchEvent(
      new CustomEvent('app:toast', { detail: { message: '已追加 AI 复盘草稿到日记末尾', type: 'success' } })
    )
  }

  const runSlashCommand = (cmdId: SlashCommandItem['id']) => {
    if (cmdId === 'time') {
      handleInsertTimeBlock(slashIndex)
    } else {
      void handleGenerateAiDraft(slashIndex)
    }
  }

  const activeMeta = formatChineseDateMeta(activeDateKey)
  const activeParts = parseDateKeyParts(activeDateKey)
  const showYearInline = Boolean(activeParts && activeParts.year !== todayParts.year)
  const charCount = countJournalChars(draftContent)
  const activeMoodMeta = draftMood ? JOURNAL_MOOD_META[draftMood] : undefined
  const hasEntryData = hasJournalContent({ content: draftContent, mood: draftMood, tags: draftTags })
  const hasMetadataLine = dayCourses.length > 0 || draftTags.length > 0 || isAddingTag
  const hasCriteriaFilter = moodFilter !== 'all' || tagFilter !== null

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row bg-surface-1">
      {/* ─── 左栏：紧凑小月历 + 当月时间线（仅靠 1px 细线分隔，零外框） ─── */}
      <aside
        aria-label="日记月历与时间线"
        className="w-full lg:w-[296px] xl:w-[316px] shrink-0 border-b lg:border-b-0 lg:border-r border-bd bg-surface-2/25 flex flex-col min-h-0"
      >
        {/* 紧凑小月历视图 */}
        <div className="px-4 pt-4 pb-3 border-b border-bd space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCalMonthState(m => shiftMonth(m.year, m.month, -1))}
                aria-label="上一月"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
              <span className="text-xs font-semibold text-text-1 tabular-nums px-1">
                {calMonthState.year}年 {calMonthState.month}月
              </span>
              <button
                type="button"
                onClick={() => setCalMonthState(m => shiftMonth(m.year, m.month, 1))}
                aria-label="下一月"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </div>

            <div className="flex items-center gap-1">
              {(activeDateKey !== todayKey ||
                calMonthState.year !== todayParts.year ||
                calMonthState.month !== todayParts.month) && (
                <button
                  type="button"
                  onClick={() => selectDate(todayKey)}
                  className="rounded-md px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10 transition-colors cursor-pointer"
                >
                  今天
                </button>
              )}

              <div ref={filterWrapRef} className="relative">
                <button
                  type="button"
                  onClick={() => setFilterOpen(v => !v)}
                  aria-expanded={filterOpen}
                  aria-label="筛选心情或标签"
                  title="筛选心情或标签"
                  className={`relative inline-flex h-6 w-6 items-center justify-center rounded-md text-text-3 transition-colors cursor-pointer ${
                    filterOpen || hasCriteriaFilter
                      ? 'bg-accent/10 text-accent'
                      : 'hover:bg-surface-2 hover:text-text-1'
                  }`}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 6h16M7 12h10M10 18h4" />
                  </svg>
                  {hasCriteriaFilter && (
                    <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  )}
                </button>

                {filterOpen && (
                  <div
                    role="dialog"
                    aria-label="日记筛选面板"
                    className="absolute right-0 top-8 z-30 w-64 rounded-xl border border-bd bg-surface-1 p-3 shadow-xl space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-text-1">筛选日记</span>
                      {hasCriteriaFilter && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoodFilter('all')
                            setTagFilter(null)
                          }}
                          className="text-[11px] text-accent hover:underline cursor-pointer"
                        >
                          重置
                        </button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] text-text-3">心情</div>
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => setMoodFilter('all')}
                          className={`rounded-md border px-2 py-0.5 text-[11px] cursor-pointer ${
                            moodFilter === 'all'
                              ? 'border-accent bg-accent/12 text-accent font-medium'
                              : 'border-bd bg-surface-2/60 text-text-2 hover:text-text-1'
                          }`}
                        >
                          全部
                        </button>
                        {JOURNAL_MOOD_OPTIONS.map(opt => {
                          const active = moodFilter === opt.key
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setMoodFilter(active ? 'all' : opt.key)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] cursor-pointer ${
                                active
                                  ? `${opt.badgeClass}`
                                  : 'border-bd bg-surface-2/60 text-text-2 hover:text-text-1'
                              }`}
                            >
                              <span>{opt.emoji}</span>
                              <span>{opt.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    {topTags.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-text-3">标签</div>
                        <div className="flex flex-wrap gap-1">
                          {topTags.map(tag => {
                            const active = tagFilter === tag
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => setTagFilter(active ? null : tag)}
                                className={`rounded-md border px-2 py-0.5 text-[11px] cursor-pointer ${
                                  active
                                    ? 'border-accent bg-accent/12 font-medium text-accent'
                                    : 'border-bd bg-surface-2/60 text-text-2 hover:text-text-1'
                                }`}
                              >
                                #{tag}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-7 text-center text-[10px] text-text-4 select-none">
            {CALENDAR_WEEKDAYS_MON_FIRST.map(d => (
              <span key={d} className="py-0.5">
                {d}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-y-0.5 text-center">
            {miniCalendarCells.map((cell, idx) => {
              if (!cell) {
                return <div key={`blank-${idx}`} aria-hidden="true" className="h-8" />
              }
              const selected = cell.dateKey === activeDateKey
              const isToday = cell.dateKey === todayKey
              const hasEntry = hasJournalContent(journalByDate[cell.dateKey])
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => selectDate(cell.dateKey)}
                  aria-current={isToday ? 'date' : undefined}
                  aria-pressed={selected}
                  className={`relative mx-auto flex h-8 w-8 flex-col items-center justify-center rounded-lg text-xs transition-colors cursor-pointer select-none ${
                    selected
                      ? 'bg-accent text-white font-semibold'
                      : isToday
                        ? 'text-accent font-bold hover:bg-accent/10'
                        : 'text-text-2 hover:bg-surface-2 hover:text-text-1'
                  }`}
                >
                  <span className="leading-none tabular-nums">{cell.day}</span>
                  {hasEntry && (
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 h-1 w-1 rounded-full ${
                        selected ? 'bg-white' : 'bg-cyan-500'
                      }`}
                    />
                  )}
                </button>
              )
            })}
          </div>
        </div>

        {/* 当月时间线列表（或筛选匹配列表） */}
        <div className="flex items-center justify-between px-4 pt-3 pb-1.5 text-[11px] text-text-3 select-none">
          <span>
            {hasActiveFilter
              ? `匹配 ${timelineEntries.length} 篇`
              : `${calMonthState.month}月日记`}
          </span>
          {!hasActiveFilter && timelineEntries.length > 0 && (
            <span className="tabular-nums">{validTimelineCount} 篇</span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto pb-3">
          {timelineEntries.length === 0 ? (
            <div className="px-4 py-10 text-center space-y-2">
              <p className="text-xs text-text-3">
                {hasActiveFilter ? '当前条件下暂无日记' : '本月暂无记录'}
              </p>
              {hasCriteriaFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setMoodFilter('all')
                    setTagFilter(null)
                  }}
                  className="text-xs text-accent hover:underline cursor-pointer"
                >
                  清除筛选
                </button>
              )}
            </div>
          ) : (
            timelineEntries.map(entry => {
              const parts = parseDateKeyParts(entry.dateKey)
              const meta = formatChineseDateMeta(entry.dateKey)
              const mMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : undefined
              const selected = entry.dateKey === activeDateKey
              const isEmptyToday = entry.dateKey === todayKey && !hasJournalContent(entry)
              const excerpt =
                buildJournalExcerpt(entry.content, 44) ||
                (isEmptyToday
                  ? '点击开始记录…'
                  : entry.tags.length > 0
                    ? entry.tags.map(t => `#${t}`).join(' ')
                    : mMeta
                      ? `${mMeta.label}`
                      : '')

              return (
                <button
                  key={entry.dateKey}
                  type="button"
                  onClick={() => {
                    selectDate(entry.dateKey)
                    if (isEmptyToday) setIsBodyEditing(true)
                  }}
                  className={`relative flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors cursor-pointer ${
                    selected ? 'bg-surface-1 text-text-1' : 'hover:bg-surface-2/60 text-text-2'
                  }`}
                >
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-accent"
                    />
                  )}
                  <div className="w-7 shrink-0 text-center">
                    <div className="text-sm font-bold leading-none tabular-nums text-text-1">
                      {parts?.day ?? '--'}
                    </div>
                    <div className="mt-1 text-[10px] text-text-3">
                      {entry.dateKey === todayKey
                        ? '今天'
                        : hasActiveFilter && parts
                          ? `${parts.month}/${parts.day}`
                          : meta.shortWeekday}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className={`text-xs font-medium truncate ${
                        isEmptyToday ? 'text-text-3' : 'text-text-1'
                      }`}
                    >
                      {excerpt}
                    </div>
                    {(mMeta || entry.tags.length > 0) && (
                      <div className="flex items-center gap-1.5 text-[11px] text-text-3 truncate">
                        {mMeta && <span>{mMeta.emoji}</span>}
                        {entry.tags.slice(0, 2).map(t => (
                          <span key={t} className="truncate text-accent/90">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      {/* ─── 右栏：纯正无框开放纸面（无外框、无底部线与小字） ─── */}
      <section
        aria-label="日记浏览与编辑"
        className="flex-1 min-w-0 overflow-y-auto px-6 py-6 sm:px-10 sm:py-8 flex flex-col"
      >
        {/* 单行大标题 + 静默状态 + 心情 + ⋯ 菜单（已取消左右切日期按钮与副标题行） */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="text-2xl font-bold tracking-tight text-text-1 whitespace-nowrap">
              {showYearInline ? activeMeta.fullDate : activeMeta.monthDay} {activeMeta.shortWeekday}
            </h3>
            {activeDateKey === todayKey && (
              <span className="rounded-md bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent shrink-0">
                今天
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasEntryData && saveHint !== 'idle' && (
              <span className="text-xs text-text-3 tabular-nums mr-1">
                {saveHint === 'saving'
                  ? '正在保存…'
                  : charCount > 0
                    ? `已自动保存 · ${charCount} 字`
                    : '已自动保存'}
              </span>
            )}

            {/* 单一心情触发胶囊 */}
            <div ref={moodWrapRef} className="relative">
              <button
                type="button"
                onClick={() => setMoodMenuOpen(v => !v)}
                aria-expanded={moodMenuOpen}
                aria-label="选择今日心情"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  activeMoodMeta
                    ? `${activeMoodMeta.badgeClass}`
                    : 'border-bd bg-surface-2/60 text-text-2 hover:bg-surface-2 hover:text-text-1'
                }`}
              >
                {activeMoodMeta ? (
                  <>
                    <span>{activeMoodMeta.emoji}</span>
                    <span>{activeMoodMeta.label}</span>
                  </>
                ) : (
                  <span>+ 心情</span>
                )}
              </button>

              {moodMenuOpen && (
                <div
                  role="menu"
                  aria-label="心情选项"
                  className="absolute right-0 top-9 z-30 w-44 rounded-xl border border-bd bg-surface-1 p-1.5 shadow-xl space-y-0.5"
                >
                  {JOURNAL_MOOD_OPTIONS.map(opt => {
                    const active = draftMood === opt.key
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => handleMoodSelect(opt.key)}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-accent/12 font-semibold text-accent'
                            : 'text-text-2 hover:bg-surface-2 hover:text-text-1'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <span>{opt.emoji}</span>
                          <span>{opt.label}</span>
                        </span>
                        {active && <span>✓</span>}
                      </button>
                    )
                  })}
                  {draftMood && (
                    <button
                      type="button"
                      onClick={() => handleMoodSelect(undefined)}
                      className="mt-1 flex w-full items-center rounded-lg border-t border-bd px-2.5 py-1.5 text-xs text-text-3 hover:text-text-1 cursor-pointer"
                    >
                      清除心情
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 唯一操作收敛菜单 */}
            <div ref={moreWrapRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(v => !v)
                  setConfirmClear(false)
                }}
                aria-expanded={moreMenuOpen}
                aria-label="更多操作"
                title="更多操作"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.6" />
                  <circle cx="12" cy="12" r="1.6" />
                  <circle cx="19" cy="12" r="1.6" />
                </svg>
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="日记操作菜单"
                  className="absolute right-0 top-9 z-30 w-52 rounded-xl border border-bd bg-surface-1 p-1.5 shadow-xl space-y-0.5"
                >
                  <button
                    type="button"
                    onClick={() => handleInsertTimeBlock()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-text-1 hover:bg-surface-2 cursor-pointer"
                  >
                    <span>🕒</span>
                    <span>插入当前时间</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiDrafting}
                    onClick={() => void handleGenerateAiDraft()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-text-1 hover:bg-surface-2 disabled:opacity-50 cursor-pointer"
                  >
                    <span>✨</span>
                    <span>{aiDrafting ? '正在起草复盘…' : 'AI 起草今日复盘'}</span>
                  </button>
                  {onExportDayMarkdown && hasEntryData && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        void onExportDayMarkdown(activeDateKey)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-text-1 hover:bg-surface-2 cursor-pointer"
                    >
                      <span>📄</span>
                      <span>导出今日文档</span>
                    </button>
                  )}
                  {hasEntryData && (
                    <div className="mt-1 border-t border-bd pt-1">
                      <button
                        type="button"
                        onClick={handleClearDay}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer ${
                          confirmClear
                            ? 'bg-rose-500 text-white font-semibold'
                            : 'text-rose-500 hover:bg-rose-500/10'
                        }`}
                      >
                        <span>🗑️</span>
                        <span>{confirmClear ? '再次点击确认清空' : '清空本篇日记'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 轻量无框元信息行（有课程才展示课程，不展示待办计数小字） */}
        <div className={`flex flex-wrap items-center gap-1.5 ${hasMetadataLine ? 'mt-3' : 'mt-2'}`}>
          {dayCourses.map(c => (
            <button
              key={c.id}
              type="button"
              onClick={() => onOpenCourseModal(c.courseName || c.title)}
              className="rounded-md bg-surface-2/80 px-2 py-0.5 text-xs text-text-2 hover:text-accent transition-colors cursor-pointer"
            >
              {formatShortCourseTitle(c.courseName || c.title)}
            </button>
          ))}

          {draftTags.map(tag => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-md bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent"
            >
              <span>#{tag}</span>
              <button
                type="button"
                onClick={() => handleRemoveTag(tag)}
                aria-label={`移除标签 ${tag}`}
                className="text-accent/60 hover:text-rose-500 cursor-pointer"
              >
                ×
              </button>
            </span>
          ))}

          {isAddingTag ? (
            <input
              ref={tagInputRef}
              type="text"
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  handleAddTag(tagInput)
                } else if (e.key === 'Escape') {
                  setTagInput('')
                  setIsAddingTag(false)
                }
              }}
              onBlur={() => handleAddTag(tagInput)}
              placeholder="输入标签回车"
              aria-label="输入标签名称"
              className="input-plain h-6 w-28 rounded-md bg-surface-2 px-2 text-xs text-text-1 placeholder:text-text-4 focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsAddingTag(true)}
              className="rounded-md px-1.5 py-0.5 text-xs text-text-4 hover:bg-surface-2 hover:text-text-2 transition-colors cursor-pointer"
            >
              + 标签
            </button>
          )}
        </div>

        {/* 单一根 1px 细分割线直接进入无框纸面 */}
        <div className="my-4 border-t border-bd" />

        {/* 无框开放正文区（无底部黑线、无冗余提示小字） */}
        <div className="relative flex-1 min-h-[360px]">
          {isBodyEditing ? (
            <>
              <textarea
                ref={textareaRef}
                value={draftContent}
                onChange={e => {
                  const val = e.target.value
                  setDraftContent(val)
                  adjustTextareaHeight()
                  setSlashIndex(getSlashTriggerIndex(val, e.target.selectionStart))
                  setSlashHighlight(0)
                  schedulePersist({ content: val, mood: draftMood, tags: draftTags }, false)
                }}
                onClick={e => {
                  setSlashIndex(getSlashTriggerIndex(e.currentTarget.value, e.currentTarget.selectionStart))
                }}
                onBlur={() => {
                  setSlashIndex(-1)
                  flushPendingSave()
                  setIsBodyEditing(false)
                }}
                onKeyDown={e => {
                  if (slashIndex >= 0) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSlashHighlight(i => (i === 0 ? 1 : 0))
                      return
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      runSlashCommand(SLASH_COMMANDS[slashHighlight].id)
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setSlashIndex(-1)
                      return
                    }
                  }
                  if (e.key === 'Escape') {
                    e.currentTarget.blur()
                  }
                }}
                rows={14}
                placeholder="点击输入…"
                aria-label="日记正文"
                className="min-h-[360px] w-full resize-none border-0 bg-transparent text-sm leading-7 text-text-1 placeholder:text-text-4 focus:outline-none"
              />

              {slashIndex >= 0 && (
                <div
                  role="listbox"
                  aria-label="快捷斜杠命令"
                  style={{
                    top: `${Math.min(
                      Math.max(32, (draftContent.slice(0, slashIndex).split('\n').length) * 28 + 4),
                      Math.max(32, (textareaRef.current?.clientHeight ?? 360) - 110)
                    )}px`
                  }}
                  className="absolute left-0 z-30 w-72 rounded-xl border border-bd bg-surface-1 p-1.5 shadow-xl space-y-0.5"
                >
                  {SLASH_COMMANDS.map((cmd, idx) => (
                    <button
                      key={cmd.id}
                      type="button"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => runSlashCommand(cmd.id)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        idx === slashHighlight
                          ? 'bg-accent/12 text-accent'
                          : 'text-text-1 hover:bg-surface-2'
                      }`}
                    >
                      <span className="text-sm">{cmd.icon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold">{cmd.label}</div>
                        <div className="text-[11px] text-text-3">{cmd.hint}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label="点击直接编辑日记正文"
              onClick={e => {
                const target = e.target as HTMLElement | null
                if (target?.closest('a, button')) return
                setIsBodyEditing(true)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setIsBodyEditing(true)
                }
              }}
              className="min-h-[360px] cursor-text text-sm leading-7 text-text-1 focus:outline-none"
            >
              {draftContent.trim() ? (
                <MarkdownRenderer content={draftContent} />
              ) : (
                <p className="text-sm text-text-3 select-none">点击输入…</p>
              )}
            </div>
          )}

          {/* AI 复盘草稿预审卡片 */}
          {aiDraftPreview && (
            <div className="mt-4 rounded-xl border border-accent/30 bg-accent/5 p-4 space-y-2.5">
              <div className="text-xs font-semibold text-accent">
                AI 起草今日复盘草稿（确认后追加至末尾，不覆盖原文）
              </div>
              <div className="max-h-56 overflow-y-auto text-xs text-text-1">
                <MarkdownRenderer content={aiDraftPreview} />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAiDraftPreview(null)}
                  className="rounded-lg border border-bd px-2.5 py-1 text-xs text-text-2 hover:bg-surface-2 cursor-pointer"
                >
                  放弃
                </button>
                <button
                  type="button"
                  onClick={handleApplyAiDraft}
                  className="rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent/90 cursor-pointer"
                >
                  追加到日记末尾
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
