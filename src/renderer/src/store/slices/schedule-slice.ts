import type { StateCreator } from 'zustand'
import type {
  DailyJournalEntry,
  JournalMood,
  PersonalPlannerSnapshot,
  ScheduleEvent,
  ScheduleSnapshot,
  ScheduleViewMode,
  TodoItem
} from '@shared/types'
import { hasJournalContent, isValidDateKey, normalizeJournalTags } from '@shared/planner-utils'
import type { AppState } from '../app'

export interface ScheduleSlice {
  scheduleSelectedSemesterKey: string
  scheduleViewMode: ScheduleViewMode
  scheduleLayerFilter: { course: boolean; activity: boolean; ddl: boolean; exam: boolean }
  scheduleExpandNoonSlot: boolean
  scheduleEventsCache: ScheduleEvent[]
  scheduleSnapshot: ScheduleSnapshot | null
  selectedScheduleDate: string | null
  todoCompletedIds: Record<string, boolean>
  manualTodos: TodoItem[]
  journalByDate: Record<string, DailyJournalEntry>
  lastJournalCloudSyncAt?: number
  plannerHydrated: boolean
  ddlReminderEnabled: boolean
  ddlReminderHoursBefore: number
  notifiedTodoKeys: Record<string, number>
  setScheduleSelectedSemesterKey: (key: string) => void
  setScheduleViewMode: (mode: ScheduleViewMode) => void
  setScheduleLayerFilter: (
    filter:
      | Partial<{ course: boolean; activity: boolean; ddl: boolean; exam: boolean }>
      | ((prev: { course: boolean; activity: boolean; ddl: boolean; exam: boolean }) => {
          course: boolean
          activity: boolean
          ddl: boolean
          exam: boolean
        })
  ) => void
  setScheduleExpandNoonSlot: (expand: boolean) => void
  setScheduleEventsCache: (events: ScheduleEvent[]) => void
  setScheduleSnapshot: (snapshot: ScheduleSnapshot | null) => void
  setSelectedScheduleDate: (dateKey: string | null) => void
  applyPlannerSnapshot: (snapshot: PersonalPlannerSnapshot) => void
  upsertJournalEntry: (input: {
    dateKey: string
    content: string
    mood?: JournalMood | null
    tags?: string[]
  }) => void
  appendJournalSnippet: (input: {
    dateKey: string
    snippet: string
    mood?: JournalMood
    tags?: string[]
  }) => void
  deleteJournalEntry: (dateKey: string) => void
  toggleTodoCompleted: (id: string, completed?: boolean) => void
  addManualTodo: (title: string, dueAt?: string, courseName?: string) => void
  removeManualTodo: (id: string) => void
  setDdlReminderEnabled: (enabled: boolean) => void
  setDdlReminderHoursBefore: (hours: number) => void
  markTodosNotified: (keys: string[]) => void
}

function getPlannerBridge() {
  return typeof window !== 'undefined' ? window.api?.planner : undefined
}

