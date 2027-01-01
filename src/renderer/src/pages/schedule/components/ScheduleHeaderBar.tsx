import type React from 'react'
import { useMemo, useRef, useState } from 'react'
import type { ScheduleViewMode } from '@shared/types'
import { DropdownSelect, type DropdownGroup } from '../../../components/widgets'
import { useClickOutside } from '../../../hooks/useClickOutside'
import { useAppStore } from '../../../store/app'
import { getTodayLocalDateKey } from '../calendar-utils'
import { getCurrentAcademicSemester } from '../schedule-helpers'
import {
  ScheduleGranularityControl,
  type ScheduleGranularity
} from './CalendarPrimitives'
import { TodoDuePicker } from './TodoDuePicker'

interface SemesterOption {
  key: string
  label: string
}

export interface ScheduleHeaderBarProps {
  selectedSemesterKey: string
  onSemesterChange: (key: string) => void
  semesters: SemesterOption[]
  viewMode: ScheduleViewMode
  onViewModeChange: (mode: ScheduleViewMode) => void
  activeGranularity?: ScheduleGranularity
  onSelectGranularity?: (granularity: ScheduleGranularity) => void
  pendingTodoCount?: number
  journalCount?: number
  isCurrentMode: boolean
  semesterTitle?: string
  studentName?: string
  studentId?: string
  selectedDateKey?: string | null
  onOpenExportModal: () => void
  onRefresh?: () => void
  loading?: boolean
  refreshing?: boolean
  jiaowuLoading?: boolean
  syncHint?: string | null
  hasPartialSync?: boolean
}

