import { DropdownSelect, TriCheckbox } from '../../../components/widgets'
import { usePresenceTransition } from '../../../components/FloatingDock'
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
  courseEventsCount: number
  activityEventsCount: number
  ddlEventsCount: number
  examEventsCount: number
  alarmMinutesBefore: number
  setAlarmMinutesBefore: (v: number) => void
  alarmDdlHoursBefore: number
  setAlarmDdlHoursBefore: (v: number) => void
  exportedPath: string | null
  exportCount: number
  exporting: boolean
  onExport: () => void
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
  courseEventsCount,
  activityEventsCount,
  ddlEventsCount,
  examEventsCount,
  alarmMinutesBefore,
  setAlarmMinutesBefore,
  alarmDdlHoursBefore,
  setAlarmDdlHoursBefore,
  exportedPath,
  exportCount,
  exporting,
  onExport
}: ScheduleExportModalProps) {
  const { rendered, visible } = usePresenceTransition(isOpen, 240)
  if (!rendered) return null

  return (
    <div
      className={`ui-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 ${
        visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      }`}
      onClick={onClose}
    >
      <div
        data-state={visible ? 'open' : 'closed'}
        className={`ui-modal-card w-full max-w-md rounded-3xl border border-bd bg-surface-1 p-6 shadow-xl space-y-5 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-bd pb-3">
          <h3 className="text-base font-bold text-text-1">🗓️ 导出为标准日历 (.ics)</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-text-3 hover:text-text-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <p className="text-xs text-text-3 leading-relaxed">
          导出的 RFC 5545 iCalendar 文件原生支持 Apple Calendar、Outlook、Google 日历及 Android 手机日历同步。
        </p>

        <div className="space-y-2 rounded-2xl bg-surface-2/60 p-3 border border-bd text-xs">
          <button
            type="button"
            role="checkbox"
            aria-checked={includeCourses}
            onClick={() => setIncludeCourses(!includeCourses)}
            className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              includeCourses
                ? 'border-accent/40 bg-accent/5 text-text-1'
                : 'border-transparent bg-transparent text-text-2 hover:bg-surface-2'
            }`}
          >
            <TriCheckbox state={includeCourses ? 'all' : 'none'} />
            <span className="font-medium">
              包含教务排课 ({courseEventsCount} 节)
            </span>
          </button>

          <button
            type="button"
            role="checkbox"
            aria-checked={includeActivities}
            onClick={() => setIncludeActivities(!includeActivities)}
            className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              includeActivities
                ? 'border-accent/40 bg-accent/5 text-text-1'
                : 'border-transparent bg-transparent text-text-2 hover:bg-surface-2'
            }`}
          >
            <TriCheckbox state={includeActivities ? 'all' : 'none'} />
            <span className="font-medium">
              包含学术讲座与校园活动 ({activityEventsCount} 场)
            </span>
          </button>

          <button
            type="button"
            role="checkbox"
            aria-checked={includeDdl}
            onClick={() => setIncludeDdl(!includeDdl)}
            className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              includeDdl
                ? 'border-accent/40 bg-accent/5 text-text-1'
                : 'border-transparent bg-transparent text-text-2 hover:bg-surface-2'
            }`}
          >
            <TriCheckbox state={includeDdl ? 'all' : 'none'} />
            <span className="font-medium">
              包含 Canvas 作业截止时间 ({ddlEventsCount} 项)
            </span>
          </button>

          <button
            type="button"
            role="checkbox"
            aria-checked={includeExams}
            onClick={() => setIncludeExams(!includeExams)}
            className={`w-full flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              includeExams
                ? 'border-accent/40 bg-accent/5 text-text-1'
                : 'border-transparent bg-transparent text-text-2 hover:bg-surface-2'
            }`}
          >
            <TriCheckbox state={includeExams ? 'all' : 'none'} />
            <span className="font-medium flex items-center gap-1.5 flex-wrap">
              <span>包含考试日程 ({examEventsCount} 场)</span>
              <span className="rounded bg-rose-500/15 px-1.5 py-0.2 text-3xs font-semibold text-rose-600 dark:text-rose-400">
                考前 24h & 2h 提醒
              </span>
            </span>
          </button>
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

        {exportedPath && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400">
            <div className="font-semibold">✓ 已成功导出 {exportCount} 项日程与作业！</div>
            <div className="mt-1 font-mono text-3xs truncate">{exportedPath}</div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-bd px-4 py-2 text-xs font-medium text-text-2 hover:bg-surface-2 cursor-pointer transition-all"
          >
            关闭
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={onExport}
            className="rounded-xl bg-accent px-5 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50 cursor-pointer shadow-xs transition-all"
          >
            {exporting ? '正在生成…' : '立即导出 .ics'}
          </button>
        </div>
      </div>
    </div>
  )
}
