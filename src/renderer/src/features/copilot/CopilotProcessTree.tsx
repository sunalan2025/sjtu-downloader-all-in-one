import { useMemo, useState } from 'react'
import type { AiToolTrace, AiToolTraceGroup } from '@shared/types'

const GROUP_LABELS: Record<AiToolTraceGroup, string> = {
  course: '检索课程与资料',
  schedule: '查询日程与考试',
  cloud: '查看云盘与传输',
  nav: '页面定位与确认',
  action: '提交下载与导出'
}

/** 兼容历史持久化会话：按工具名补全任务阶段分组 */
export function resolveTraceGroup(trace: AiToolTrace): AiToolTraceGroup {
  if (trace.group) return trace.group
  switch (trace.name) {
    case 'query_schedule':
      return 'schedule'
    case 'list_cloud_drive':
    case 'get_transfer_status':
      return 'cloud'
    case 'navigate_app':
    case 'ask_user_question':
      return 'nav'
    case 'queue_download':
    case 'control_transfer':
    case 'export_markdown_note':
      return 'action'
    default:
      return 'course'
  }
}

export interface GroupedToolSegment {
  key: string
  group: AiToolTraceGroup
  title: string
  traces: AiToolTrace[]
}

/** 将连续相同阶段的工具调用归并成阶段节点，保持真实执行时序 */
export function groupToolTracesByPhase(traces: AiToolTrace[]): GroupedToolSegment[] {
  const segments: GroupedToolSegment[] = []
  for (const tr of traces) {
    const group = resolveTraceGroup(tr)
    const last = segments[segments.length - 1]
    if (last && last.group === group) {
      last.traces.push(tr)
    } else {
      segments.push({
        key: `${group}_${segments.length}`,
        group,
        title: GROUP_LABELS[group],
        traces: [tr]
      })
    }
  }
  return segments
}

