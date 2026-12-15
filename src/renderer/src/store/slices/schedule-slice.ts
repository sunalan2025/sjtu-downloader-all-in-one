import type { StateCreator } from 'zustand'
import type { ScheduleEvent, ScheduleViewMode, TodoItem } from '@shared/types'
import type { AppState } from '../app'

export interface ScheduleSlice {
  scheduleSelectedSemesterKey: string
  scheduleViewMode: ScheduleViewMode
  scheduleLayerFilter: { course: boolean; activity: boolean; ddl: boolean; exam: boolean }
  scheduleExpandNoonSlot: boolean
  scheduleEventsCache: ScheduleEvent[]
  todoCompletedIds: Record<string, boolean>
  manualTodos: TodoItem[]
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
  toggleTodoCompleted: (id: string, completed?: boolean) => void
  addManualTodo: (title: string, dueAt?: string, courseName?: string) => void
  removeManualTodo: (id: string) => void
  setDdlReminderEnabled: (enabled: boolean) => void
  setDdlReminderHoursBefore: (hours: number) => void
  markTodosNotified: (keys: string[]) => void
}

export const createScheduleSlice: StateCreator<AppState, [], [], ScheduleSlice> = set => ({
  scheduleSelectedSemesterKey: 'current',
  scheduleViewMode: 'week',
  scheduleLayerFilter: { course: true, activity: true, ddl: true, exam: true },
  scheduleExpandNoonSlot: false,
  scheduleEventsCache: [],
  todoCompletedIds: {},
  manualTodos: [],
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
  toggleTodoCompleted: (id, completed) =>
    set(state => {
      const manualIdx = state.manualTodos.findIndex(t => t.id === id)
      if (manualIdx >= 0) {
        const nextManual = state.manualTodos.map(t =>
          t.id === id
            ? {
                ...t,
                completed: completed ?? !t.completed,
                completedAt: (completed ?? !t.completed) ? Date.now() : undefined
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
    }),
  addManualTodo: (title, dueAt, courseName) =>
    set(state => {
      const trimmed = title.trim()
      if (!trimmed) return {}
      const item: TodoItem = {
        id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: trimmed,
        courseName: courseName?.trim() || undefined,
        dueAt: dueAt?.trim() || undefined,
        source: 'manual',
        completed: false,
        createdAt: Date.now()
      }
      return { manualTodos: [item, ...state.manualTodos].slice(0, 200) }
    }),
  removeManualTodo: id =>
    set(state => ({
      manualTodos: state.manualTodos.filter(t => t.id !== id)
    })),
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
