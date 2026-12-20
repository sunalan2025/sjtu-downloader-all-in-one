import { useState } from 'react'
import { DropdownSelect, TriCheckbox } from '../../../components/widgets'
import { usePresenceTransition } from '../../../components/FloatingDock'
import type { JournalExportOptions } from '@shared/types'

interface ScheduleExportModalProps {
  isOpen: boolean
  onClose: () => void
  includeCourses: boolean
  setIncludeCourses: (v: boolean) => void
  includeActivities: boolean
  setIncludeActivities: (v: boolean) => void
  includeDdl: boolean
  setIncludeDdl: (v: boolean) => void
  includeExams: boolean
  setIncludeExams: (v: boolean) => void
  includePersonalTodos: boolean
  setIncludePersonalTodos: (v: boolean) => void
  includeJournalSummary: boolean
  setIncludeJournalSummary: (v: boolean) => void
  courseEventsCount: number
  activityEventsCount: number
  ddlEventsCount: number
  examEventsCount: number
  personalTodosCount: number
  journalCount: number
  alarmMinutesBefore: number
  setAlarmMinutesBefore: (v: number) => void
  alarmDdlHoursBefore: number
  setAlarmDdlHoursBefore: (v: number) => void
  exportedPath: string | null
  exportCount: number
  exporting: boolean
  onExport: () => void
  activeDateKey?: string
  lastCloudSyncAt?: number
  onExportJournals?: (opts: Omit<JournalExportOptions, 'scheduleEvents'>) => Promise<void>
  onSyncPlannerCloud?: () => Promise<void>
}

