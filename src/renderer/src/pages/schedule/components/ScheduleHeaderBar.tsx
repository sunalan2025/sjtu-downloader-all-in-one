import { useMemo } from 'react'
import type { ScheduleViewMode } from '@shared/types'
import { DropdownSelect, type DropdownGroup } from '../../../components/widgets'

interface SemesterOption {
  key: string
  label: string
}

interface ScheduleHeaderBarProps {
  selectedSemesterKey: string
  onSemesterChange: (key: string) => void
  semesters: SemesterOption[]
  viewMode: ScheduleViewMode
  onViewModeChange: (mode: ScheduleViewMode) => void
  pendingTodoCount?: number
  isCurrentMode: boolean
  studentName?: string
  studentId?: string
  onOpenExportModal: () => void
  onRefresh?: () => void
  loading?: boolean
  refreshing?: boolean
  jiaowuLoading?: boolean
}

export function ScheduleHeaderBar({
  selectedSemesterKey,
  onSemesterChange,
  semesters,
  viewMode,
  onViewModeChange,
  pendingTodoCount = 0,
  isCurrentMode,
  studentName,
  onOpenExportModal
}: ScheduleHeaderBarProps) {
  const semesterGroups: DropdownGroup<string>[] = useMemo(
    () => [
      {
        label: '交我办与 Canvas · 实时同步',
        options: [{ value: 'current', label: '2026-2027-1 · 当前学期实时同步' }]
      },
      {
        label: '教学信息服务网 · 历年课表',
        options: semesters.map(s => ({
          value: s.key,
          label: s.label
        }))
      }
    ],
    [semesters]
  )

  const showSemesterDropdown = viewMode !== 'todo'

  return (
    <div className="ui-toolbar justify-between sticky top-0 z-40">
      {/* 左侧：三主视图切换置前，周视图与学期视图模式下紧跟其后展示学期选择框 */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center rounded-xl bg-surface-3 p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => onViewModeChange('week')}
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer ${
              viewMode === 'week'
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-2'
            }`}
          >
            📅 周视图
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('semester')}
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer ${
              viewMode === 'semester'
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-2'
            }`}
          >
            🗓️ 学期视图
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('todo')}
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1.5 ${
              viewMode === 'todo'
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-2'
            }`}
          >
            <span>✓ 日历与待办</span>
            {pendingTodoCount > 0 && (
              <span className="rounded-full bg-accent/15 px-1.5 py-0.2 font-mono text-3xs font-semibold text-accent">
                {pendingTodoCount}
              </span>
            )}
          </button>
        </div>

        {showSemesterDropdown && (
          <div className="flex items-center gap-2">
            <DropdownSelect
              value={selectedSemesterKey}
              onChange={onSemesterChange}
              groups={semesterGroups}
              icon="🗓️"
              buttonClassName="font-semibold"
              title="切换当前学期或历史官方排课"
            />
          </div>
        )}
      </div>

      {/* 右侧：导出日历 / 历年学生信息 */}
      <div className="flex items-center gap-3">
        {showSemesterDropdown && !isCurrentMode && studentName && (
          <div className="hidden sm:inline-flex items-center gap-2 rounded-xl border border-bd bg-surface-1 px-3 py-1 text-2xs text-text-2 shadow-2xs">
            <span>👤 {studentName}</span>
          </div>
        )}

        {(viewMode === 'todo' || isCurrentMode) && (
          <button
            type="button"
            onClick={onOpenExportModal}
            className="ui-button inline-flex items-center gap-1.5 border border-bd bg-surface-1 font-medium text-text-2 hover:border-bd-strong hover:text-text-1 hover:bg-surface-2 transition-all cursor-pointer shadow-2xs"
            title="导出为 Apple/Outlook/Google 日历 (.ics)"
          >
            <span>🗓️</span>
            <span>导出日历</span>
          </button>
        )}
      </div>
    </div>
  )
}