export function ScheduleHeaderBar({
  selectedSemesterKey,
  onSemesterChange,
  semesters,
  viewMode,
  onViewModeChange,
  activeGranularity,
  onSelectGranularity,
  pendingTodoCount = 0,
  journalCount = 0,
  isCurrentMode,
  semesterTitle,
  studentName,
  selectedDateKey,
  onOpenExportModal,
  onRefresh,
  loading = false,
  refreshing = false,
  jiaowuLoading = false,
  syncHint = null,
  hasPartialSync = false
}: ScheduleHeaderBarProps) {
  const addManualTodo = useAppStore(s => s.addManualTodo)
  const lastScheduleModeRef = useRef<Exclude<ScheduleViewMode, 'journal'>>(
    viewMode === 'journal' ? 'todo' : viewMode
  )
  if (viewMode !== 'journal') {
    lastScheduleModeRef.current = viewMode
  }

  // 顶栏右侧唯一「+ 新建日程」就近小浮窗状态
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newCourseName, setNewCourseName] = useState('')
  const [newDueAt, setNewDueAt] = useState(() => `${selectedDateKey || getTodayLocalDateKey()}T23:59`)
  const quickAddWrapRef = useRef<HTMLDivElement>(null)

  useClickOutside(quickAddWrapRef, () => setQuickAddOpen(false), {
    enabled: quickAddOpen,
    onEscape: () => setQuickAddOpen(false)
  })

  const currentTermLabel = semesterTitle?.trim() || getCurrentAcademicSemester().termCode
  const semesterGroups: DropdownGroup<string>[] = useMemo(
    () => [
      {
        label: '交我办与 Canvas · 实时同步',
        options: [{ value: 'current', label: `${currentTermLabel} · 当前学期实时同步` }]
      },
      {
        label: '教学信息服务网 · 历年课表',
        options: semesters.map(s => ({
          value: s.key,
          label: s.label
        }))
      }
    ],
    [semesters, currentTermLabel]
  )

  const isScheduleModule = viewMode !== 'journal'
  const showSemesterDropdown = viewMode === 'week' || viewMode === 'semester'
  const defaultDateKey = selectedDateKey || getTodayLocalDateKey()
  const resolvedGranularity: ScheduleGranularity =
    activeGranularity ??
    (viewMode === 'week' ? 'week' : viewMode === 'semester' ? 'semester' : 'month')

  const handleGranularitySelect = (next: ScheduleGranularity): void => {
    if (onSelectGranularity) {
      onSelectGranularity(next)
      return
    }
    if (next === 'week') {
      onViewModeChange('week')
    } else if (next === 'semester') {
      onViewModeChange('semester')
    } else {
      onViewModeChange('todo')
    }
  }

  const handleToggleQuickAdd = (): void => {
    setQuickAddOpen(prev => {
      const next = !prev
      if (next) {
        setNewDueAt(`${defaultDateKey}T23:59`)
      }
      return next
    })
  }

  const handleQuickAddSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!newTitle.trim()) return
    addManualTodo(
      newTitle.trim(),
      newDueAt.trim() || `${defaultDateKey}T23:59`,
      newCourseName.trim() || undefined
    )
    setNewTitle('')
    setNewCourseName('')
    setNewDueAt(`${defaultDateKey}T23:59`)
    setQuickAddOpen(false)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('app:toast', {
          detail: { message: '已添加到日程', type: 'success' }
        })
      )
    }
  }

  return (
    <div className="ui-toolbar md:grid md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center justify-between gap-3 sticky top-0 z-40">
      {/* 左侧：精简 2 大模块（日程视图 | 日记），周/学期粒度下紧跟紧凑学期选择器 */}
      <div className="flex items-center gap-2.5 min-w-0 justify-self-start">
        <div role="tablist" aria-label="日程模块切换" className="flex shrink-0 items-center rounded-xl bg-surface-3 p-1 shadow-2xs">
          <button
            type="button"
            role="tab"
            aria-selected={isScheduleModule}
            onClick={() => {
              if (!isScheduleModule) {
                onViewModeChange(lastScheduleModeRef.current || 'todo')
              }
            }}
            title={
              pendingTodoCount > 0
                ? `近 48 小时内有 ${pendingTodoCount} 项待办或考试临近截止`
                : '日程视图'
            }
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
              isScheduleModule
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-2'
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="17" rx="2.5" />
              <path d="M16 2v4M8 2v4M3 10h18" />
            </svg>
            <span>日程视图</span>
            {pendingTodoCount > 0 && (
              <span className="rounded-full bg-accent/15 px-1.5 py-0.2 font-mono text-3xs font-semibold text-accent">
                {pendingTodoCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={!isScheduleModule}
            onClick={() => {
              setQuickAddOpen(false)
              onViewModeChange('journal')
            }}
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
              !isScheduleModule
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-2'
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              <path d="M8 7h8M8 11h6" />
            </svg>
            <span>日记</span>
            {journalCount > 0 && (
              <span className="rounded-full bg-cyan-500/15 px-1.5 py-0.2 font-mono text-3xs font-semibold text-cyan-600 dark:text-cyan-400">
                {journalCount}
              </span>
            )}
          </button>
        </div>

        {showSemesterDropdown && (
          <div className="min-w-0 flex items-center">
            <DropdownSelect
              value={selectedSemesterKey}
              onChange={onSemesterChange}
              groups={semesterGroups}
              buttonClassName="font-semibold max-w-[190px] xl:max-w-[235px]"
              title="切换当前学期或历史官方排课"
            />
          </div>
        )}
      </div>

      {/* 中间固定锚点（Apple Calendar 风格）：周 | 月 | 年 | 学期，跨视图零水平位移 */}
      <div className="justify-self-center flex items-center justify-center">
        {isScheduleModule && (
          <ScheduleGranularityControl
            value={resolvedGranularity}
            onChange={handleGranularitySelect}
          />
        )}
      </div>

      {/* 右侧：非阻塞同步状态 / 重新同步 / 导出日历 / 唯一「+ 新建日程」主按钮与就近小浮窗 */}
      <div className="flex items-center justify-end gap-2 min-w-0 justify-self-end">
        {showSemesterDropdown && !isCurrentMode && studentName && (
          <div className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-bd bg-surface-1 px-2.5 py-1 text-2xs text-text-2 shadow-2xs">
            <span>{studentName}</span>
          </div>
        )}

        {syncHint ? (
          <div
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-1.5 rounded-xl border border-bd bg-surface-1 px-2.5 py-1 text-xs text-text-2 shadow-2xs select-none"
          >
            <span
              aria-hidden="true"
              className="h-3 w-3 rounded-full border-[1.75px] border-accent/30 border-t-accent animate-spin shrink-0"
            />
            <span className="whitespace-nowrap">{syncHint}</span>
          </div>
        ) : hasPartialSync && onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer whitespace-nowrap"
            title="部分数据源响应超时，点击重新同步"
          >
            <span>部分日程超时，点击重试</span>
          </button>
        ) : onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || refreshing || jiaowuLoading}
            aria-label="重新同步"
            title="重新同步"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-bd bg-surface-1 text-text-2 hover:border-bd-strong hover:text-text-1 hover:bg-surface-2 disabled:opacity-50 transition-all cursor-pointer shadow-2xs"
          >
            <svg
              viewBox="0 0 24 24"
              className={`h-3.5 w-3.5 ${refreshing || jiaowuLoading ? 'animate-spin' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
        ) : null}

        {(viewMode === 'todo' || viewMode === 'journal' || isCurrentMode) && (
          <button
            type="button"
            onClick={onOpenExportModal}
            className="ui-button inline-flex items-center gap-1.5 border border-bd bg-surface-1 font-medium text-text-2 hover:border-bd-strong hover:text-text-1 hover:bg-surface-2 transition-all cursor-pointer shadow-2xs"
            title={
              viewMode === 'journal'
                ? '导出学习手账与云盘同步'
                : '导出为 Apple/Outlook/Google 日历 (.ics)'
            }
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12m0 0l-4-4m4 4l4-4" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
            <span>{viewMode === 'journal' ? '导出手账' : '导出日历'}</span>
          </button>
        )}

        {isScheduleModule && (
          <div ref={quickAddWrapRef} className="relative">
            <button
              type="button"
              onClick={handleToggleQuickAdd}
              aria-expanded={quickAddOpen}
              aria-haspopup="dialog"
              className="ui-button inline-flex items-center gap-1.5 bg-accent text-white font-semibold hover:bg-accent/90 transition-all cursor-pointer shadow-2xs"
            >
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>新建日程</span>
            </button>

            {quickAddOpen && (
              <div
                role="dialog"
                aria-label="新建日程"
                className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(92vw,360px)] rounded-xl border border-bd-strong bg-surface-1 p-4 shadow-2xl space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-text-1">新建日程</h3>
                  <button
                    type="button"
                    onClick={() => setQuickAddOpen(false)}
                    aria-label="关闭新建弹窗"
                    className="rounded-lg p-1 text-xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
                  >
                    ✕
                  </button>
                </div>

                <form onSubmit={handleQuickAddSubmit} className="space-y-2.5">
                  <input
                    type="text"
                    autoFocus
                    value={newTitle}
                    onChange={e => setNewTitle(e.target.value)}
                    placeholder="输入日程、待办事项或备忘…"
                    className="w-full px-3 py-2 text-sm text-text-1 placeholder:text-text-4"
                  />
                  <input
                    type="text"
                    value={newCourseName}
                    onChange={e => setNewCourseName(e.target.value)}
                    placeholder="关联课程或分类标签（可选）"
                    className="w-full px-3 py-1.5 text-xs text-text-2 placeholder:text-text-4"
                  />
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <TodoDuePicker
                      value={newDueAt}
                      contextDateKey={defaultDateKey}
                      onChange={setNewDueAt}
                    />
                    <button
                      type="submit"
                      disabled={!newTitle.trim()}
                      className="rounded-xl bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      添加
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
