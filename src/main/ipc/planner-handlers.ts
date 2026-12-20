import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import type {
  AiProviderPreset,
  JournalExportOptions,
  JournalExportResult,
  JournalMood,
  PersonalPlannerSnapshot,
  PlannerCloudSyncResult,
  ScheduleEvent,
  TodoItem
} from '../../shared/types'
import { getPlannerStore } from '../planner/planner-store'
import { buildJournalExportPayload } from '../planner/journal-export'
import { syncPlannerWithCloud } from '../planner/cloud-sync'
import { generateDailyJournalReviewDraft } from '../planner/journal-ai-draft'
import { DEFAULT_UNTRUSTED_IPC_ERROR, validateIpcSender } from '../utils/ipc-guard'

let mainWindowGetter: (() => BrowserWindow | null) | null = null

export function broadcastPlannerChanged(snapshot?: PersonalPlannerSnapshot): void {
  const win = mainWindowGetter ? mainWindowGetter() : null
  if (!win || win.isDestroyed()) return
  const payload = snapshot ?? getPlannerStore().getSnapshot()
  try {
    win.webContents.send('planner:changed', payload)
  } catch {
    /* ignore */
  }
}

export function registerPlannerHandlers(getMainWindow: () => BrowserWindow | null): void {
  mainWindowGetter = getMainWindow

  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return listener(event, ...args)
    })

  handle('planner:load', (): { ok: boolean; snapshot: PersonalPlannerSnapshot } => {
    return { ok: true, snapshot: getPlannerStore().getSnapshot() }
  })

  handle(
    'planner:migrate-from-renderer',
    (
      _e,
      legacy: { manualTodos?: TodoItem[]; todoCompletedIds?: Record<string, boolean> }
    ): { ok: boolean; snapshot: PersonalPlannerSnapshot; migrated: boolean } => {
      const res = getPlannerStore().migrateFromRenderer(legacy || {})
      if (res.migrated) broadcastPlannerChanged(res.snapshot)
      return { ok: true, ...res }
    }
  )

  handle(
    'planner:upsert-journal',
    (
      _e,
      input: { dateKey: string; content: string; mood?: JournalMood | null; tags?: string[] }
    ): { ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string } => {
      try {
        const snapshot = getPlannerStore().upsertJournal(input)
        broadcastPlannerChanged(snapshot)
        return { ok: true, snapshot }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  handle(
    'planner:append-journal',
    (
      _e,
      input: { dateKey: string; snippet: string; mood?: JournalMood; tags?: string[] }
    ): { ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string } => {
      try {
        const res = getPlannerStore().appendJournal(input)
        broadcastPlannerChanged(res.snapshot)
        return { ok: true, snapshot: res.snapshot }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  handle(
    'planner:delete-journal',
    (_e, dateKey: string): { ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string } => {
      try {
        const snapshot = getPlannerStore().deleteJournal(dateKey)
        broadcastPlannerChanged(snapshot)
        return { ok: true, snapshot }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  handle(
    'planner:add-todo',
    (
      _e,
      input: { id?: string; title: string; dueAt?: string; courseName?: string; completed?: boolean }
    ): { ok: boolean; snapshot?: PersonalPlannerSnapshot; todo?: TodoItem; error?: string } => {
      try {
        const res = getPlannerStore().addOrUpdateManualTodo(input)
        broadcastPlannerChanged(res.snapshot)
        return { ok: true, snapshot: res.snapshot, todo: res.todo }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  handle(
    'planner:toggle-todo',
    (_e, payload: { id: string; completed?: boolean }): { ok: boolean; snapshot: PersonalPlannerSnapshot } => {
      const snapshot = getPlannerStore().toggleTodoCompleted(payload.id, payload.completed)
      broadcastPlannerChanged(snapshot)
      return { ok: true, snapshot }
    }
  )

  handle(
    'planner:remove-todo',
    (_e, id: string): { ok: boolean; snapshot: PersonalPlannerSnapshot } => {
      const snapshot = getPlannerStore().removeManualTodo(id)
      broadcastPlannerChanged(snapshot)
      return { ok: true, snapshot }
    }
  )

  handle(
    'planner:export-journals',
    async (_e, options: JournalExportOptions): Promise<JournalExportResult> => {
      try {
        const snapshot = getPlannerStore().getSnapshot()
        const built = buildJournalExportPayload(snapshot, options)
        if (built.count === 0) {
          return { ok: false, error: '当前所选范围暂无可导出的每日日记' }
        }
        const win = mainWindowGetter ? mainWindowGetter() : null
        const filters =
          options.format === 'zip'
            ? [{ name: 'ZIP 手账归档包 (*.zip)', extensions: ['zip'] }]
            : [{ name: 'Markdown 文档 (*.md)', extensions: ['md'] }]
        const dialogOpts: Electron.SaveDialogOptions = {
          title: '导出学习手账与每日日记',
          defaultPath: built.defaultFileName,
          filters: [...filters, { name: '所有文件 (*.*)', extensions: ['*'] }]
        }
        const res = win ? await dialog.showSaveDialog(win, dialogOpts) : await dialog.showSaveDialog(dialogOpts)
        if (res.canceled || !res.filePath) {
          return { ok: false, cancelled: true }
        }
        if (typeof built.content === 'string') {
          writeFileSync(res.filePath, built.content, 'utf-8')
        } else {
          writeFileSync(res.filePath, built.content)
        }
        return { ok: true, path: res.filePath, count: built.count }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  handle(
    'planner:sync-cloud',
    async (
      _e,
      opts?: { cloudDestRoot?: string; scheduleEvents?: ScheduleEvent[] }
    ): Promise<PlannerCloudSyncResult> => {
      const res = await syncPlannerWithCloud(opts)
      if (res.ok && res.snapshot) {
        broadcastPlannerChanged(res.snapshot)
      }
      return res
    }
  )

  handle(
    'planner:draft-journal-review',
    async (
      _e,
      payload: {
        dateKey: string
        courses: ScheduleEvent[]
        todos: TodoItem[]
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
      }
    ): Promise<{ ok: boolean; draftMarkdown?: string; model?: string; error?: string }> => {
      const snapshot = getPlannerStore().getSnapshot()
      return generateDailyJournalReviewDraft({
        dateKey: payload.dateKey,
        courses: payload.courses || [],
        todos: payload.todos || [],
        existingEntry: snapshot.journals[payload.dateKey],
        provider: payload.provider,
        endpointUrl: payload.endpointUrl,
        model: payload.model
      })
    }
  )
}