export function ScheduleExportModal({
  isOpen,
  onClose,
  includeCourses,
  setIncludeCourses,
  includeActivities,
  setIncludeActivities,
  includeDdl,
  setIncludeDdl,
  includeExams,
  setIncludeExams,
  includePersonalTodos,
  setIncludePersonalTodos,
  includeJournalSummary,
  setIncludeJournalSummary,
  courseEventsCount,
  activityEventsCount,
  ddlEventsCount,
  examEventsCount,
  personalTodosCount,
  journalCount,
  alarmMinutesBefore,
  setAlarmMinutesBefore,
  alarmDdlHoursBefore,
  setAlarmDdlHoursBefore,
  exportedPath,
  exportCount,
  exporting,
  onExport,
  activeDateKey,
  lastCloudSyncAt,
  onExportJournals,
  onSyncPlannerCloud
}: ScheduleExportModalProps) {
  const { rendered, visible } = usePresenceTransition(isOpen, 240)
  const [modalMode, setModalMode] = useState<'ics' | 'journal'>('ics')
  const [journalScope, setJournalScope] = useState<'month' | 'all' | 'day'>('month')
  const [journalFormat, setJournalFormat] = useState<'md' | 'zip'>('zip')
  const [includeJournalContext, setIncludeJournalContext] = useState(true)
  const [journalBusy, setJournalBusy] = useState(false)
  const [cloudSyncing, setCloudSyncing] = useState(false)

  if (!rendered) return null

  const effectiveDateKey = activeDateKey || new Date().toISOString().slice(0, 10)
  const effectiveYearMonth = effectiveDateKey.slice(0, 7)

  const handleJournalExportClick = async () => {
    if (!onExportJournals || journalBusy) return
    setJournalBusy(true)
    try {
      await onExportJournals({
        format: journalFormat,
        scope: journalScope,
        dateKey: effectiveDateKey,
        yearMonth: effectiveYearMonth,
        includeCoursesAndTodos: includeJournalContext
      })
    } finally {
      setJournalBusy(false)
    }
  }

  const handleCloudSyncClick = async () => {
    if (!onSyncPlannerCloud || cloudSyncing) return
    setCloudSyncing(true)
    try {
      await onSyncPlannerCloud()
    } finally {
      setCloudSyncing(false)
    }
  }

  return (
    <div
      className={`ui-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 ${
        visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      }`}
      onClick={onClose}
    >
      <div
        data-state={visible ? 'open' : 'closed'}
        className={`ui-modal-card w-full max-w-md rounded-3xl border border-bd bg-surface-1 p-6 shadow-xl space-y-4 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-bd pb-3">
          <h3 className="text-base font-bold text-text-1">
            {modalMode === 'ics' ? '🗓️ 导出日历与手账' : '📓 导出学习手账与云盘同步'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-text-3 hover:text-text-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* 单一模式切换条（同框不分裂出口） */}
        <div role="tablist" className="grid grid-cols-2 rounded-xl bg-surface-3 p-1 text-xs font-medium">
          <button
            type="button"
            role="tab"
            aria-selected={modalMode === 'ics'}
            onClick={() => setModalMode('ics')}
            className={`rounded-lg py-1.5 transition-all cursor-pointer ${
              modalMode === 'ics' ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold' : 'text-text-3 hover:text-text-1'
            }`}
          >
            标准日历 (.ics)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modalMode === 'journal'}
            onClick={() => setModalMode('journal')}
            className={`rounded-lg py-1.5 transition-all cursor-pointer ${
              modalMode === 'journal' ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold' : 'text-text-3 hover:text-text-1'
            }`}
          >
            学习手账 & 云盘 ({journalCount})
          </button>
        </div>

        {modalMode === 'ics' ? (
          <>
            <p className="text-xs text-text-3 leading-relaxed">
              导出的 RFC 5545 iCalendar 文件原生支持 Apple Calendar、Outlook、Google 日历及 Android 手机日历同步。
            </p>

            <div className="space-y-1.5 rounded-2xl bg-surface-2/60 p-3 border border-bd text-xs max-h-60 overflow-y-auto">
              {[
                {
                  checked: includeCourses,
                  toggle: () => setIncludeCourses(!includeCourses),
                  label: `包含教务排课 (${courseEventsCount} 节)`
                },
                {
                  checked: includeActivities,
                  toggle: () => setIncludeActivities(!includeActivities),
                  label: `包含学术讲座与校园活动 (${activityEventsCount} 场)`
                },
                {
                  checked: includeDdl,
                  toggle: () => setIncludeDdl(!includeDdl),
                  label: `包含 Canvas 作业截止时间 (${ddlEventsCount} 项)`
                },
                {
                  checked: includeExams,
                  toggle: () => setIncludeExams(!includeExams),
                  label: `包含考试日程 (${examEventsCount} 场)`,
                  badge: '考前 24h & 2h 提醒'
                },
                {
                  checked: includePersonalTodos,
                  toggle: () => setIncludePersonalTodos(!includePersonalTodos),
                  label: `包含个人待办 (${personalTodosCount} 项)`
                },
                {
                  checked: includeJournalSummary,
                  toggle: () => setIncludeJournalSummary(!includeJournalSummary),
                  label: `附带每日日记摘要 (${journalCount} 篇)`
                }
              ].map((opt, idx) => (
                <button
                  key={idx}
                  type="button"
                  role="checkbox"
                  aria-checked={opt.checked}
                  onClick={opt.toggle}
                  className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                    opt.checked
                      ? 'border-accent/40 bg-accent/5 text-text-1'
                      : 'border-transparent bg-transparent text-text-2 hover:bg-surface-2'
                  }`}
                >
                  <TriCheckbox state={opt.checked ? 'all' : 'none'} />
                  <span className="font-medium flex items-center gap-1.5 flex-wrap">
                    <span>{opt.label}</span>
                    {opt.badge && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.2 text-3xs font-semibold text-rose-600 dark:text-rose-400">
                        {opt.badge}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-2xs text-text-3 block mb-1">上课提前提醒:</label>
                <DropdownSelect<number>
                  value={alarmMinutesBefore}
                  onChange={setAlarmMinutesBefore}
                  options={[
                    { value: 10, label: '提前 10 分钟' },
                    { value: 20, label: '提前 20 分钟' },
                    { value: 30, label: '提前 30 分钟' },
                    { value: 60, label: '提前 1 小时' }
                  ]}
                  className="w-full"
                  buttonClassName="w-full justify-between"
                  title="设置上课提前提醒时间"
                />
              </div>

              <div>
                <label className="text-2xs text-text-3 block mb-1">作业 DDL 提前提醒:</label>
                <DropdownSelect<number>
                  value={alarmDdlHoursBefore}
                  onChange={setAlarmDdlHoursBefore}
                  options={[
                    { value: 12, label: '提前 12 小时' },
                    { value: 24, label: '提前 24 小时' },
                    { value: 48, label: '提前 2 天' }
                  ]}
                  className="w-full"
                  buttonClassName="w-full justify-between"
                  title="设置作业截止提前提醒时间"
                />
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-4 text-xs">
            <p className="text-text-3 leading-relaxed">
              导出带标准化前置属性（兼容 Obsidian / Logseq）的学习手账，或直接将个人待办与日记同步至交大云盘。
            </p>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-2xs text-text-3 block mb-1">导出范围:</label>
                <DropdownSelect<'month' | 'all' | 'day'>
                  value={journalScope}
                  onChange={setJournalScope}
                  options={[
                    { value: 'month', label: `当月 (${effectiveYearMonth})` },
                    { value: 'all', label: `全部时期 (${journalCount} 篇)` },
                    { value: 'day', label: `选定日 (${effectiveDateKey})` }
                  ]}
                  className="w-full"
                  buttonClassName="w-full justify-between"
                />
              </div>

              <div>
                <label className="text-2xs text-text-3 block mb-1">导出格式:</label>
                <DropdownSelect<'zip' | 'md'>
                  value={journalFormat}
                  onChange={setJournalFormat}
                  options={[
                    { value: 'zip', label: '压缩包 (.zip)' },
                    { value: 'md', label: '单个文档 (.md)' }
                  ]}
                  className="w-full"
                  buttonClassName="w-full justify-between"
                />
              </div>
            </div>

            <button
              type="button"
              role="checkbox"
              aria-checked={includeJournalContext}
              onClick={() => setIncludeJournalContext(v => !v)}
              className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                includeJournalContext
                  ? 'border-accent/40 bg-accent/5 text-text-1'
                  : 'border-bd bg-surface-2/40 text-text-2 hover:bg-surface-2'
              }`}
            >
              <TriCheckbox state={includeJournalContext ? 'all' : 'none'} />
              <span className="font-medium">附带当日课程与待办完成记录</span>
            </button>

            <div className="rounded-2xl border border-bd bg-surface-2/50 p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-text-1">同步至交大云盘</div>
                <div className="mt-0.5 text-3xs text-text-3">
                  {lastCloudSyncAt
                    ? `上次同步：${new Date(lastCloudSyncAt).toLocaleString('zh-CN')}`
                    : '将待办与日记快照及 Markdown 存入个人云盘目录'}
                </div>
              </div>
              <button
                type="button"
                disabled={cloudSyncing || !onSyncPlannerCloud}
                onClick={() => void handleCloudSyncClick()}
                className="shrink-0 rounded-xl border border-accent/35 bg-accent/10 px-3 py-1.5 font-semibold text-accent hover:bg-accent/15 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {cloudSyncing ? '同步中…' : '立即同步'}
              </button>
            </div>
          </div>
        )}

        {exportedPath && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400">
            <div className="font-semibold">✓ 已成功导出 {exportCount} 条记录！</div>
            <div className="mt-1 font-mono text-3xs truncate">{exportedPath}</div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-bd px-4 py-2 text-xs font-medium text-text-2 hover:bg-surface-2 cursor-pointer transition-all"
          >
            关闭
          </button>
          {modalMode === 'ics' ? (
            <button
              type="button"
              disabled={exporting}
              onClick={onExport}
              className="rounded-xl bg-accent px-5 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50 cursor-pointer shadow-xs transition-all"
            >
              {exporting ? '正在生成…' : '立即导出 .ics'}
            </button>
          ) : (
            <button
              type="button"
              disabled={journalBusy || journalCount === 0 || !onExportJournals}
              onClick={() => void handleJournalExportClick()}
              className="rounded-xl bg-accent px-5 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50 cursor-pointer shadow-xs transition-all"
            >
              {journalBusy ? '正在打包…' : '导出学习手账'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
