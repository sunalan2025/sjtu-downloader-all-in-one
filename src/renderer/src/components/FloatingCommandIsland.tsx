import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { DownloadMode, VideoQualityOption } from '@shared/types'
import { getDownloadActionLabels } from '@shared/utils'
import { useAppStore } from '../store/app'
import { Spinner } from './Spinner'
import { usePresenceTransition } from './FloatingDock'
import { IconBolt, IconClipboard, IconFileText, IconFilm, IconMusic, IconServer, IconSlides } from './Icons'

import type { VideoPerspective } from '@shared/types'
export type { VideoPerspective }

export interface CategorySelectionState {
  files?: boolean
  videos?: boolean
  assignments?: boolean
  pptPdf?: boolean
}

export interface SelectedSummary {
  courseCount?: number
  categoryCount?: number
  totalItems: number
  formattedSize: string
  filesCount?: number
  videoCount?: number
  assignCount?: number
  pptCount?: number
}

export interface FloatingCommandIslandProps {
  /** 选中汇总信息 */
  selectedSummary: SelectedSummary
  /** 是否处于单门课程视图（为 true 时左侧胶囊展示分类数而非课程数） */
  isSingleCourse?: boolean
  /** 是否隐藏中间的分类芯片组（极简模式） */
  hideCategoryChips?: boolean
  /** 分类激活状态（未传则默认全部激活） */
  categorySelection?: CategorySelectionState
  /** 分类激活切换回调 */
  onToggleCategory?: (category: 'files' | 'videos' | 'assignments' | 'pptPdf') => void
  /** 当前视频机位 */
  perspective?: VideoPerspective
  /** 存储目标模式（'local' | 'cloud' | 'both'） */
  downloadMode?: DownloadMode
  /** 触发立即下载主回调 */
  onStartDownload?: () => void
  /** 清空选择回调 */
  onClearSelection?: () => void
  /** 是否在点击最右侧主按钮时附带生成 AI 总结（纯选项开关，不直接触发任务） */
  includeAiSummary?: boolean
  /** 切换「附带 AI 总结」勾选芯片的回调 */
  onToggleIncludeAiSummary?: () => void
  /** 已选中的可生成 AI 总结项数量（去重后） */
  summarizableCount?: number
  /** 触发“仅批量生成 AI 总结（不下载原文件）”回调（收口在最右侧主按钮下拉菜单中） */
  onBatchAiSummarize?: () => void
  /** 批量 AI 总结进行中状态 */
  batchSummarizing?: boolean
  /** 视频画质与音频模式偏好（可受控覆盖） */
  videoQualityOption?: VideoQualityOption
  /** 本轮批量下载进度（done/downloading/uploading/failed/total 及 inflight 比例和）。
   *  由挂载方（NetdiskCourseExplorer）基于 batchTaskIds 计算注入；下载中时主按钮
   *  外圈渲染进度环并显示 done/total。
   *  不传（undefined）时维持纯 CTA 形态（历史行为）。 */
  batchProgress?: {
    done: number
    downloading: number
    uploading: number
    failed: number
    total: number
    /** 0..total 的已完成比例和（含小数），让环平滑推进 */
    inflight: number
  }
  /** 全局下载进行中状态（可由外部受控传入或自同步 store） */
  storeDownloading?: boolean
}

export const PERSPECTIVE_LABELS: Record<VideoPerspective, string> = {
  all: '双机位同时下载',
  teacher: '仅教师视角',
  ppt: '仅PPT投屏',
  audio: '纯音频 MP3'
}

/**
 * 现代 Apple HIG / Raycast 风格底栏智能指挥动作岛
 * 提供选中资源容量动态计量、分类快捷过滤及主执行下载入口。
 */
