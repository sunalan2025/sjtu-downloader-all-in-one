import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import type {
  CanvasLectureTextSummary,
  CanvasMindmapNode,
  TranscriptSegment
} from '@shared/types'
import {
  formatMindmapOutlineMarkdown,
  formatTimelineMs,
  resolveArchiveFolderSegments,
  sanitizeFsName,
  sanitizeLocalDestRootPreference
} from '@shared/utils'
import { useAppStore } from '../../store/app'
import type { LecturePreviewMeta } from './model'

/** 格式化毫秒时间戳为 mm:ss 或 HH:mm:ss */
export const formatMsTimestamp = formatTimelineMs

/** 根据关键词筛选逐字稿片段（忽略大小写） */
export function filterTranscriptSegments(
  segments: TranscriptSegment[],
  query: string
): TranscriptSegment[] {
  const q = query.trim().toLowerCase()
  if (!q) return segments
  return segments.filter(s => s.text.toLowerCase().includes(q))
}

/** 构造本机可能落盘的候选文件路径，供主进程安全校验并生成 sjtu-media:// URL */
export function buildCandidateMediaPaths(
  meta: LecturePreviewMeta,
  opts: {
    progressFilePath?: string
    historyPaths: string[]
    localRoot?: string
    namingTemplate?: string
  }
): string[] {
  const out: string[] = []
  const pushUnique = (p?: string) => {
    if (p && !out.includes(p)) out.push(p)
  }

  pushUnique(opts.progressFilePath)
  for (const hp of opts.historyPaths) pushUnique(hp)

  if (opts.localRoot) {
    const platformName =
      meta.platform === 'canvas' ? 'Canvas课程' : meta.platform === 'cnmooc' ? '好大学在线' : '旁听课程'
    const folderSegs = resolveArchiveFolderSegments(opts.namingTemplate, {
      term: meta.term,
      course: meta.courseName,
      category: meta.categoryName || (meta.isAudio ? '课堂原声音频' : '课堂视频'),
      platform: platformName
    })
    const sep = opts.localRoot.includes('\\') ? '\\' : '/'
    const cleanRoot = opts.localRoot.replace(/[\\/]+$/, '')
    const dir = [cleanRoot, ...folderSegs.map(sanitizeFsName)].filter(Boolean).join(sep)
    for (const fileName of meta.candidateFileNames) {
      if (fileName) pushUnique(`${dir}${sep}${sanitizeFsName(fileName)}`)
    }
  }
  return out
}

/** 将 Canvas 官方概要与思维导图整理为可导出的 Markdown 文本 */
export function buildOfficialSummaryMarkdown(
  title: string,
  summaryData: CanvasLectureTextSummary
): string {
  const lines: string[] = [`# ${title} - 概要与思维导图`, '']
  const s = summaryData.summary
  if (s) {
    if (s.keyPoints.length > 0) {
      lines.push(`**节次关键词**：${s.keyPoints.join('、')}`, '')
    }
    if (s.fullOverview) {
      lines.push('## 内容概要', '', s.fullOverview, '')
    }
    if (s.documentSkims.length > 0) {
      lines.push('## 章节导航', '')
      for (const skim of s.documentSkims) {
        const ts = skim.timeRanges?.[0]?.start
        const tsLabel = typeof ts === 'number' && Number.isFinite(ts) ? `[${formatMsTimestamp(ts)}] ` : ''
        lines.push(`### ${tsLabel}${skim.overview}`)
        if (skim.content) lines.push(skim.content)
        lines.push('')
      }
    }
  }
  if (summaryData.mindmap?.nodes?.length) {
    lines.push('## 思维导图', '', formatMindmapOutlineMarkdown(summaryData.mindmap.nodes), '')
  }
  return lines.join('\n')
}