function formatDurationMs(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** 严格垂直居中的 12x12 内联折叠箭头（替代基线偏移的 Unicode 符号） */
export function CenteredChevron({
  expanded,
  className = ''
}: {
  expanded: boolean
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 transition-transform duration-150 ${expanded ? 'rotate-180' : 'rotate-0'} ${className}`}
    >
      <path d="M4.25 6.25L8 10l3.75-3.75" />
    </svg>
  )
}

function TraceGroupIcon({ group }: { group: AiToolTraceGroup }) {
  switch (group) {
    case 'schedule':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3 shrink-0 text-text-4" aria-hidden="true">
          <rect x="2.2" y="3.2" width="11.6" height="10.6" rx="2" />
          <path d="M5.2 2v2.4M10.8 2v2.4M2.4 6.6h11.2" strokeLinecap="round" />
        </svg>
      )
    case 'cloud':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3 shrink-0 text-text-4" aria-hidden="true">
          <path d="M4.5 12h7.2a2.5 2.5 0 0 0 .3-4.98A3.6 3.6 0 0 0 5.1 6.1a2.7 2.7 0 0 0-.6 5.9Z" strokeLinejoin="round" />
        </svg>
      )
    case 'action':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3 shrink-0 text-text-4" aria-hidden="true">
          <path d="M8 2.5v7.2m0 0L5.3 7m2.7 2.7L10.7 7M3 12.5h10" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'nav':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3 shrink-0 text-text-4" aria-hidden="true">
          <path d="M3 8h10M9.2 4.2 13 8l-3.8 3.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'course':
    default:
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3 shrink-0 text-text-4" aria-hidden="true">
          <path d="M3.2 3.2h9.6v9.6H3.2z" rx="1.5" strokeLinejoin="round" />
          <path d="M5.5 6.2h5M5.5 8.6h5M5.5 11h3" strokeLinecap="round" />
        </svg>
      )
  }
}

export interface CopilotProcessTreeProps {
  /** 本轮工具调用轨迹 */
  traces: AiToolTrace[]
  /** 是否正在执行中 */
  isLive?: boolean
  /** 总耗时（秒） */
  elapsedSec?: number
  /** 纯思考耗时（秒，仅无工具调用时使用） */
  thinkingSec?: number
  /** 纯推理场景的原始思考文本（有工具时不渲染） */
  thinking?: string
  /** 当前状态文案（如正在整理记忆） */
  liveStatus?: string | null
}

/**
 * 截图同款 3 层可折叠主要流程树：
 * - 执行中：仅显示单行动态状态（可手动点开查看已完成步骤，绝不刷屏）；
 * - 有工具调用完成后：默认收起为单行「已执行 X 秒 ⌄」，展开后按任务阶段归组，点单项展开浅灰结果预览框，不展示冗长思维全文；
 * - 无工具纯问答：保留极简「已思考 X 秒」折叠行，不默认摊开思维长文。
 */
export function CopilotProcessTree({
  traces,
  isLive = false,
  elapsedSec,
  thinkingSec,
  thinking,
  liveStatus
}: CopilotProcessTreeProps) {
  const [treeExpanded, setTreeExpanded] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({})
  const [thinkingExpanded, setThinkingExpanded] = useState(false)

  const segments = useMemo(() => groupToolTracesByPhase(traces), [traces])
  const hasTools = traces.length > 0

  // 1. 执行中（方案 2）：只展示单行动态状态；若已有步骤记录，支持手动点开查看
  if (isLive) {
    const runningTool = [...traces].reverse().find(t => t.status === 'running')
    const sec = Math.max(1, Math.round(elapsedSec ?? 1))
    const statusText = runningTool
      ? `正在${runningTool.label.replace(/^正在/, '')}… ${sec} 秒`
      : liveStatus
        ? `${liveStatus} ${sec} 秒`
        : hasTools
          ? `正在整理结果… ${sec} 秒`
          : `正在思考… ${sec} 秒`

    return (
      <div className="space-y-1.5">
        <div className="flex items-center">
          {hasTools ? (
            <button
              type="button"
              onClick={() => setTreeExpanded(v => !v)}
              className="inline-flex items-center gap-1.5 text-2xs text-text-3 hover:text-text-2 transition-colors cursor-pointer select-none leading-none"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent animate-pulse" />
              <span className="leading-snug">{statusText}</span>
              <CenteredChevron expanded={treeExpanded} />
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 text-2xs text-text-3 select-none leading-none">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent animate-pulse" />
              <span className="leading-snug">{statusText}</span>
            </div>
          )}
        </div>

        {hasTools && treeExpanded && (
          <ProcessSegmentsList
            segments={segments}
            collapsedGroups={collapsedGroups}
            expandedItems={expandedItems}
            onToggleGroup={key => setCollapsedGroups(prev => ({ ...prev, [key]: !prev[key] }))}
            onToggleItem={id => setExpandedItems(prev => ({ ...prev, [id]: !prev[id] }))}
          />
        )}
      </div>
    )
  }

  // 2. 已完成且有工具调用：默认收起为单行「已执行 X 秒」，展开后呈 3 层主要流程树，不展示原始思维全文
  if (hasTools) {
    const summaryLabel = elapsedSec
      ? `已执行 ${elapsedSec} 秒`
      : thinkingSec
        ? `已执行 ${thinkingSec} 秒`
        : `已执行 ${traces.length} 步操作`

    return (
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={() => setTreeExpanded(v => !v)}
          className="inline-flex items-center gap-1 text-2xs text-text-3 hover:text-text-2 transition-colors cursor-pointer select-none leading-none"
        >
          <span className="leading-snug">{summaryLabel}</span>
          <CenteredChevron expanded={treeExpanded} />
        </button>

        {treeExpanded && (
          <ProcessSegmentsList
            segments={segments}
            collapsedGroups={collapsedGroups}
            expandedItems={expandedItems}
            onToggleGroup={key => setCollapsedGroups(prev => ({ ...prev, [key]: !prev[key] }))}
            onToggleItem={id => setExpandedItems(prev => ({ ...prev, [id]: !prev[id] }))}
          />
        )}
      </div>
    )
  }

  // 3. 无工具调用的纯推理问答：保留极简「已思考 X 秒」折叠行（默认收起）
  if (thinking) {
    const label = thinkingSec ? `已思考 ${thinkingSec} 秒` : '已思考'
    return (
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={() => setThinkingExpanded(v => !v)}
          className="inline-flex items-center gap-1 text-2xs text-text-3 hover:text-text-2 transition-colors cursor-pointer select-none leading-none"
        >
          <span className="leading-snug">{label}</span>
          <CenteredChevron expanded={thinkingExpanded} />
        </button>
        {thinkingExpanded && (
          <div className="max-h-56 overflow-y-auto rounded-lg border border-bd bg-surface-1/70 px-3 py-2 text-2xs leading-relaxed text-text-3 whitespace-pre-wrap break-words">
            {thinking}
          </div>
        )}
      </div>
    )
  }

  return null
}

function ProcessSegmentsList({
  segments,
  collapsedGroups,
  expandedItems,
  onToggleGroup,
  onToggleItem
}: {
  segments: GroupedToolSegment[]
  collapsedGroups: Record<string, boolean>
  expandedItems: Record<string, boolean>
  onToggleGroup: (key: string) => void
  onToggleItem: (id: string) => void
}) {
  return (
    <div className="ml-1.5 space-y-2 border-l border-bd pl-3 py-0.5">
      {segments.map(seg => {
        const groupOpen = !collapsedGroups[seg.key]
        return (
          <div key={seg.key} className="space-y-1.5">
            <button
              type="button"
              onClick={() => onToggleGroup(seg.key)}
              className="inline-flex items-center gap-1 text-2xs font-medium text-text-2 hover:text-text-1 transition-colors cursor-pointer select-none leading-none"
            >
              <span className="leading-snug">
                {seg.title}
                {seg.traces.length > 1 ? ` · ${seg.traces.length} 项` : ''}
              </span>
              <CenteredChevron expanded={groupOpen} />
            </button>

            {groupOpen && (
              <div className="space-y-1.5 pl-1">
                {seg.traces.map(tr => {
                  const hasPreview = Boolean(tr.outputPreview)
                  const itemOpen = Boolean(expandedItems[tr.id])
                  const durationLabel = formatDurationMs(tr.durationMs)
                  const isError = tr.status === 'error'
                  const isRunning = tr.status === 'running'
                  return (
                    <div key={tr.id} className="space-y-1">
                      {hasPreview ? (
                        <button
                          type="button"
                          onClick={() => onToggleItem(tr.id)}
                          className="group inline-flex max-w-full items-center gap-1.5 text-left text-2xs text-text-3 hover:text-text-1 transition-colors cursor-pointer select-none leading-none"
                        >
                          <TraceGroupIcon group={seg.group} />
                          <span
                            className={`truncate leading-snug ${
                              isError ? 'text-rose-500' : isRunning ? 'animate-pulse text-text-2' : ''
                            }`}
                          >
                            {tr.label}
                          </span>
                          {durationLabel && (
                            <span className="shrink-0 font-mono text-3xs text-text-4">{durationLabel}</span>
                          )}
                          <CenteredChevron expanded={itemOpen} />
                        </button>
                      ) : (
                        <div className="inline-flex max-w-full items-center gap-1.5 text-2xs text-text-3 select-none leading-none">
                          <TraceGroupIcon group={seg.group} />
                          <span
                            className={`truncate leading-snug ${
                              isError ? 'text-rose-500' : isRunning ? 'animate-pulse text-text-2' : ''
                            }`}
                          >
                            {tr.label}
                          </span>
                          {durationLabel && (
                            <span className="shrink-0 font-mono text-3xs text-text-4">{durationLabel}</span>
                          )}
                        </div>
                      )}

                      {hasPreview && itemOpen && (
                        <div className="rounded-lg border border-bd bg-surface-1/85 px-3 py-2 font-mono text-3xs leading-relaxed text-text-2 whitespace-pre-wrap break-words max-h-48 overflow-y-auto select-text">
                          {tr.outputPreview}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