export function FloatingCommandIsland({
  selectedSummary,
  isSingleCourse = false,
  hideCategoryChips = false,
  categorySelection,
  onToggleCategory,
  perspective,
  downloadMode: _downloadMode,
  onStartDownload,
  onClearSelection,
  includeAiSummary = false,
  onToggleIncludeAiSummary,
  summarizableCount = 0,
  onBatchAiSummarize,
  batchSummarizing = false,
  videoQualityOption: propVideoQuality,
  batchProgress,
  storeDownloading: propStoreDownloading
}: FloatingCommandIslandProps): React.JSX.Element | null {
  // 内部状态（支持受控与非受控）
  const [internalCategorySelection, setInternalCategorySelection] = useState<CategorySelectionState>({
    files: true,
    videos: true,
    assignments: true,
    pptPdf: true
  })
  const [internalPerspective] = useState<VideoPerspective>('teacher')


  // 确定有效状态
  const activeCategoryState: CategorySelectionState = {
    files: categorySelection?.files ?? internalCategorySelection.files ?? true,
    videos: categorySelection?.videos ?? internalCategorySelection.videos ?? true,
    assignments: categorySelection?.assignments ?? internalCategorySelection.assignments ?? true,
    pptPdf: categorySelection?.pptPdf ?? internalCategorySelection.pptPdf ?? true
  }

  const storeVideoQuality = useAppStore((s) => s.videoQualityOption)
  const videoQualityOption = propVideoQuality ?? storeVideoQuality
  const globalPerspective = useAppStore((s) => s.videoPerspectivePreference)
  const currentPerspective = perspective ?? globalPerspective ?? internalPerspective
  const isAudioOnly = videoQualityOption === 'audio_only' || currentPerspective === 'audio'
  const activeTab = useAppStore((s) => s.activeTab)
  const islandRef = useRef<HTMLDivElement | null>(null)
  const [ctaMenuOpen, setCtaMenuOpen] = useState(false)
  const ctaMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!ctaMenuOpen) return
    const onDocDown = (e: MouseEvent): void => {
      if (ctaMenuRef.current && !ctaMenuRef.current.contains(e.target as Node)) {
        setCtaMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCtaMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctaMenuOpen])

  const perspectiveLabel = PERSPECTIVE_LABELS[currentPerspective] || '仅教师视角'

  const videoChipLabel = isAudioOnly
    ? `原声音频 ${selectedSummary.videoCount ?? 0}`
    : currentPerspective === 'teacher'
    ? `教师视频 ${selectedSummary.videoCount ?? 0}`
    : currentPerspective === 'ppt'
    ? `PPT视频 ${selectedSummary.videoCount ?? 0}`
    : `双机位视频 ${selectedSummary.videoCount ?? 0}`

  const videoChipTitle = isAudioOnly
    ? '当前下载模式: 仅下载原声音频（如需修改请前往「设置 - 课件与多媒体」）'
    : `当前下载视角: ${perspectiveLabel}（如需修改请前往「设置 - 课件与多媒体」）`

  // 存储模式优先使用 props，无传入时同步 Zustand 全局状态
  const storeDownloadMode = useAppStore((s) => s.downloadMode)
  const effectiveStoreMode = typeof useAppStore.getState === 'function' ? useAppStore.getState().downloadMode : storeDownloadMode
  const currentDownloadMode = _downloadMode ?? effectiveStoreMode ?? storeDownloadMode ?? 'local'
  const actionLabels = getDownloadActionLabels(currentDownloadMode)

  const privateWorkerConfig = useAppStore((s) => s.privateWorkerConfig)
  const isWorkerActive = Boolean(
    privateWorkerConfig?.enabled &&
    privateWorkerConfig?.endpointUrl?.trim()
  )

  const effectiveActionLabels = useMemo(() => {
    if (!isWorkerActive) return actionLabels
    if (currentDownloadMode === 'cloud') {
      if (privateWorkerConfig?.storageMode === 'server_local') {
        return {
          ...actionLabels,
          ctaPrefix: '转存到校内节点',
          inProgressText: '校内节点转存中…'
        }
      }
      return {
        ...actionLabels,
        ctaPrefix: '转存到云盘（校内节点）',
        inProgressText: '校内节点转存中…'
      }
    }
    return {
      ...actionLabels,
      ctaPrefix: '下载到本机（校内节点）',
      inProgressText: '校内节点下载中…'
    }
  }, [actionLabels, isWorkerActive, currentDownloadMode, privateWorkerConfig?.storageMode])

  // 全局下载进行中标志 + 批量进度激活标志（提前声明：快捷键 effect 与隐藏条件都要用）
  const globalDownloading = useAppStore((s) => s.downloading)
  const storeDownloading = propStoreDownloading ?? globalDownloading
  const batchActive = batchProgress !== undefined && batchProgress.total > 0

  useEffect(() => {
    if (summarizableCount === 0 || storeDownloading) setCtaMenuOpen(false)
  }, [summarizableCount, storeDownloading])

  const handleToggleCategory = useCallback(
    (category: 'files' | 'videos' | 'assignments' | 'pptPdf') => {
      if (onToggleCategory) {
        onToggleCategory(category)
      } else {
        setInternalCategorySelection((prev) => ({
          ...prev,
          [category]: !prev[category]
        }))
      }
    },
    [onToggleCategory]
  )

  const handleStartDownload = useCallback(() => {
    onStartDownload?.()
  }, [onStartDownload])

  // 全局快捷键：Enter 立即下载，Esc 关闭浮窗或清空选择。
  // [Bug Fix] 下载进行中禁用 Enter 提交（与页面 onDownload 的 st.downloading 守卫一致），
  // 防止批次中途重复入队同一批 taskId。
  useEffect(() => {
    if (selectedSummary.totalItems <= 0 && !batchActive) return

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (activeTab !== 'canvas' && activeTab !== 'audited' && activeTab !== 'cnmooc') return
      if (islandRef.current?.closest('.hidden')) return
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName ? target.tagName.toLowerCase() : ''
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable) {
          return
        }
      }

      if (e.key === 'Enter') {
        if (storeDownloading) return
        e.preventDefault()
        handleStartDownload()
      } else if (e.key === 'Escape') {
        if (ctaMenuOpen) return
        if (onClearSelection) {
          e.preventDefault()
          onClearSelection()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleStartDownload, onClearSelection, selectedSummary.totalItems, batchActive, storeDownloading, activeTab, ctaMenuOpen])

  // 当没有选中任何项目时平滑隐藏（带 180ms 退场过渡，期间冻结最后展示文案避免闪变）。
  // [Bug Fix] 下载进行中不隐藏：岛的进度环是批量进度的实时展示位，
  // 下载中即使清空勾选也保持可见直到批次收尾。
  const isOpen = selectedSummary.totalItems > 0 || batchActive
  const { rendered, visible } = usePresenceTransition(isOpen, 180)
  const lastSummaryRef = useRef(selectedSummary)
  if (isOpen) {
    lastSummaryRef.current = selectedSummary
  }

  if (!rendered) {
    return null
  }

  const displaySummary = isOpen ? selectedSummary : lastSummaryRef.current

  // 左侧信息汇聚文案
  const infoText = isSingleCourse
    ? `✦ ${typeof displaySummary.categoryCount === 'number' ? `已选 ${displaySummary.categoryCount} 个分类 · ` : ''}共 ${displaySummary.totalItems} 项资源 · ${displaySummary.formattedSize && displaySummary.formattedSize !== '0 B' ? displaySummary.formattedSize : '待获取体积'}`
    : `✦ ${typeof displaySummary.courseCount === 'number' ? `已选 ${displaySummary.courseCount} 门课程 · ` : ''}共 ${displaySummary.totalItems} 项资源 · ${displaySummary.formattedSize && displaySummary.formattedSize !== '0 B' ? displaySummary.formattedSize : '待获取体积'}`

  const interactive = isOpen && visible

  return (
    <div ref={islandRef} className="fixed bottom-6 inset-x-0 z-40 flex justify-center px-4 pointer-events-none">
      <div
        role="toolbar"
        aria-label="下载底栏智能指挥动作岛"
        aria-hidden={!isOpen || undefined}
        className={`max-w-full w-fit bg-surface-1/95 backdrop-blur-xl border border-bd shadow-2xl shadow-black/20 dark:shadow-[0_20px_50px_rgba(0,0,0,0.5)] rounded-2xl px-3.5 py-2 flex flex-nowrap items-center gap-2.5 select-none overflow-visible whitespace-nowrap transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
          visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-3 scale-[0.98]'
        } ${interactive ? 'pointer-events-auto' : 'pointer-events-none'}`}
      >
      {/* ① 左侧信息汇聚胶囊 */}
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-2 border border-bd text-xs text-text-2 shadow-2xs whitespace-nowrap shrink-0">
        {onClearSelection && (
          <button
            type="button"
            role="button"
            onClick={onClearSelection}
            title="清空选择"
            aria-label="清空选择"
            className="text-text-4 hover:text-text-1 hover:bg-surface-3 p-1 rounded-full transition-colors cursor-pointer text-xs leading-none"
          >
            ✕
          </button>
        )}
        <span className="font-medium text-text-1">{infoText}</span>
      </div>

      {/* 分割线 */}
      <div className="h-4 w-px bg-bd-strong shrink-0" />

      {/* ② 中间分类交互芯片组（可由 hideCategoryChips 隐藏，为旁听课程与好大学在线呈现极简外观） */}
      {!hideCategoryChips && (
        <>
          <div className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
            {/* 课件芯片 */}
            <button
              type="button"
              role="button"
              aria-pressed={activeCategoryState.files}
              onClick={() => handleToggleCategory('files')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs border transition-all duration-150 cursor-pointer ${
                activeCategoryState.files
                  ? 'bg-accent/10 text-accent font-semibold border-accent/30 shadow-2xs'
                  : 'border-bd text-text-3 hover:text-text-1 bg-surface-2 hover:bg-surface-3'
              }`}
            >
              <IconFileText size={13} />
              <span>课件 {selectedSummary.filesCount ?? 0}</span>
            </button>

            {/* 视频/音频芯片（悬停显示当前机位/音频提示，点击切换勾选） */}
            <button
              type="button"
              role="button"
              aria-pressed={activeCategoryState.videos}
              onClick={() => handleToggleCategory('videos')}
              title={videoChipTitle}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs border transition-all duration-150 cursor-pointer ${
                activeCategoryState.videos
                  ? 'bg-accent/10 text-accent font-semibold border-accent/30 shadow-2xs'
                  : 'border-bd text-text-3 hover:text-text-1 bg-surface-2 hover:bg-surface-3'
              }`}
            >
              {isAudioOnly ? <IconMusic size={13} /> : <IconFilm size={13} />}
              <span>{videoChipLabel}</span>
            </button>

            {/* 作业芯片 */}
            <button
              type="button"
              role="button"
              aria-pressed={activeCategoryState.assignments}
              onClick={() => handleToggleCategory('assignments')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs border transition-all duration-150 cursor-pointer ${
                activeCategoryState.assignments
                  ? 'bg-accent/10 text-accent font-semibold border-accent/30 shadow-2xs'
                  : 'border-bd text-text-3 hover:text-text-1 bg-surface-2 hover:bg-surface-3'
              }`}
            >
              <IconClipboard size={13} />
              <span>作业 {selectedSummary.assignCount ?? 0}</span>
            </button>

            {/* PPT 讲义芯片（仅在选中 PPT 投屏或双机位视角时显示） */}
            {!isAudioOnly && (currentPerspective === 'ppt' || currentPerspective === 'all') && (
              <button
                type="button"
                role="button"
                aria-pressed={activeCategoryState.pptPdf}
                onClick={() => handleToggleCategory('pptPdf')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs border transition-all duration-150 cursor-pointer ${
                  activeCategoryState.pptPdf
                    ? 'bg-accent/10 text-accent font-semibold border-accent/30 shadow-2xs'
                    : 'border-bd text-text-3 hover:text-text-1 bg-surface-2 hover:bg-surface-3'
                }`}
              >
                <IconSlides size={13} />
                <span>PPT讲义 {selectedSummary.pptCount ?? 0}</span>
              </button>
            )}
          </div>

          {/* 分割线 */}
          <div className="h-4 w-px bg-bd-strong shrink-0" />
        </>
      )}

      {/* ④ 主执行大按钮：下载中变为进度环 + done/total */}
      {batchActive && batchProgress ? (
        <div
          role="status"
          aria-label={`批量下载进度 ${batchProgress.done}/${batchProgress.total}`}
          className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-xl bg-surface-2 border border-bd text-xs select-none whitespace-nowrap shrink-0 shadow-2xs"
          title={`完成 ${batchProgress.done} / ${batchProgress.total}${batchProgress.downloading > 0 ? ` · 下载中 ${batchProgress.downloading}` : ''}${batchProgress.uploading > 0 ? ` · 转存中 ${batchProgress.uploading}` : ''}${batchProgress.failed > 0 ? ` · 失败 ${batchProgress.failed}` : ''}`}
        >
          {/* 环形进度：done 实心段 + inflight 半透明段，中心 spinner */}
          <span className="relative inline-flex h-6 w-6 items-center justify-center">
            <svg className="h-6 w-6 -rotate-90" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" className="text-surface-4" />
              {(() => {
                const C = 2 * Math.PI * 9
                const wDone = batchProgress.total > 0 ? Math.min(1, batchProgress.done / batchProgress.total) : 0
                const wInflight = batchProgress.total > 0
                  ? Math.min(1 - wDone, Math.max(0, batchProgress.inflight) / batchProgress.total)
                  : 0
                return (
                  <>
                    <circle
                      cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5"
                      className="text-accent/40 transition-[stroke-dashoffset] duration-300"
                      strokeDasharray={`${C * wInflight} ${C}`}
                      strokeDashoffset={`${-C * wDone}`}
                      strokeLinecap="round"
                    />
                    <circle
                      cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5"
                      className="text-accent transition-[stroke-dashoffset] duration-300"
                      strokeDasharray={`${C * wDone} ${C}`}
                      strokeLinecap="round"
                    />
                  </>
                )
              })()}
            </svg>
            <Spinner size={10} className="absolute" />
          </span>
          <span className="font-medium text-text-1 tabular-nums">
            {batchProgress.done}/{batchProgress.total}
          </span>
          {batchProgress.downloading > 0 && (
            <span className="text-info">↓{batchProgress.downloading}</span>
          )}
          {batchProgress.uploading > 0 && (
            <span className="text-violet-400">↑{batchProgress.uploading}</span>
          )}
          {batchProgress.failed > 0 && (
            <span className="text-warning">失败 {batchProgress.failed}</span>
          )}
        </div>
      ) : (
        <>
          {/* 选项芯片：点击仅切换“附带 AI 总结”勾选状态，绝不直接启动任务 */}
          {summarizableCount > 0 && onToggleIncludeAiSummary && (
            <button
              type="button"
              role="checkbox"
              aria-checked={includeAiSummary}
              data-testid="floating-toggle-ai-summary"
              title="勾选后点击右侧按钮将同步为所选讲次/文档生成 Markdown 总结（此处仅切换选项）"
              onClick={onToggleIncludeAiSummary}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                includeAiSummary
                  ? 'border-accent/40 bg-accent/15 text-accent shadow-2xs font-semibold'
                  : 'border-bd bg-surface-2 text-text-3 hover:border-bd-strong hover:text-text-1'
              }`}
            >
              <span
                className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded border text-[10px] leading-none transition-colors ${
                  includeAiSummary
                    ? 'border-accent bg-accent text-white'
                    : 'border-bd-strong bg-surface-1 text-transparent'
                }`}
              >
                ✓
              </span>
              <span>附带 AI 总结</span>
              <span className="font-mono text-[11px] opacity-75">({summarizableCount})</span>
            </button>
          )}

          {/* 最右侧唯一执行入口：主点击启动任务；右侧小箭头支持“仅生成 AI 总结（不下载原文件）” */}
          <div ref={ctaMenuRef} className="relative inline-flex items-stretch shrink-0">
            <button
              type="button"
              role="button"
              data-testid="floating-cta-download"
              aria-label={selectedSummary.formattedSize && selectedSummary.formattedSize !== '0 B' ? `${effectiveActionLabels.ctaPrefix} ${selectedSummary.formattedSize}` : `${effectiveActionLabels.ctaPrefix} · 共 ${selectedSummary.totalItems} 项`}
              onClick={() => {
                setCtaMenuOpen(false)
                handleStartDownload()
              }}
              disabled={storeDownloading}
              className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-gradient-to-r from-accent to-sky-600 hover:from-accent-dark hover:to-sky-700 active:scale-[0.98] text-white font-semibold text-xs sm:text-sm shadow-md shadow-accent/25 hover:shadow-lg hover:shadow-accent/35 transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                summarizableCount > 0 && onBatchAiSummarize && !storeDownloading
                  ? 'rounded-l-xl'
                  : 'rounded-xl'
              } ${
                storeDownloading ? 'opacity-60 cursor-not-allowed hover:from-accent hover:to-sky-600' : ''
              }`}
            >
              {isWorkerActive && (
                currentDownloadMode === 'cloud' && privateWorkerConfig?.storageMode === 'server_local'
                  ? <IconServer size={14} />
                  : <IconBolt size={14} />
              )}
              <span>
                {storeDownloading
                  ? effectiveActionLabels.inProgressText
                  : selectedSummary.formattedSize && selectedSummary.formattedSize !== '0 B'
                    ? `${effectiveActionLabels.ctaPrefix} ${selectedSummary.formattedSize}${includeAiSummary && summarizableCount > 0 ? ' + AI' : ''}`
                    : `${effectiveActionLabels.ctaPrefix} · 共 ${selectedSummary.totalItems} 项${includeAiSummary && summarizableCount > 0 ? ' + AI' : ''}`}
              </span>
              {!storeDownloading && (
                <span className="inline-flex items-center font-mono text-[11px] opacity-80 ml-0.5">⏎</span>
              )}
            </button>

            {summarizableCount > 0 && onBatchAiSummarize && !storeDownloading && (
              <button
                type="button"
                data-testid="floating-cta-more-trigger"
                aria-label="更多执行方式"
                aria-expanded={ctaMenuOpen}
                title="更多执行方式（如仅生成 AI 总结，不下载原文件）"
                disabled={batchSummarizing}
                onClick={() => setCtaMenuOpen(v => !v)}
                className="inline-flex items-center justify-center px-2 py-2 rounded-r-xl border-l border-white/20 bg-sky-600 hover:bg-sky-700 text-white shadow-md shadow-accent/25 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>
            )}

            {ctaMenuOpen && summarizableCount > 0 && onBatchAiSummarize && (
              <div
                role="menu"
                data-testid="floating-cta-more-menu"
                className="absolute bottom-full right-0 mb-2 w-60 rounded-2xl border border-bd-strong bg-surface-1 p-1.5 shadow-xl z-50"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="floating-cta-batch-ai-only"
                  disabled={batchSummarizing}
                  onClick={() => {
                    setCtaMenuOpen(false)
                    onBatchAiSummarize()
                  }}
                  className="w-full flex flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left text-xs hover:bg-surface-2 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <span className="font-semibold text-text-1">
                    {batchSummarizing ? 'AI 总结进行中…' : `仅生成 AI 总结（${summarizableCount} 项）`}
                  </span>
                  <span className="text-[11px] text-text-3">
                    不下载视频或原文件，直接批量生成 Markdown 笔记
                  </span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
      </div>
    </div>
  )
}