function MindmapTreeNodeView({
  node,
  depth = 0,
  canSeek,
  onSeek
}: {
  node: CanvasMindmapNode
  depth?: number
  canSeek: boolean
  onSeek: (startMs: number) => void
}) {
  const [expanded, setExpanded] = useState(depth < 2)
  const hasChildren = Boolean(node.children && node.children.length > 0)
  const firstStart = node.timeRanges?.[0]?.start

  return (
    <div className={depth > 0 ? 'ml-3.5 border-l border-bd pl-2.5' : ''}>
      <div className="flex items-start gap-1.5 py-1 text-xs">
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded text-3xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
            aria-label={expanded ? '收起节点' : '展开节点'}
          >
            {expanded ? '▾' : '▸'}
          </button>
        ) : (
          <span className="mt-0.5 w-4 shrink-0 text-center text-text-4">•</span>
        )}
        <span className={`flex-1 leading-relaxed ${depth === 0 ? 'font-bold text-text-1' : 'text-text-2'}`}>
          {node.label}
        </span>
        {typeof firstStart === 'number' && Number.isFinite(firstStart) && firstStart > 0 && (
          <button
            type="button"
            disabled={!canSeek}
            onClick={() => onSeek(firstStart)}
            title={canSeek ? '点击跳播此处' : '下载本地视频后支持点击跳播'}
            className={`shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-3xs ${
              canSeek ? 'text-accent hover:bg-accent/15 cursor-pointer' : 'text-text-4 cursor-default'
            }`}
          >
            {formatMsTimestamp(firstStart)}
          </button>
        )}
      </div>
      {hasChildren && expanded && (
        <div className="space-y-0.5">
          {node.children!.map(child => (
            <MindmapTreeNodeView
              key={child.id}
              node={child}
              depth={depth + 1}
              canSeek={canSeek}
              onSeek={onSeek}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export interface LecturePreviewModalProps {
  open: boolean
  onClose: () => void
  title: string
  preview?: LecturePreviewMeta
  isAudio?: boolean
  onTriggerDownload?: () => void
}

export function LecturePreviewModal({
  open,
  onClose,
  title,
  preview,
  isAudio = false,
  onTriggerDownload
}: LecturePreviewModalProps) {
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const [rightTab, setRightTab] = useState<'transcript' | 'official' | 'ai'>('transcript')
  const [mediaUrl, setMediaUrl] = useState<string | null>(null)
  const [localFilePath, setLocalFilePath] = useState<string | null>(null)
  const [checkingMedia, setCheckingMedia] = useState(false)

  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [loadingTranscript, setLoadingTranscript] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [currentMs, setCurrentMs] = useState(0)

  const [officialSummary, setOfficialSummary] = useState<CanvasLectureTextSummary | null>(null)
  const [loadingOfficial, setLoadingOfficial] = useState(false)
  const [officialError, setOfficialError] = useState<string | null>(null)

  const [customNotes, setCustomNotes] = useState('')
  const [aiMarkdown, setAiMarkdown] = useState('')
  const [generatingAi, setGeneratingAi] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<string | null>(null)

  const {
    aiProviderPreset,
    aiEndpointUrl,
    aiModel,
    setActiveTab,
    setPendingJumpTarget
  } = useAppStore(
    useShallow(s => ({
      aiProviderPreset: s.aiProviderPreset,
      aiEndpointUrl: s.aiEndpointUrl,
      aiModel: s.aiModel,
      setActiveTab: s.setActiveTab,
      setPendingJumpTarget: s.setPendingJumpTarget
    }))
  )

  const requestGenerationRef = useRef(0)
  const previewRef = useRef(preview)
  previewRef.current = preview
  const previewKey = preview
    ? `${preview.platform}:${preview.courseName}:${preview.taskId}:${preview.videoCourseId ?? ''}:${preview.auditedRefId ?? ''}:${preview.candidateFileNames.join('|')}`
    : ''

  useEffect(() => {
    return () => {
      requestGenerationRef.current += 1
    }
  }, [])

  useEffect(() => {
    const activePreview = previewRef.current
    if (!open || !activePreview || !previewKey) return
    requestGenerationRef.current += 1
    setGeneratingAi(false)
    setRightTab(activePreview.platform === 'audited' && !activePreview.videoCourseId ? 'ai' : 'transcript')
    setSearchQuery('')
    setCurrentMs(0)
    setCustomNotes('')
    setAiMarkdown('')
    setAiError(null)
    setActionMsg(null)
  }, [open, previewKey])

  useEffect(() => {
    const activePreview = previewRef.current
    if (!open || !activePreview || !previewKey) return
    let cancelled = false

    const resolveMedia = async (): Promise<void> => {
      setCheckingMedia(true)
      setMediaUrl(null)
      setLocalFilePath(null)
      try {
        const state = useAppStore.getState()
        const progressFile = state.progress[activePreview.taskId]?.filePath
        const historyPaths = state.downloadHistory
          .filter(
            h =>
              h.filePath &&
              (h.taskId === activePreview.taskId || activePreview.candidateFileNames.includes(h.fileName))
          )
          .map(h => h.filePath!)
        let root = sanitizeLocalDestRootPreference(state.localDestRoot)
        if (!root && window.api?.getDefaultDownloadsDir) {
          root = await window.api.getDefaultDownloadsDir().catch(() => '')
        }
        const candidates = buildCandidateMediaPaths(activePreview, {
          progressFilePath: progressFile,
          historyPaths,
          localRoot: root,
          namingTemplate: state.namingTemplate
        })
        if (candidates.length > 0 && window.api?.resolvePlayableMedia) {
          const res = await window.api.resolvePlayableMedia(candidates)
          if (!cancelled && res.ok && res.mediaUrl) {
            setMediaUrl(res.mediaUrl)
            setLocalFilePath(res.filePath || null)
          }
        }
      } finally {
        if (!cancelled) setCheckingMedia(false)
      }
    }

    const loadCanvasData = async (): Promise<void> => {
      setSegments([])
      setTranscriptError(null)
      setOfficialSummary(null)
      setOfficialError(null)
      if (!activePreview.videoCourseId) return

      if (window.api?.canvas?.fetchTranscript) {
        setLoadingTranscript(true)
        window.api.canvas
          .fetchTranscript(activePreview.videoCourseId)
          .then(r => {
            if (cancelled) return
            if (r.ok && r.items) setSegments(r.items)
            else if (r.error) setTranscriptError(r.error)
          })
          .catch(err => {
            if (!cancelled) setTranscriptError(err instanceof Error ? err.message : '加载逐字稿失败')
          })
          .finally(() => {
            if (!cancelled) setLoadingTranscript(false)
          })
      }

      if (window.api?.canvas?.fetchTextSummary) {
        setLoadingOfficial(true)
        window.api.canvas
          .fetchTextSummary(activePreview.videoCourseId)
          .then(r => {
            if (cancelled) return
            if (r.ok) setOfficialSummary(r.data ?? null)
            else if (r.error) setOfficialError(r.error)
          })
          .catch(err => {
            if (!cancelled) setOfficialError(err instanceof Error ? err.message : '加载概要失败')
          })
          .finally(() => {
            if (!cancelled) setLoadingOfficial(false)
          })
      }
    }

    void resolveMedia()
    void loadCanvasData()

    return () => {
      cancelled = true
    }
  }, [open, previewKey])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const filteredSegments = useMemo(
    () => filterTranscriptSegments(segments, searchQuery),
    [segments, searchQuery]
  )

  if (!open || !preview) return null

  const handleSeek = (startTimeMs: number): void => {
    const el = mediaRef.current
    if (!el || !mediaUrl) return
    el.currentTime = Math.max(0, startTimeMs / 1000)
    void el.play().catch(() => undefined)
  }

  const handleGenerateAiSummary = async (): Promise<void> => {
    if (!window.api?.ai?.summarizeLecture) return
    const generation = ++requestGenerationRef.current
    setGeneratingAi(true)
    setAiError(null)
    setActionMsg(null)
    try {
      const r = await window.api.ai.summarizeLecture({
        provider: aiProviderPreset,
        endpointUrl: aiEndpointUrl,
        model: aiModel,
        courseName: preview.courseName,
        lectureTitle: title,
        transcriptItems: segments,
        auditedRefId: preview.auditedRefId,
        customNotes: customNotes.trim() || undefined
      })
      if (generation !== requestGenerationRef.current) return
      if (r.ok && r.markdown) {
        setAiMarkdown(r.markdown)
      } else {
        setAiError(r.error || '生成总结失败')
      }
    } catch (err) {
      if (generation !== requestGenerationRef.current) return
      setAiError(err instanceof Error ? err.message : '生成总结失败')
    } finally {
      if (generation === requestGenerationRef.current) {
        setGeneratingAi(false)
      }
    }
  }

  const audioMode =
    isAudio ||
    Boolean(localFilePath?.toLowerCase().endsWith('.m4a')) ||
    Boolean(localFilePath?.toLowerCase().endsWith('.mp3'))

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="课堂讲次预览与逐字稿"
        onClick={e => e.stopPropagation()}
        className="flex h-[84vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-bd-strong bg-surface-1 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-4 border-b border-bd bg-surface-2/50 px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-text-1" title={title}>
              {title}
            </h2>
            <p className="text-2xs text-text-3 mt-0.5 truncate">
              {preview.courseName} · 课堂讲次预览、导图与总结
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭预览"
            className="rounded-lg px-2.5 py-1 text-xs text-text-3 hover:bg-surface-3 hover:text-text-1 cursor-pointer"
          >
            ✕ 关闭
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
          {/* 左侧：本机同步播放器或一键下载引导 */}
          <div className="flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-bd bg-surface-2/30 p-5 lg:col-span-6 min-h-0">
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-bd bg-black/90 p-4 overflow-hidden">
              {checkingMedia ? (
                <div className="text-xs text-white/70 animate-pulse">正在检测本机已下载音视频…</div>
              ) : mediaUrl ? (
                audioMode ? (
                  <div className="w-full max-w-md space-y-4 text-center">
                    <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl bg-accent/20 text-4xl">
                      🎵
                    </div>
                    <audio
                      ref={mediaRef}
                      controls
                      src={mediaUrl}
                      onTimeUpdate={e => setCurrentMs(e.currentTarget.currentTime * 1000)}
                      className="w-full"
                    />
                  </div>
                ) : (
                  <video
                    ref={mediaRef}
                    controls
                    src={mediaUrl}
                    onTimeUpdate={e => setCurrentMs(e.currentTarget.currentTime * 1000)}
                    className="max-h-full w-full rounded-xl bg-black"
                  />
                )
              ) : (
                <div className="max-w-sm space-y-3 text-center text-white/85 px-4">
                  <div className="text-3xl">🎬</div>
                  <div className="text-xs font-semibold leading-relaxed">
                    本讲尚未下载到本地，右侧可直接在线查阅逐字稿、概要导图或生成 AI 总结
                  </div>
                  {onTriggerDownload && (
                    <button
                      type="button"
                      onClick={() => {
                        onTriggerDownload()
                        onClose()
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-light cursor-pointer"
                    >
                      下载本讲以同步播放
                    </button>
                  )}
                </div>
              )}
            </div>

            {localFilePath && (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-bd bg-surface-1 px-3 py-2 text-2xs text-text-3">
                <span className="truncate font-mono" title={localFilePath}>
                  已挂载本地文件：{localFilePath}
                </span>
                <span className="shrink-0 text-accent font-semibold">点击右侧时间戳即可跳播</span>
              </div>
            )}
          </div>

          {/* 右侧：逐字稿检索 / 官方概要与导图 / AI 课堂总结 */}
          <div className="flex flex-col min-h-0 lg:col-span-6 bg-surface-1">
            <div className="flex items-center justify-between gap-2 border-b border-bd px-4 py-2.5 bg-surface-2/30">
              <div className="inline-flex rounded-xl bg-surface-3 p-0.5 text-xs">
                {[
                  { key: 'transcript' as const, label: '逐字稿检索' },
                  { key: 'official' as const, label: '概要与导图' },
                  { key: 'ai' as const, label: 'AI 课堂总结' }
                ].map(tab => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setRightTab(tab.key)
                      setActionMsg(null)
                    }}
                    className={`rounded-lg px-3 py-1 font-medium transition-colors cursor-pointer ${
                      rightTab === tab.key
                        ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                        : 'text-text-3 hover:text-text-1'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              {actionMsg && <span className="text-2xs text-accent font-medium truncate">{actionMsg}</span>}
            </div>

            {rightTab === 'transcript' && (
              <>
                <div className="border-b border-bd p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-text-2">关键词全文检索</span>
                    {segments.length > 0 && (
                      <span className="text-2xs text-text-3">
                        {searchQuery.trim()
                          ? `匹配 ${filteredSegments.length} / ${segments.length} 句`
                          : `共 ${segments.length} 句`}
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="搜索逐字稿关键词…"
                    className="h-9 w-full rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent"
                  />
                </div>
                <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
                  {loadingTranscript ? (
                    <div className="py-12 text-center text-xs text-text-3 animate-pulse">
                      正在获取 AI 语音逐字稿…
                    </div>
                  ) : !preview.videoCourseId ? (
                    <div className="py-12 text-center text-xs text-text-3 px-4">
                      当前来源未提供语音识别逐字稿，可切换到「AI 课堂总结」直接提取 PPT 幻灯片重点。
                    </div>
                  ) : transcriptError ? (
                    <div className="py-12 text-center text-xs text-warning px-4">{transcriptError}</div>
                  ) : filteredSegments.length === 0 ? (
                    <div className="py-12 text-center text-xs text-text-3 px-4">
                      {segments.length === 0 ? '该讲暂无 AI 语音识别逐字稿' : '未匹配到包含该关键词的讲课片段'}
                    </div>
                  ) : (
                    filteredSegments.map((seg, idx) => {
                      const active = mediaUrl !== null && currentMs >= seg.startTime && currentMs <= seg.endTime
                      return (
                        <button
                          key={`${seg.startTime}_${idx}`}
                          type="button"
                          disabled={!mediaUrl}
                          onClick={() => handleSeek(seg.startTime)}
                          title={mediaUrl ? '点击跳转到此处播放' : '下载本地视频后支持点击跳转'}
                          className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                            active
                              ? 'bg-accent/15 border border-accent/30 text-text-1'
                              : mediaUrl
                                ? 'hover:bg-surface-2 cursor-pointer text-text-2'
                                : 'text-text-2 cursor-default'
                          }`}
                        >
                          <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-3xs font-semibold text-accent">
                            {formatMsTimestamp(seg.startTime)}
                          </span>
                          <span className="leading-relaxed break-words">{seg.text}</span>
                        </button>
                      )
                    })
                  )}
                </div>
              </>
            )}

            {rightTab === 'official' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {loadingOfficial ? (
                  <div className="py-12 text-center text-xs text-text-3 animate-pulse">
                    正在获取 Canvas 官方概要与思维导图…
                  </div>
                ) : !preview.videoCourseId ? (
                  <div className="py-12 text-center text-xs text-text-3 px-4">
                    旁听课程暂不提供 Canvas 官方概要接口，请使用「AI 课堂总结」生成摘要。
                  </div>
                ) : officialError ? (
                  <div className="py-12 text-center text-xs text-warning px-4">{officialError}</div>
                ) : !officialSummary ? (
                  <div className="py-12 text-center text-xs text-text-3 px-4">
                    该讲次暂未生成 Canvas 官方概要与思维导图，可切换「AI 课堂总结」自行提炼。
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.api?.saveTextFile) return
                          const md = buildOfficialSummaryMarkdown(title, officialSummary)
                          const r = await window.api.saveTextFile(`${title}-概要导图.md`, md)
                          if (r.ok) setActionMsg('已保存导图笔记')
                        }}
                        className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                      >
                        导出导图 (.md)
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.api?.canvas?.exportSummaryDocx || !preview.videoCourseId) return
                          const r = await window.api.canvas.exportSummaryDocx(preview.videoCourseId, `${title}-官方概要.docx`)
                          if (r.ok) setActionMsg('已导出 Word 概要')
                          else if (r.error) setActionMsg(r.error)
                        }}
                        className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                      >
                        导出官方概要 (.docx)
                      </button>
                    </div>

                    {officialSummary.summary?.keyPoints && officialSummary.summary.keyPoints.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-bold text-text-1">节次关键词</div>
                        <div className="flex flex-wrap gap-1.5">
                          {officialSummary.summary.keyPoints.map((kp, i) => (
                            <span
                              key={`${kp}_${i}`}
                              className="rounded-full bg-accent/10 border border-accent/20 px-2.5 py-0.5 text-2xs font-medium text-accent"
                            >
                              {kp}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {officialSummary.summary?.fullOverview && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-bold text-text-1">内容概要</div>
                        <p className="rounded-xl border border-bd bg-surface-2/40 p-3 text-xs leading-relaxed text-text-2">
                          {officialSummary.summary.fullOverview}
                        </p>
                      </div>
                    )}

                    {officialSummary.summary?.documentSkims && officialSummary.summary.documentSkims.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-text-1">章节导航</div>
                        <div className="space-y-2">
                          {officialSummary.summary.documentSkims.map((skim, idx) => {
                            const start = skim.timeRanges?.[0]?.start
                            return (
                              <div key={idx} className="rounded-xl border border-bd bg-surface-2/40 p-3 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-text-1">{skim.overview}</span>
                                  {typeof start === 'number' && Number.isFinite(start) && (
                                    <button
                                      type="button"
                                      disabled={!mediaUrl}
                                      onClick={() => handleSeek(start)}
                                      className={`rounded px-1.5 py-0.5 font-mono text-3xs ${
                                        mediaUrl ? 'bg-accent/10 text-accent hover:bg-accent/20 cursor-pointer' : 'bg-surface-3 text-text-4'
                                      }`}
                                    >
                                      {formatMsTimestamp(start)}
                                    </button>
                                  )}
                                </div>
                                {skim.content && <p className="text-2xs leading-relaxed text-text-3">{skim.content}</p>}
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {officialSummary.mindmap?.nodes && officialSummary.mindmap.nodes.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-text-1">思维导图</div>
                        <div className="rounded-xl border border-bd bg-surface-2/30 p-3">
                          {officialSummary.mindmap.nodes.map(node => (
                            <MindmapTreeNodeView
                              key={node.id}
                              node={node}
                              canSeek={Boolean(mediaUrl)}
                              onSeek={handleSeek}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {rightTab === 'ai' && (
              <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3 overflow-y-auto">
                <div className="rounded-xl border border-bd bg-surface-2/40 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-text-1">
                      模型总结引擎
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('settings')
                        setPendingJumpTarget({ tab: 'settings', settingsNav: 'ai', ts: Date.now() })
                        onClose()
                      }}
                      className="text-2xs text-accent hover:underline cursor-pointer"
                    >
                      前往 AI 服务设置 ›
                    </button>
                  </div>
                  <div className="text-2xs text-text-3 font-mono truncate">
                    {aiProviderPreset === 'qoder'
                      ? `交大 Qoder 服务${aiModel ? ` · ${aiModel}` : ' · 自动选择可用模型'}`
                      : `${aiEndpointUrl || '未配置接口'} · ${aiModel || '未填写模型'}`}
                  </div>
                  <textarea
                    rows={2}
                    value={customNotes}
                    onChange={e => setCustomNotes(e.target.value)}
                    placeholder="可选：粘贴补充讲义、字幕文本或指定关注问题（旁听课程若无逐字稿会自动尝试结合本讲 PPT 幻灯片生成）…"
                    className="w-full rounded-xl border border-bd bg-surface-1 px-3 py-2 text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent resize-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={generatingAi}
                      onClick={() => void handleGenerateAiSummary()}
                      className="rounded-xl bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent-light disabled:opacity-50 cursor-pointer"
                    >
                      {generatingAi ? '正在生成总结…' : aiMarkdown ? '重新生成' : '生成 AI 课堂总结'}
                    </button>
                    {aiMarkdown && (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(aiMarkdown)
                              setActionMsg('已复制到剪贴板')
                            } catch {
                              setActionMsg('复制失败')
                            }
                          }}
                          className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                        >
                          复制总结
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.api?.saveTextFile) return
                            const r = await window.api.saveTextFile(`${title}-AI总结.md`, `# ${title}\n\n${aiMarkdown}`)
                            if (r.ok) setActionMsg('已保存 AI 总结')
                          }}
                          className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                        >
                          导出总结 (.md)
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {aiError && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400">
                    {aiError}
                  </div>
                )}

                {aiMarkdown ? (
                  <pre className="flex-1 whitespace-pre-wrap rounded-xl border border-bd bg-surface-2/30 p-4 text-xs leading-relaxed text-text-1 font-sans select-text">
                    {aiMarkdown}
                  </pre>
                ) : (
                  <div className="py-10 text-center text-xs text-text-3 px-4">
                    点击「生成 AI 课堂总结」，将自动整理核心摘要、知识点大纲与重点提醒。
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