export const createScheduleSlice: StateCreator<AppState, [], [], ScheduleSlice> = (set, get) => ({
  scheduleSelectedSemesterKey: 'current',
  scheduleViewMode: 'week',
  scheduleLayerFilter: { course: true, activity: true, ddl: true, exam: true },
  scheduleExpandNoonSlot: false,
  scheduleEventsCache: [],
  scheduleSnapshot: null,
  selectedScheduleDate: null,
  todoCompletedIds: {},
  manualTodos: [],
  journalByDate: {},
  lastJournalCloudSyncAt: undefined,
  plannerHydrated: false,
  ddlReminderEnabled: true,
  ddlReminderHoursBefore: 24,
  notifiedTodoKeys: {},
  setScheduleSelectedSemesterKey: scheduleSelectedSemesterKey => set({ scheduleSelectedSemesterKey }),
  setScheduleViewMode: scheduleViewMode => set({ scheduleViewMode }),
  setScheduleLayerFilter: filter =>
    set(state => ({
      scheduleLayerFilter:
        typeof filter === 'function'
          ? (
              filter as (prev: {
                course: boolean
                activity: boolean
                ddl: boolean
                exam: boolean
              }) => { course: boolean; activity: boolean; ddl: boolean; exam: boolean }
            )(state.scheduleLayerFilter)
          : { ...state.scheduleLayerFilter, ...filter }
    })),
  setScheduleExpandNoonSlot: scheduleExpandNoonSlot => set({ scheduleExpandNoonSlot }),
  setScheduleEventsCache: scheduleEventsCache => set({ scheduleEventsCache }),
  setScheduleSnapshot: scheduleSnapshot =>
    set({
      scheduleSnapshot: scheduleSnapshot
        ? {
            ...scheduleSnapshot,
            events: scheduleSnapshot.events.slice(0, 1500)
          }
        : null
    }),
  setSelectedScheduleDate: selectedScheduleDate => set({ selectedScheduleDate }),
  applyPlannerSnapshot: snapshot =>
    set({
      manualTodos: snapshot.manualTodos || [],
      todoCompletedIds: snapshot.todoCompletedIds || {},
      journalByDate: snapshot.journals || {},
      lastJournalCloudSyncAt: snapshot.lastCloudSyncAt,
      plannerHydrated: true
    }),
  upsertJournalEntry: input => {
    if (!isValidDateKey(input.dateKey)) return
    set(state => {
      const existing = state.journalByDate[input.dateKey]
      const now = Date.now()
      const nextMood = input.mood === null ? undefined : (input.mood ?? existing?.mood)
      const nextTags = Array.isArray(input.tags) ? normalizeJournalTags(input.tags) : existing?.tags ?? []
      const candidate: DailyJournalEntry = {
        dateKey: input.dateKey,
        content: String(input.content || ''),
        ...(nextMood ? { mood: nextMood } : {}),
        tags: nextTags,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      }
      const nextMap = { ...state.journalByDate }
      if (hasJournalContent(candidate)) nextMap[input.dateKey] = candidate
      else delete nextMap[input.dateKey]
      return { journalByDate: nextMap }
    })
    void getPlannerBridge()
      ?.upsertJournal(input)
      .catch(() => undefined)
  },
  appendJournalSnippet: input => {
    if (!isValidDateKey(input.dateKey)) return
    const snippet = String(input.snippet || '').trim()
    if (!snippet) return
    const existing = get().journalByDate[input.dateKey]
    const mergedContent = existing?.content?.trim()
      ? `${existing.content.trimEnd()}\n\n${snippet}`
      : snippet
    const mergedTags = normalizeJournalTags([...(existing?.tags ?? []), ...(input.tags ?? [])])
    get().upsertJournalEntry({
      dateKey: input.dateKey,
      content: mergedContent,
      mood: input.mood ?? existing?.mood,
      tags: mergedTags
    })
  },
  deleteJournalEntry: dateKey => {
    set(state => {
      if (!state.journalByDate[dateKey]) return {}
      const next = { ...state.journalByDate }
      delete next[dateKey]
      return { journalByDate: next }
    })
    void getPlannerBridge()
      ?.deleteJournal(dateKey)
      .catch(() => undefined)
  },
  toggleTodoCompleted: (id, completed) => {
    set(state => {
      const manualIdx = state.manualTodos.findIndex(t => t.id === id)
      if (manualIdx >= 0) {
        const nextManual = state.manualTodos.map(t =>
          t.id === id
            ? {
                ...t,
                completed: completed ?? !t.completed,
                completedAt: (completed ?? !t.completed) ? Date.now() : undefined,
                updatedAt: Date.now()
              }
            : t
        )
        return { manualTodos: nextManual }
      }
      const nextVal = completed ?? !state.todoCompletedIds[id]
      const nextMap = { ...state.todoCompletedIds }
      if (nextVal) nextMap[id] = true
      else delete nextMap[id]
      return { todoCompletedIds: nextMap }
    })
    void getPlannerBridge()
      ?.toggleTodo(id, completed)
      .catch(() => undefined)
  },
  addManualTodo: (title, dueAt, courseName) => {
    const trimmed = title.trim()
    if (!trimmed) return
    set(state => {
      const now = Date.now()
      const item: TodoItem = {
        id: `manual_${now}_${Math.random().toString(36).slice(2, 7)}`,
        title: trimmed,
        courseName: courseName?.trim() || undefined,
        dueAt: dueAt?.trim() || undefined,
        source: 'manual',
        completed: false,
        createdAt: now,
        updatedAt: now
      }
      return { manualTodos: [item, ...state.manualTodos].slice(0, 300) }
    })
    void getPlannerBridge()
      ?.addTodo({ title: trimmed, dueAt, courseName })
      .then(res => {
        if (res?.ok && res.snapshot) {
          get().applyPlannerSnapshot(res.snapshot)
        }
      })
      .catch(() => undefined)
  },
  removeManualTodo: id => {
    set(state => ({
      manualTodos: state.manualTodos.filter(t => t.id !== id)
    }))
    void getPlannerBridge()
      ?.removeTodo(id)
      .catch(() => undefined)
  },
  setDdlReminderEnabled: ddlReminderEnabled => set({ ddlReminderEnabled }),
  setDdlReminderHoursBefore: ddlReminderHoursBefore =>
    set({ ddlReminderHoursBefore: Math.max(1, Math.min(168, ddlReminderHoursBefore)) }),
  markTodosNotified: keys =>
    set(state => {
      if (keys.length === 0) return {}
      const now = Date.now()
      const next = { ...state.notifiedTodoKeys }
      for (const k of keys) next[k] = now
      // 只保留最近 30 天记录，避免无限膨胀
      const cutoff = now - 30 * 24 * 3600 * 1000
      for (const [k, ts] of Object.entries(next)) {
        if (ts < cutoff) delete next[k]
      }
      return { notifiedTodoKeys: next }
    })
})
