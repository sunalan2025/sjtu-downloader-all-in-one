/**
 * 课表与日程管理 IPC 处理器
 */
import { ipcMain, dialog, type BrowserWindow } from 'electron'
import type Electron from 'electron'
import { writeFileSync } from 'node:fs'
import type {
  CampusActivityChannel,
  CampusActivityDiscoveryResult,
  CampusActivityItem,
  ScheduleEvent,
  ScheduleFetchProgressPayload,
  IcsExportOptions,
  ScheduleFetchResult,
  IcsExportResult,
  JiaowuScheduleResult
} from '../../shared/types'
import {
  fetchAllScheduleEvents,
  fetchCollectedActivities,
  fetchJiaowuSchedule,
  fetchPublicActivities
} from './schedule-fetcher'
import { generateIcsWithStats } from './ics-generator'
import { getPlannerStore } from '../planner/planner-store'
import { validateIpcSender, DEFAULT_UNTRUSTED_IPC_ERROR } from '../utils/ipc-guard'

let appSession: Electron.Session | null = null
let mainWindowGetter: (() => BrowserWindow | null) | null = null


export function registerScheduleHandlers(
  ses: Electron.Session,
  getMainWindow: () => BrowserWindow | null
): void {
  appSession = ses
  mainWindowGetter = getMainWindow

  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return listener(event, ...args)
    })

  handle(
    'schedule:fetch-events',
    async (
      _e,
      options?: { startDate?: string; endDate?: string; requestId?: string }
    ): Promise<ScheduleFetchResult> => {
      if (!appSession) {
        return { ok: false, events: [], error: '未初始化 Session' }
      }
      const reqId = options?.requestId
      const onProgress = reqId
        ? (payload: Omit<ScheduleFetchProgressPayload, 'requestId'>) => {
            try {
              const win = mainWindowGetter ? mainWindowGetter() : null
              if (win && !win.isDestroyed()) {
                win.webContents.send('schedule:events-progress', { ...payload, requestId: reqId })
              }
            } catch {
              /* ignore destroyed window send failures */
            }
          }
        : undefined
      return fetchAllScheduleEvents(appSession, options, onProgress)
    }
  )

  handle(
    'schedule:fetch-jiaowu',
    async (_e, xnm?: string, xqm?: string): Promise<JiaowuScheduleResult> => {
      if (!appSession) {
        return {
          ok: false,
          xnm: xnm || '2026',
          xqm: xqm || '3',
          termTitle: '',
          courses: [],
          error: '未初始化 Session'
        }
      }
      return fetchJiaowuSchedule(appSession, xnm, xqm)
    }
  )

  handle(
    'schedule:export-ics',
    async (
      _e,
      options: IcsExportOptions,
      events: ScheduleEvent[]
    ): Promise<IcsExportResult> => {
      try {
        // [P2-15 安全加固] 不接受渲染端传入任意系统路径，统一由原生系统保存对话框由用户显式选定 .ics 目标路径
        const win = mainWindowGetter ? mainWindowGetter() : null
        const now = new Date()
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
        const defName = `SJTU-课表与日程-${todayStr}.ics`
        const dialogOpts: Electron.SaveDialogOptions = {
          title: '导出标准日历文件 (.ics)',
          defaultPath: defName,
          filters: [
            { name: 'iCalendar 日历文件 (*.ics)', extensions: ['ics'] },
            { name: '所有文件 (*.*)', extensions: ['*'] }
          ]
        }
        const res = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts)

        if (res.canceled || !res.filePath) {
          return { ok: false, cancelled: true }
        }
        const targetPath = res.filePath

        const plannerSnap =
          options.includePersonalTodos || options.includeJournalSummary
            ? getPlannerStore().getSnapshot()
            : null
        const enrichedOptions: IcsExportOptions = {
          ...options,
          ...(options.includePersonalTodos && !options.personalTodos
            ? { personalTodos: plannerSnap?.manualTodos || [] }
            : {}),
          ...(options.includeJournalSummary && !options.journals
            ? { journals: plannerSnap?.journals || {} }
            : {})
        }

        const { content: icsText, count, skippedCount } = generateIcsWithStats(events, enrichedOptions)
        if (count === 0) {
          return { ok: false, error: '当前没有包含有效时间的日程可导出' }
        }
        writeFileSync(targetPath, icsText, 'utf-8')

        return {
          ok: true,
          path: targetPath,
          count,
          skippedCount
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false, error: msg }
      }
    }
  )

  handle(
    'schedule:discover-activities',
    async (
      _e,
      opts?: {
        channel?: CampusActivityChannel
        categoryId?: number
        keyword?: string
        onlyAvailable?: boolean
        page?: number
        perPage?: number
        forceRefresh?: boolean
      }
    ): Promise<CampusActivityDiscoveryResult> => {
      return fetchPublicActivities(appSession, opts)
    }
  )

  handle(
    'schedule:list-collected-activities',
    async (
      _e,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; items: CampusActivityItem[]; error?: string }> => {
      return fetchCollectedActivities(appSession, opts)
    }
  )
}
