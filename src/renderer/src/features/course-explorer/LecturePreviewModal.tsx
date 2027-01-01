import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/shallow'
import type {
  AiChatMessage,
  AiToolTrace,
  CanvasLectureTextSummary,
  CanvasMindmapNode,
  TranscriptSegment
} from '@shared/types'
import {
  cleanSummaryFileBaseName,
  formatDate,
  formatMindmapOutlineMarkdown,
  formatRelativeTime,
  formatTimelineMs,
  formatTranscriptAsSrt,
  isSafeExternalUrl,
  pickPreferredLiveModel,
  resolveArchiveFolderSegments,
  sanitizeFsName,
  sanitizeLocalDestRootPreference
} from '@shared/utils'
import { copyFileText } from '../file-manager/files'
import { useAppStore } from '../../store/app'
import { MarkdownRenderer } from '../../components/MarkdownRenderer'
import { CopyMdIcon, ExportMdIcon, RegenerateIcon, RollbackIcon } from '../../components/ChatActionIcons'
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

/** 将在线逐字稿（可选附带官方概要与导图）编译为可导出的 Markdown 笔记 */
export function buildTranscriptNotesMarkdown(
  title: string,
  courseName: string,
  segments: TranscriptSegment[],
  officialSummary?: CanvasLectureTextSummary | null
): string {
  const cleanTitle = cleanSummaryFileBaseName(title)
  const lines: string[] = [
    `# ${cleanTitle} - 课堂语音逐字稿笔记`,
    '',
    `- **所属课程**：${courseName}`,
    `- **语音段落数**：${segments.length} 段`,
    ''
  ]
  if (officialSummary) {
    const s = officialSummary.summary
    if (s?.keyPoints?.length) {
      lines.push('---', '', '## 内容概要与关键词', '', `- **节次关键词**：${s.keyPoints.join('、')}`, '')
    }
    if (s?.fullOverview) {
      if (!s.keyPoints?.length) lines.push('---', '', '## 内容概要与关键词', '')
      lines.push(s.fullOverview, '')
    }
    if (officialSummary.mindmap?.nodes?.length) {
      lines.push('---', '', '## 思维导图大纲', '', formatMindmapOutlineMarkdown(officialSummary.mindmap.nodes), '')
    }
  }
  lines.push('---', '', '## 课堂时间轴逐字纪要', '')
  for (const seg of segments) {
    lines.push(`### [${formatMsTimestamp(seg.startTime)}]`, seg.text, '')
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
  initialTab?: 'transcript' | 'official' | 'ai'
  onTriggerDownload?: () => void
}

const PPT_IMAGE_CACHE_MAX = 60

export function LecturePreviewModal({
  open,
  onClose,
  title,
  preview,
  isAudio = false,
  initialTab,
  onTriggerDownload
}: LecturePreviewModalProps) {
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const [rightTab, setRightTab] = useState<'transcript' | 'official' | 'ai'>(() =>
    preview?.previewKind === 'document' ? 'ai' : (initialTab ?? 'transcript')
  )
  const [mediaUrl, setMediaUrl] = useState<string | null>(null)
  const [localFilePath, setLocalFilePath] = useState<string | null>(null)
  const [checkingMedia, setCheckingMedia] = useState(false)

  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [loadingTranscript, setLoadingTranscript] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeSegIndex, setActiveSegIndex] = useState(-1)

  const [officialSummary, setOfficialSummary] = useState<CanvasLectureTextSummary | null>(null)
  const [loadingOfficial, setLoadingOfficial] = useState(false)
  const [officialError, setOfficialError] = useState<string | null>(null)

  const [chatInput, setChatInput] = useState('')
  const [chatMessages, setChatMessages] = useState<AiChatMessage[]>([])
  const [compactedUpToId, setCompactedUpToId] = useState<string | null>(null)
  const [pendingUserMsg, setPendingUserMsg] = useState<AiChatMessage | null>(null)
  const [streamingContent, setStreamingContent] = useState('')
  const [streamingThinking, setStreamingThinking] = useState('')
  const [streamingThinkingSec, setStreamingThinkingSec] = useState<number | null>(null)
  const [streamingTools, setStreamingTools] = useState<AiToolTrace[]>([])
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null)
  const [aiElapsedSec, setAiElapsedSec] = useState(0)
  const [thinkingExpanded, setThinkingExpanded] = useState(true)
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({})
  const [generatingAi, setGeneratingAi] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<string | null>(null)
  const [focusReading, setFocusReading] = useState(false)
  const [copiedMsgKey, setCopiedMsgKey] = useState<string | null>(null)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [liveModels, setLiveModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const aiStartTsRef = useRef<number | null>(null)
  const thinkScrollRef = useRef<HTMLDivElement>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const lectureChatInputRef = useRef<HTMLInputElement>(null)
  const modelPickerRef = useRef<HTMLDivElement>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // PPT 在线翻页预览状态（缓存/in-flight/失败记录收口至 ref，避免 effect 依赖自激重请求）
  const [pptSlices, setPptSlices] = useState<Array<{ index: number; url: string; createSec: number }>>([])
  const [pptSlideIdx, setPptSlideIdx] = useState(0)
  const [pptImageDataUrls, setPptImageDataUrls] = useState<Record<string, string>>({})
  const pptImageCacheRef = useRef<Map<string, string>>(new Map())
  const pptImageInFlightRef = useRef<Set<string>>(new Set())
  const pptImageFailedRef = useRef<Map<string, string>>(new Map())
  const pptSessionRef = useRef(0)
  const [loadingPptImage, setLoadingPptImage] = useState(false)
  const [pptImageError, setPptImageError] = useState<string | null>(null)
  const [loadingPptSlices, setLoadingPptSlices] = useState(false)
  const [pptSlicesError, setPptSlicesError] = useState<string | null>(null)

  // 静态文档 (PDF / TXT / MD) 正文预览状态
  const [docPreviewText, setDocPreviewText] = useState('')
  const [docPageCount, setDocPageCount] = useState<number | undefined>(undefined)
  const [loadingDocPreview, setLoadingDocPreview] = useState(false)
  const [docPreviewError, setDocPreviewError] = useState<string | null>(null)

  const {
    aiProviderPreset,
    aiEndpointUrl,
    aiModel,
    aiSummaryStyle,
    aiCustomSystemPrompt,
    setAiConfig,
    setActiveTab,
    setPendingJumpTarget
  } = useAppStore(
    useShallow(s => ({
      aiProviderPreset: s.aiProviderPreset,
      aiEndpointUrl: s.aiEndpointUrl,
      aiModel: s.aiModel,
      aiSummaryStyle: s.aiSummaryStyle,
      aiCustomSystemPrompt: s.aiCustomSystemPrompt,
      setAiConfig: s.setAiConfig,
      setActiveTab: s.setActiveTab,
      setPendingJumpTarget: s.setPendingJumpTarget
    }))
  )

  const requestGenerationRef = useRef(0)
  const activeStreamRequestIdRef = useRef<string | null>(null)
  const previewRef = useRef(preview)
  previewRef.current = preview
  const previewKey = preview
    ? `${preview.platform}:${preview.previewKind ?? 'media'}:${preview.courseName}:${preview.taskId}:${preview.canvasCourseId ?? ''}:${preview.videoCourseId ?? ''}:${preview.auditedResourceId ?? ''}:${preview.auditedRefId ?? ''}:${preview.auditedVideoId ?? ''}:${preview.documentFile?.url ?? ''}:${preview.candidateFileNames.join('|')}`
    : ''

  // 同一讲次的视频与 PPT 共享同一份本地对话记忆键，切入口不丢上下文
  const lectureChatKey = useMemo(() => {
    if (!preview) return ''
    if (preview.videoCourseId) return `canvas:${preview.videoCourseId}`
    if (preview.auditedRefId || preview.auditedVideoId) {
      return `audited:${preview.auditedRefId ?? preview.auditedVideoId}`
    }
    if (preview.documentFile?.url) {
      return `doc:${preview.courseName}:${preview.documentFile.fileName}`
    }
    return `lecture:${preview.platform}:${preview.courseName}:${cleanSummaryFileBaseName(title)}`
  }, [preview, title])

  const cancelActiveAiStream = (): void => {
    const reqId = activeStreamRequestIdRef.current
    if (reqId) {
      activeStreamRequestIdRef.current = null
      void window.api?.ai?.cancelChat?.(reqId).catch(() => undefined)
      void window.api?.ai?.cancelSummarize?.(reqId).catch(() => undefined)
    }
  }

  useEffect(() => {
    return () => {
      requestGenerationRef.current += 1
      pptSessionRef.current += 1
      cancelActiveAiStream()
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (open) return
    requestGenerationRef.current += 1
    pptSessionRef.current += 1
    cancelActiveAiStream()
    setGeneratingAi(false)
    setPendingUserMsg(null)
    setStreamingStatus(null)
    aiStartTsRef.current = null
    pptImageInFlightRef.current.clear()
  }, [open])

  useEffect(() => {
    if (!open || !window.api?.ai?.onChatStream) return
    return window.api.ai.onChatStream(ev => {
      if (!activeStreamRequestIdRef.current || ev.requestId !== activeStreamRequestIdRef.current) return
      if (ev.type === 'status' && ev.status) {
        setStreamingStatus(ev.status)
      } else if (ev.type === 'compacted' && ev.session) {
        setCompactedUpToId(ev.session.compactedUpToMessageId ?? null)
      } else if (ev.type === 'tool' && ev.tool) {
        const incoming = ev.tool
        setStreamingTools(prev => {
          const idx = prev.findIndex(t => t.id === incoming.id)
          if (idx >= 0) {
            const next = [...prev]
            next[idx] = incoming
            return next
          }
          return [...prev, incoming]
        })
      } else if (ev.type === 'thinking' && ev.thinking) {
        setStreamingStatus(null)
        setStreamingThinking(prev => prev + ev.thinking)
      } else if (ev.type === 'delta' && ev.delta) {
        setStreamingStatus(null)
        if (aiStartTsRef.current !== null) {
          const sec = Math.max(1, Math.round((Date.now() - aiStartTsRef.current) / 1000))
          setStreamingThinkingSec(prev => {
            if (prev === null) {
              setThinkingExpanded(false)
              return sec
            }
            return prev
          })
        }
        setStreamingContent(prev => prev + ev.delta)
      } else if (ev.type === 'done') {
        if (ev.session) {
          setChatMessages(ev.session.messages)
          setCompactedUpToId(ev.session.compactedUpToMessageId ?? null)
        }
        setPendingUserMsg(null)
        setStreamingContent('')
        setStreamingThinking('')
        setStreamingThinkingSec(null)
        setStreamingTools([])
        setStreamingStatus(null)
        setGeneratingAi(false)
        activeStreamRequestIdRef.current = null
      } else if (ev.type === 'error') {
        setGeneratingAi(false)
        setStreamingStatus(null)
        setPendingUserMsg(null)
        activeStreamRequestIdRef.current = null
        if (ev.error && ev.error !== '已取消生成') {
          setAiError(ev.error)
        }
      }
    })
  }, [open])

  useEffect(() => {
    if (!generatingAi) return
    const t0 = aiStartTsRef.current ?? Date.now()
    aiStartTsRef.current = t0
    const timer = window.setInterval(() => {
      setAiElapsedSec(Math.max(1, Math.round((Date.now() - t0) / 1000)))
    }, 500)
    return () => window.clearInterval(timer)
  }, [generatingAi])

  // 思考流输出时平滑跟随最新行，复刻 DeepSeek 思考窗口滚动质感
  useEffect(() => {
    if (!thinkingExpanded || streamingContent || !thinkScrollRef.current) return
    thinkScrollRef.current.scrollTop = thinkScrollRef.current.scrollHeight
  }, [streamingThinking, thinkingExpanded, streamingContent])

  // 新消息或流式输出时保持滚动区靠近底部
  useEffect(() => {
    const el = chatScrollRef.current
    if (!el || rightTab !== 'ai') return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180
    if (nearBottom || pendingUserMsg) {
      el.scrollTop = el.scrollHeight
    }
  }, [chatMessages.length, pendingUserMsg, streamingContent, streamingTools.length, rightTab])

  // 实时加载交大 Qoder 可用模型供弹窗内一键切换；若当前未指定模型则自动采用 DeepSeek-Flash
  useEffect(() => {
    if (!open || aiProviderPreset !== 'qoder' || !window.api?.ai?.qoderModels) return
    let cancelled = false
    setLoadingModels(true)
    window.api.ai
      .qoderModels()
      .then(res => {
        if (cancelled) return
        if (res.ok && Array.isArray(res.models) && res.models.length > 0) {
          setLiveModels(res.models)
          const curModel = useAppStore.getState().aiModel
          if (!curModel || !res.models.includes(curModel)) {
            const preferred = pickPreferredLiveModel(res.models, curModel)
            if (preferred) setAiConfig({ aiModel: preferred })
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingModels(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, aiProviderPreset, setAiConfig])

  useEffect(() => {
    if (!modelPickerOpen) return
    const onOutside = (e: MouseEvent): void => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setModelPickerOpen(false)
      }
    }
    window.addEventListener('mousedown', onOutside)
    return () => window.removeEventListener('mousedown', onOutside)
  }, [modelPickerOpen])

  useEffect(() => {
    const activePreview = previewRef.current
    if (!open || !activePreview || !previewKey) return
    requestGenerationRef.current += 1
    pptSessionRef.current += 1
    cancelActiveAiStream()
    setGeneratingAi(false)
    setPptSlices([])
    setPptSlideIdx(0)
    pptImageCacheRef.current.clear()
    pptImageInFlightRef.current.clear()
    pptImageFailedRef.current.clear()
    setPptImageDataUrls({})
    setLoadingPptImage(false)
    setPptImageError(null)
    setPptSlicesError(null)
    setDocPreviewText('')
    setDocPageCount(undefined)
    setDocPreviewError(null)
    setRightTab(
      activePreview.previewKind === 'document'
        ? 'ai'
        : (initialTab ?? 'transcript')
    )
    setSearchQuery('')
    setActiveSegIndex(-1)
    setChatInput('')
    setChatMessages([])
    setCompactedUpToId(null)
    setPendingUserMsg(null)
    setStreamingContent('')
    setStreamingThinking('')
    setStreamingThinkingSec(null)
    setStreamingTools([])
    setStreamingStatus(null)
    setAiElapsedSec(0)
    setThinkingExpanded(true)
    setExpandedThinkingIds({})
    aiStartTsRef.current = null
    setCopiedMsgKey(null)
    setFocusReading(false)
    setAiError(null)
    setActionMsg(null)
  }, [open, previewKey, initialTab])

  // 加载本讲本地持久化的历史对话与压缩记忆
  useEffect(() => {
    if (!open || !lectureChatKey || !window.api?.ai?.loadChatSession) return
    let cancelled = false
    window.api.ai
      .loadChatSession(lectureChatKey)
      .then(session => {
        if (cancelled || !session) return
        setChatMessages(session.messages || [])
        setCompactedUpToId(session.compactedUpToMessageId ?? null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, lectureChatKey])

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

    const loadLectureData = async (): Promise<void> => {
      setSegments([])
      setTranscriptError(null)
      setOfficialSummary(null)
      setOfficialError(null)
      const isAuditedSource =
        activePreview.platform === 'audited' &&
        Boolean(activePreview.auditedRefId || activePreview.auditedVideoId)
      const hasLectureDataSource = Boolean(activePreview.videoCourseId || isAuditedSource)
      if (!hasLectureDataSource || activePreview.previewKind === 'document') return

      const auditedOpts = isAuditedSource
        ? {
            source: 'vsjtu' as const,
            auditedResourceId: activePreview.auditedResourceId,
            auditedRefId: activePreview.auditedRefId,
            auditedVideoId: activePreview.auditedVideoId
          }
        : undefined

      if (window.api?.canvas?.fetchTranscript) {
        setLoadingTranscript(true)
        window.api.canvas
          .fetchTranscript(
            isAuditedSource ? undefined : activePreview.videoCourseId,
            undefined,
            isAuditedSource ? undefined : activePreview.canvasCourseId,
            auditedOpts
          )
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
          .fetchTextSummary(
            isAuditedSource ? undefined : activePreview.videoCourseId,
            undefined,
            isAuditedSource ? undefined : activePreview.canvasCourseId,
            auditedOpts
          )
          .then(r => {
            if (cancelled) return
            if (r.ok) setOfficialSummary(r.data ?? null)
            else if (r.error) setOfficialError(r.error)
          })
          .catch(err => {
            if (!cancelled) setOfficialError(err instanceof Error ? err.message : '加载概要与导图失败')
          })
          .finally(() => {
            if (!cancelled) setLoadingOfficial(false)
          })
      }
    }

    const loadPptSlices = async (): Promise<void> => {
      if (activePreview.previewKind !== 'ppt' || !window.api?.canvas?.fetchPptSlices) return
      setLoadingPptSlices(true)
      setPptSlicesError(null)
      try {
        const res = await window.api.canvas.fetchPptSlices({
          source: activePreview.platform === 'audited' ? 'vsjtu' : 'canvas',
          canvasCourseId: activePreview.canvasCourseId,
          videoCourseId: activePreview.videoCourseId,
          ivsVideoId: activePreview.ivsVideoId,
          auditedRefId: activePreview.auditedRefId
        })
        if (cancelled) return
        if (res.ok && Array.isArray(res.slices)) {
          setPptSlices(res.slices)
          setPptSlideIdx(0)
        } else {
          setPptSlicesError(res.error || '加载 PPT 幻灯片失败')
        }
      } catch (err) {
        if (!cancelled) setPptSlicesError(err instanceof Error ? err.message : '加载 PPT 幻灯片失败')
      } finally {
        if (!cancelled) setLoadingPptSlices(false)
      }
    }

    const loadDocumentPreview = async (): Promise<void> => {
      if (activePreview.previewKind !== 'document' || !activePreview.documentFile || !window.api?.ai?.extractDocumentPreview) {
        return
      }
      setLoadingDocPreview(true)
      setDocPreviewError(null)
      try {
        const res = await window.api.ai.extractDocumentPreview({
          url: activePreview.documentFile.url,
          fileName: activePreview.documentFile.fileName
        })
        if (cancelled) return
        if (res.ok && res.text) {
          setDocPreviewText(res.text)
          setDocPageCount(res.pageCount)
        } else {
          setDocPreviewError(res.error || '暂无法预览该文档正文')
          setDocPageCount(res.pageCount)
        }
      } catch (err) {
        if (!cancelled) setDocPreviewError(err instanceof Error ? err.message : '加载文档正文失败')
      } finally {
        if (!cancelled) setLoadingDocPreview(false)
      }
    }

    if (activePreview.previewKind === 'ppt') {
      void loadPptSlices()
      void loadLectureData()
    } else if (activePreview.previewKind === 'document') {
      void loadDocumentPreview()
    } else {
      void resolveMedia()
      void loadLectureData()
    }

    return () => {
      cancelled = true
    }
  }, [open, previewKey])

  useEffect(() => {
    if (!open || pptSlices.length === 0) return
    const currentSlice = pptSlices[pptSlideIdx]
    if (!currentSlice?.url) return
    const fetchImg = window.api?.canvas?.fetchPptImageDataUrl
    if (!fetchImg) return

    const sessionId = pptSessionRef.current
    const cache = pptImageCacheRef.current
    const inFlight = pptImageInFlightRef.current
    const failed = pptImageFailedRef.current

    const currentCached = cache.get(currentSlice.url)
    if (currentCached) {
      setLoadingPptImage(false)
      setPptImageError(null)
    } else if (failed.has(currentSlice.url)) {
      setLoadingPptImage(false)
      setPptImageError(failed.get(currentSlice.url) || '幻灯片图片加载失败')
    }

    const loadUrl = async (url: string, isCurrent: boolean): Promise<void> => {
      if (cache.has(url) || failed.has(url) || inFlight.has(url)) return
      inFlight.add(url)
      if (isCurrent) {
        setLoadingPptImage(true)
        setPptImageError(null)
      }
      try {
        const res = await fetchImg(url)
        if (sessionId !== pptSessionRef.current) return
        if (res.ok && res.dataUrl) {
          cache.set(url, res.dataUrl)
          while (cache.size > PPT_IMAGE_CACHE_MAX) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            cache.delete(oldest)
          }
          setPptImageDataUrls(Object.fromEntries(cache))
          if (isCurrent) setPptImageError(null)
        } else {
          const errMsg = res.error || '幻灯片图片加载失败'
          failed.set(url, errMsg)
          if (isCurrent) setPptImageError(errMsg)
        }
      } catch (err) {
        if (sessionId !== pptSessionRef.current) return
        const errMsg = err instanceof Error ? err.message : '幻灯片图片加载失败'
        failed.set(url, errMsg)
        if (isCurrent) setPptImageError(errMsg)
      } finally {
        inFlight.delete(url)
        if (sessionId === pptSessionRef.current && isCurrent) setLoadingPptImage(false)
      }
    }

    void loadUrl(currentSlice.url, true)
    // 静默预加载前后相邻页，翻页零等待
    const nextSlice = pptSlices[pptSlideIdx + 1]
    const prevSlice = pptSlices[pptSlideIdx - 1]
    if (nextSlice?.url) void loadUrl(nextSlice.url, false)
    if (prevSlice?.url) void loadUrl(prevSlice.url, false)
  }, [open, pptSlices, pptSlideIdx])

  const filteredSegments = useMemo(
    () => filterTranscriptSegments(segments, searchQuery),
    [segments, searchQuery]
  )

  const lastAssistantMessage = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      if (chatMessages[i].role === 'assistant') return chatMessages[i]
    }
    return null
  }, [chatMessages])

  const handleSendChatMessage = useCallback(
    async (overridePrompt?: string): Promise<void> => {
      const activePreview = previewRef.current
      if (!activePreview || !lectureChatKey || !window.api?.ai?.sendChatMessage) return
      const text = (overridePrompt !== undefined ? overridePrompt : chatInput).trim()
      const finalPrompt = text || (chatMessages.length === 0 ? '请整理本讲的核心复习讲义' : '')
      if (!finalPrompt) return

      cancelActiveAiStream()
      // 发送瞬间清空输入框并把用户消息上屏，贴合原生对话体验
      if (overridePrompt === undefined) {
        setChatInput('')
      }
      const optimisticUser: AiChatMessage = {
        id: `pending_u_${Date.now()}`,
        role: 'user',
        content: finalPrompt,
        createdAt: Date.now()
      }
      const generation = ++requestGenerationRef.current
      const reqId = `chat_${Date.now()}_${generation}`
      activeStreamRequestIdRef.current = reqId
      aiStartTsRef.current = Date.now()
      setPendingUserMsg(optimisticUser)
      setGeneratingAi(true)
      setStreamingContent('')
      setStreamingThinking('')
      setStreamingThinkingSec(null)
      setStreamingTools([])
      setStreamingStatus(null)
      setAiElapsedSec(0)
      setThinkingExpanded(true)
      setAiError(null)
      setActionMsg(null)

      try {
        const r = await window.api.ai.sendChatMessage({
          requestId: reqId,
          lectureKey: lectureChatKey,
          userMessage: finalPrompt,
          provider: aiProviderPreset,
          endpointUrl: aiEndpointUrl,
          model: aiModel,
          courseName: activePreview.courseName,
          lectureTitle: title,
          canvasCourseId: activePreview.canvasCourseId,
          videoCourseId: activePreview.videoCourseId,
          ivsVideoId: activePreview.ivsVideoId,
          transcriptItems: segments,
          officialSummary,
          auditedResourceId: activePreview.auditedResourceId,
          auditedRefId: activePreview.auditedRefId,
          auditedVideoId: activePreview.auditedVideoId,
          documentFile: activePreview.documentFile,
          summaryStyle: aiSummaryStyle,
          customSystemPrompt: aiCustomSystemPrompt.trim() || undefined
        })
        if (generation !== requestGenerationRef.current) return
        if (r.ok && r.session) {
          setChatMessages(r.session.messages)
          setCompactedUpToId(r.session.compactedUpToMessageId ?? null)
          setPendingUserMsg(null)
          setStreamingContent('')
          setStreamingThinking('')
          setStreamingTools([])
        } else if (!r.ok && r.error && r.error !== '已取消生成') {
          setAiError(r.error || 'AI 生成失败')
          setPendingUserMsg(null)
          // 失败时把刚才未发出的问题还回输入框，方便修改或重试
          if (overridePrompt === undefined) setChatInput(finalPrompt)
        }
      } catch (err) {
        if (generation !== requestGenerationRef.current) return
        setAiError(err instanceof Error ? err.message : 'AI 生成失败')
        setPendingUserMsg(null)
        if (overridePrompt === undefined) setChatInput(finalPrompt)
      } finally {
        if (generation === requestGenerationRef.current) {
          if (activeStreamRequestIdRef.current === reqId) {
            activeStreamRequestIdRef.current = null
          }
          setGeneratingAi(false)
          setStreamingStatus(null)
        }
      }
    },
    [
      aiCustomSystemPrompt,
      aiEndpointUrl,
      aiModel,
      aiProviderPreset,
      aiSummaryStyle,
      chatInput,
      chatMessages.length,
      lectureChatKey,
      officialSummary,
      segments,
      title
    ]
  )

  const handleClearChat = useCallback(async (): Promise<void> => {
    const generation = ++requestGenerationRef.current
    cancelActiveAiStream()
    setGeneratingAi(false)
    setPendingUserMsg(null)
    setStreamingContent('')
    setStreamingThinking('')
    setStreamingThinkingSec(null)
    setStreamingTools([])
    setStreamingStatus(null)
    setAiError(null)
    setChatMessages([])
    setCompactedUpToId(null)
    setExpandedThinkingIds({})
    if (lectureChatKey && window.api?.ai?.clearChatSession) {
      await window.api.ai.clearChatSession(lectureChatKey).catch(() => undefined)
      if (generation !== requestGenerationRef.current) return
    }
    setActionMsg('已开启新对话')
  }, [lectureChatKey])

  const handleRollbackLectureMessage = useCallback(
    async (messageId: string): Promise<void> => {
      if (!lectureChatKey || !window.api?.ai?.rollbackChatSession) return
      const generation = ++requestGenerationRef.current
      cancelActiveAiStream()
      setGeneratingAi(false)
      setPendingUserMsg(null)
      setStreamingContent('')
      setStreamingThinking('')
      setStreamingTools([])
      setStreamingStatus(null)
      setAiError(null)
      try {
        const res = await window.api.ai.rollbackChatSession({
          lectureKey: lectureChatKey,
          messageId
        })
        if (generation !== requestGenerationRef.current) return
        if (res.ok && res.session) {
          setChatMessages(res.session.messages)
          setCompactedUpToId(res.session.compactedUpToMessageId ?? null)
          if (res.restoredPrompt) {
            setChatInput(res.restoredPrompt)
            if (focusTimerRef.current) clearTimeout(focusTimerRef.current)
            focusTimerRef.current = setTimeout(() => lectureChatInputRef.current?.focus(), 0)
          }
          setActionMsg('已回滚到该轮，可直接修改重发')
        } else if (res.error) {
          setAiError(res.error)
        }
      } catch (err) {
        if (generation !== requestGenerationRef.current) return
        setAiError(err instanceof Error ? err.message : '回滚失败')
      }
    },
    [lectureChatKey]
  )

  const handleRegenerateLectureMessage = useCallback(
    async (userMsgId: string, userPrompt: string): Promise<void> => {
      if (!lectureChatKey || generatingAi) return
      const generation = ++requestGenerationRef.current
      cancelActiveAiStream()
      if (window.api?.ai?.rollbackChatSession) {
        try {
          const res = await window.api.ai.rollbackChatSession({
            lectureKey: lectureChatKey,
            messageId: userMsgId
          })
          if (generation !== requestGenerationRef.current) return
          if (!res.ok) {
            setAiError(res.error || '回滚失败，未重新生成')
            return
          }
          if (res.session) {
            setChatMessages(res.session.messages)
            setCompactedUpToId(res.session.compactedUpToMessageId ?? null)
          }
        } catch (err) {
          if (generation !== requestGenerationRef.current) return
          setAiError(err instanceof Error ? err.message : '回滚失败，未重新生成')
          return
        }
      }
      await handleSendChatMessage(userPrompt)
    },
    [generatingAi, handleSendChatMessage, lectureChatKey]
  )

  const flashCopied = useCallback((msg: string, key?: string): void => {
    setActionMsg(msg)
    if (key) {
      setCopiedMsgKey(key)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopiedMsgKey(prev => (prev === key ? null : prev)), 1800)
    }
  }, [])

  const saveExportFile = useCallback(async (fileName: string, content: string, successMsg: string): Promise<void> => {
    if (!window.api?.saveTextFile) return
    try {
      const r = await window.api.saveTextFile(fileName, content)
      if (r.ok) setActionMsg(successMsg)
      else if (!r.canceled) setActionMsg(r.error || '导出失败')
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : '导出失败')
    }
  }, [])

  const handleCopyAi = useCallback(
    async (targetContent?: string, msgId?: string): Promise<void> => {
      const content = targetContent ?? lastAssistantMessage?.content ?? streamingContent
      if (!content) return
      try {
        await copyFileText(content)
        flashCopied('已复制', msgId ?? 'latest')
      } catch {
        setActionMsg('复制失败')
      }
    },
    [flashCopied, lastAssistantMessage, streamingContent]
  )

  const handleExportAi = useCallback(
    async (targetContent?: string): Promise<void> => {
      const activePreview = previewRef.current
      const content = targetContent ?? lastAssistantMessage?.content ?? streamingContent
      if (!activePreview || !content) return
      const cleanTitle = cleanSummaryFileBaseName(title)
      await saveExportFile(
        `${cleanTitle}-AI总结.md`,
        `# ${cleanTitle}\n\n> 课程：${activePreview.courseName}\n\n${content}\n`,
        '已导出 AI 总结 (.md)'
      )
    },
    [lastAssistantMessage, saveExportFile, streamingContent, title]
  )

  const handleSaveToDailyJournal = useCallback(
    (rawContent?: string): void => {
      const activePreview = previewRef.current
      const content = (rawContent ?? lastAssistantMessage?.content ?? streamingContent).trim()
      if (!activePreview || !content) return
      const todayKey = formatDate(new Date(), { includeTime: false })
      const cleanTitle = cleanSummaryFileBaseName(title)
      const snippet = `### ${activePreview.courseName} · ${cleanTitle}\n\n${content}`
      useAppStore.getState().appendJournalSnippet({
        dateKey: todayKey,
        snippet,
        tags: [activePreview.courseName.slice(0, 18)]
      })
      setActionMsg('已记入今日日记 ✓')
    },
    [lastAssistantMessage, streamingContent, title]
  )

  const handleCopyCurrentTab = useCallback(async (): Promise<void> => {
    const activePreview = previewRef.current
    if (!activePreview) return
    if (rightTab === 'ai') {
      await handleCopyAi()
    } else if (rightTab === 'official' && officialSummary) {
      try {
        await copyFileText(buildOfficialSummaryMarkdown(title, officialSummary))
        flashCopied('已复制概要导图 ✓')
      } catch {
        setActionMsg('复制失败')
      }
    } else if (rightTab === 'transcript' && segments.length > 0) {
      try {
        const text = segments.map(s => `[${formatMsTimestamp(s.startTime)}] ${s.text}`).join('\n')
        await copyFileText(text)
        flashCopied('已复制逐字稿 ✓')
      } catch {
        setActionMsg('复制失败')
      }
    }
  }, [flashCopied, handleCopyAi, officialSummary, rightTab, segments, title])

  const handleExportCurrentTab = useCallback(async (): Promise<void> => {
    const activePreview = previewRef.current
    if (!activePreview) return
    const cleanTitle = cleanSummaryFileBaseName(title)
    if (rightTab === 'ai') {
      await handleExportAi()
    } else if (rightTab === 'official' && officialSummary) {
      await saveExportFile(
        `${cleanTitle}-概要导图.md`,
        buildOfficialSummaryMarkdown(title, officialSummary),
        '已保存导图笔记 (.md)'
      )
    } else if (rightTab === 'transcript' && segments.length > 0) {
      await saveExportFile(
        `${cleanTitle}-AI逐字稿笔记.md`,
        buildTranscriptNotesMarkdown(title, activePreview.courseName, segments, officialSummary),
        '已导出逐字稿笔记 (.md)'
      )
    }
  }, [handleExportAi, officialSummary, rightTab, saveExportFile, segments, title])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      const isMod = e.ctrlKey || e.metaKey
      if (e.key === 'Escape') {
        if (modelPickerOpen) {
          setModelPickerOpen(false)
          return
        }
        onClose()
        return
      }
      if (isMod && e.key === 'Enter') {
        e.preventDefault()
        if (rightTab !== 'ai') setRightTab('ai')
        if (!generatingAi) void handleSendChatMessage()
        return
      }
      if (isMod && e.shiftKey && e.key.toLowerCase() === 'c') {
        const hasSelection = Boolean(window.getSelection?.()?.toString())
        if (
          hasSelection ||
          document.activeElement?.tagName === 'INPUT' ||
          document.activeElement?.tagName === 'TEXTAREA'
        ) {
          return
        }
        e.preventDefault()
        void handleCopyCurrentTab()
        return
      }
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleExportCurrentTab()
        return
      }
      if (
        pptSlices.length > 0 &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        if (e.key === 'ArrowLeft') setPptSlideIdx(prev => Math.max(0, prev - 1))
        else if (e.key === 'ArrowRight') setPptSlideIdx(prev => Math.min(pptSlices.length - 1, prev + 1))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    generatingAi,
    handleCopyCurrentTab,
    handleExportCurrentTab,
    handleSendChatMessage,
    modelPickerOpen,
    onClose,
    open,
    pptSlices.length,
    rightTab
  ])

  if (!open || !preview) return null

  const handleSeek = (startTimeMs: number): void => {
    const el = mediaRef.current
    if (!el || !mediaUrl) return
    el.currentTime = Math.max(0, startTimeMs / 1000)
    void el.play().catch(() => undefined)
  }

  const audioMode =
    isAudio ||
    Boolean(localFilePath?.toLowerCase().endsWith('.m4a')) ||
    Boolean(localFilePath?.toLowerCase().endsWith('.mp3'))

  const hasLectureDataSource = Boolean(
    preview.videoCourseId ||
      (preview.platform === 'audited' && (preview.auditedRefId || preview.auditedVideoId))
  )

  const modelDisplayLabel =
    aiProviderPreset === 'qoder'
      ? aiModel || '交大 Qoder · 自动选择模型'
      : aiModel || aiEndpointUrl || '自定义接口'

  const modalNode = (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="课堂讲次预览与逐字稿"
        onClick={e => e.stopPropagation()}
        className="flex h-[90vh] w-[94vw] max-w-[1400px] flex-col overflow-hidden rounded-2xl border border-bd-strong bg-surface-1 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-bd px-5 py-3 shrink-0">
          <h2 className="min-w-0 truncate text-sm font-semibold text-text-1" title={title}>
            {title}
          </h2>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setFocusReading(v => !v)}
              aria-pressed={focusReading}
              title={focusReading ? '恢复左右双栏对照' : '隐藏左侧预览，全宽阅读'}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                focusReading
                  ? 'bg-accent/10 text-accent'
                  : 'text-text-3 hover:bg-surface-2 hover:text-text-1'
              }`}
            >
              {focusReading ? '双栏' : '全宽'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭预览"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-sm text-text-3 hover:bg-surface-2 hover:text-text-1 shrink-0 cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div
          className={
            focusReading
              ? 'flex min-h-0 flex-1 flex-col'
              : 'grid min-h-0 flex-1 grid-cols-1 min-[960px]:grid-cols-12'
          }
        >
          {/* 左侧：按资源类型分别展示 PPT 幻灯片在线预览 / 静态文档正文预览 / 本机同步音视频播放器 */}
          {!focusReading && (
          <div className="flex flex-col justify-between border-b min-[960px]:border-b-0 min-[960px]:border-r border-bd bg-surface-2/25 p-5 min-[960px]:col-span-5 min-h-0 max-h-[42vh] min-[960px]:max-h-none overflow-hidden">
            {preview.previewKind === 'ppt' ? (
              <div className="flex flex-1 flex-col min-h-0 gap-3">
                <div className="flex flex-1 min-h-0 items-center justify-center overflow-hidden">
                  <div className="flex aspect-video w-full max-h-full items-center justify-center rounded-xl border border-bd bg-neutral-950/95 p-1.5 overflow-hidden">
                    {loadingPptSlices ? (
                      <div className="text-xs text-white/75 animate-pulse">正在加载幻灯片…</div>
                    ) : pptSlicesError ? (
                      <div className="max-w-sm text-center text-xs text-amber-300 px-4">{pptSlicesError}</div>
                    ) : pptSlices[pptSlideIdx] ? (
                      (() => {
                        const rawUrl = pptSlices[pptSlideIdx].url
                        const resolvedSrc = pptImageDataUrls[rawUrl]
                        if (resolvedSrc) {
                          return (
                            <img
                              src={resolvedSrc}
                              alt={`第 ${pptSlideIdx + 1} 页幻灯片`}
                              className="h-full w-full object-contain rounded-lg"
                            />
                          )
                        }
                        if (loadingPptImage) {
                          return <div className="text-xs text-white/75 animate-pulse">正在加载第 {pptSlideIdx + 1} 页…</div>
                        }
                        if (pptImageError) {
                          return <div className="max-w-sm text-center text-xs text-amber-300 px-4">{pptImageError}</div>
                        }
                        if (typeof window !== 'undefined' && typeof window.api?.canvas?.fetchPptImageDataUrl === 'function') {
                          return <div className="text-xs text-white/75 animate-pulse">正在加载第 {pptSlideIdx + 1} 页…</div>
                        }
                        if (!isSafeExternalUrl(rawUrl)) {
                          return <div className="max-w-sm text-center text-xs text-amber-300 px-4">幻灯片链接无效，暂无法预览</div>
                        }
                        return (
                          <img
                            src={rawUrl}
                            alt={`第 ${pptSlideIdx + 1} 页幻灯片`}
                            className="h-full w-full object-contain rounded-lg"
                          />
                        )
                      })()
                    ) : (
                      <div className="text-xs text-white/70">当前讲次暂无在线 PPT 切片</div>
                    )}
                  </div>
                </div>

                {/* 极简底部翻页与下载条（单行不折行） */}
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5">
                    {pptSlices.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={pptSlideIdx <= 0}
                          onClick={() => setPptSlideIdx(i => Math.max(0, i - 1))}
                          title="上一页 (←)"
                          className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs text-text-2 hover:bg-surface-2 disabled:opacity-35 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          ‹
                        </button>
                        <span className="px-1.5 font-mono text-xs text-text-2 whitespace-nowrap tabular-nums">
                          {pptSlideIdx + 1} / {pptSlices.length}
                        </span>
                        <button
                          type="button"
                          disabled={pptSlideIdx >= pptSlices.length - 1}
                          onClick={() => setPptSlideIdx(i => Math.min(pptSlices.length - 1, i + 1))}
                          title="下一页 (→)"
                          className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs text-text-2 hover:bg-surface-2 disabled:opacity-35 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          ›
                        </button>
                      </>
                    )}
                    {pptSlices[pptSlideIdx]?.createSec > 0 && (
                      <span className="ml-1 font-mono text-2xs text-text-4 whitespace-nowrap tabular-nums">
                        {formatMsTimestamp(pptSlices[pptSlideIdx].createSec * 1000)}
                      </span>
                    )}
                  </div>
                  {onTriggerDownload && (
                    <button
                      type="button"
                      onClick={() => {
                        onTriggerDownload()
                        onClose()
                      }}
                      className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white hover:bg-accent-light whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      下载 PDF
                    </button>
                  )}
                </div>

                {pptSlices.length > 1 && (
                  <div className="flex gap-1 overflow-x-auto pb-0.5 shrink-0 no-scrollbar">
                    {pptSlices.map((s, idx) => (
                      <button
                        key={`${s.index}_${s.url}`}
                        type="button"
                        onClick={() => setPptSlideIdx(idx)}
                        className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-3xs whitespace-nowrap transition-colors cursor-pointer ${
                          idx === pptSlideIdx
                            ? 'bg-accent text-white font-semibold'
                            : 'text-text-3 hover:bg-surface-2 hover:text-text-1'
                        }`}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : preview.previewKind === 'document' ? (
              <div className="flex flex-1 flex-col min-h-0 gap-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-1">
                    课件正文预览{docPageCount ? `（共 ${docPageCount} 页）` : ''}
                  </span>
                  {onTriggerDownload && (
                    <button
                      type="button"
                      onClick={() => {
                        onTriggerDownload()
                        onClose()
                      }}
                      className="rounded-lg bg-accent px-2.5 py-1 text-2xs font-semibold text-white hover:bg-accent-light cursor-pointer"
                    >
                      下载原文件
                    </button>
                  )}
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto rounded-2xl border border-bd bg-surface-1 p-4">
                  {loadingDocPreview ? (
                    <div className="py-12 text-center text-xs text-text-3 animate-pulse">
                      正在读取课件正文内容…
                    </div>
                  ) : docPreviewError ? (
                    <div className="py-10 text-center text-xs text-amber-600 dark:text-amber-400 leading-relaxed px-4">
                      {docPreviewError}
                    </div>
                  ) : docPreviewText ? (
                    <pre className="whitespace-pre-wrap text-xs leading-relaxed text-text-2 font-sans select-text">
                      {docPreviewText}
                    </pre>
                  ) : (
                    <div className="py-12 text-center text-xs text-text-3">暂无可显示的文档正文</div>
                  )}
                </div>
              </div>
            ) : (
              <>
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
                          onTimeUpdate={e => {
                            const ms = e.currentTarget.currentTime * 1000
                            const idx = segments.findIndex(seg => ms >= seg.startTime && ms <= seg.endTime)
                            setActiveSegIndex(prev => (prev === idx ? prev : idx))
                          }}
                          className="w-full"
                        />
                      </div>
                    ) : (
                      <video
                        ref={mediaRef}
                        controls
                        src={mediaUrl}
                        onTimeUpdate={e => {
                          const ms = e.currentTarget.currentTime * 1000
                          const idx = segments.findIndex(seg => ms >= seg.startTime && ms <= seg.endTime)
                          setActiveSegIndex(prev => (prev === idx ? prev : idx))
                        }}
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
                    <span className="shrink-0 text-accent font-semibold whitespace-nowrap">点击右侧时间戳即可跳播</span>
                  </div>
                )}
              </>
            )}
          </div>
          )}

          {/* 右侧：逐字稿检索 / 官方概要与导图 / AI 课堂总结 */}
          <div
            className={`flex flex-col min-h-0 bg-surface-1 ${
              focusReading ? 'flex-1' : 'min-[960px]:col-span-7'
            }`}
          >
            <div className="flex items-center justify-between gap-3 border-b border-bd px-5 shrink-0">
              <div
                role="tablist"
                aria-label="讲次内容视图"
                className="flex items-center gap-5 overflow-x-auto no-scrollbar text-xs"
              >
                {(preview.previewKind === 'document'
                  ? [{ key: 'ai' as const, label: 'AI 文档总结' }]
                  : [
                      { key: 'transcript' as const, label: '逐字稿检索' },
                      { key: 'official' as const, label: '概要与导图' },
                      { key: 'ai' as const, label: 'AI 课堂总结' }
                    ]
                ).map(tab => {
                  const selected = rightTab === tab.key
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        setRightTab(tab.key)
                        setActionMsg(null)
                      }}
                      className={`relative flex-none whitespace-nowrap py-2.5 font-medium transition-colors cursor-pointer ${
                        selected
                          ? 'text-text-1 font-semibold after:content-[""] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-text-1'
                          : 'text-text-3 hover:text-text-1'
                      }`}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {actionMsg && (
                  <span className="text-2xs text-text-3 whitespace-nowrap shrink-0">
                    {actionMsg}
                  </span>
                )}
                {rightTab === 'ai' && (chatMessages.length > 0 || pendingUserMsg) && (
                  <button
                    type="button"
                    onClick={() => void handleClearChat()}
                    title="清空当前讲次对话记忆，开启新对话"
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs text-text-3 hover:bg-surface-2 hover:text-text-1 whitespace-nowrap transition-colors cursor-pointer"
                  >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M8 3.25v9.5M3.25 8h9.5" strokeLinecap="round" />
                    </svg>
                    <span>新对话</span>
                  </button>
                )}
              </div>
            </div>

            {rightTab === 'transcript' && (
              <>
                <div className="border-b border-bd px-4 py-3 space-y-2 shrink-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-text-2 whitespace-nowrap">关键词全文检索</span>
                      {segments.length > 0 && (
                        <span className="text-2xs text-text-3 whitespace-nowrap tabular-nums">
                          {searchQuery.trim()
                            ? `匹配 ${filteredSegments.length} / ${segments.length} 句`
                            : `共 ${segments.length} 句`}
                        </span>
                      )}
                    </div>
                    {segments.length > 0 && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            const cleanTitle = cleanSummaryFileBaseName(title)
                            await saveExportFile(
                              `${cleanTitle}.srt`,
                              formatTranscriptAsSrt(segments),
                              '已导出字幕 (.srt)'
                            )
                          }}
                          className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          导出字幕 (.srt)
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportCurrentTab()}
                          title="导出笔记 (Ctrl+S)"
                          className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          导出笔记 (.md)
                        </button>
                      </div>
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
                  ) : !hasLectureDataSource ? (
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
                      const active = mediaUrl !== null && activeSegIndex >= 0 && segments[activeSegIndex] === seg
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
                    正在获取官方概要与思维导图…
                  </div>
                ) : !hasLectureDataSource ? (
                  <div className="py-12 text-center text-xs text-text-3 px-4">
                    当前来源未提供官方概要与思维导图，可切换「AI 课堂总结」自行提炼。
                  </div>
                ) : officialError ? (
                  <div className="py-12 text-center text-xs text-warning px-4">{officialError}</div>
                ) : !officialSummary ? (
                  <div className="py-12 text-center text-xs text-text-3 px-4">
                    该讲次暂未生成官方概要与思维导图，可切换「AI 课堂总结」自行提炼。
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => handleSaveToDailyJournal(buildOfficialSummaryMarkdown(title, officialSummary))}
                        className="rounded-lg border border-accent/35 bg-accent/8 px-2.5 py-1 text-2xs font-medium text-accent hover:bg-accent/15 cursor-pointer"
                        title="将本讲官方概要摘录到今天的每日日记中"
                      >
                        记入今日日记
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportCurrentTab()}
                        className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                      >
                        导出导图 (.md)
                      </button>
                      {preview.platform === 'canvas' && preview.videoCourseId && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.api?.canvas?.exportSummaryDocx || !preview.videoCourseId) return
                            const r = await window.api.canvas.exportSummaryDocx(
                              preview.videoCourseId,
                              `${cleanSummaryFileBaseName(title)}-官方概要.docx`,
                              undefined,
                              preview.canvasCourseId
                            )
                            if (r.ok) setActionMsg('已导出 Word 概要')
                            else if (r.error) setActionMsg(r.error)
                          }}
                          className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                        >
                          导出官方概要 (.docx)
                        </button>
                      )}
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
              <div className="flex-1 flex flex-col min-h-0">
                {/* DeepSeek 极简多轮对话阅读区 */}
                <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
                  <div className="mx-auto max-w-3xl space-y-5">
                    {aiError && (
                      <div className="flex items-start justify-between gap-2 rounded-xl bg-rose-500/10 px-4 py-3 text-xs text-rose-600 dark:text-rose-400">
                        <span className="min-w-0 flex-1 whitespace-normal break-words">{aiError}</span>
                        <button
                          type="button"
                          onClick={() =>
                            useAppStore.getState().openFeedbackModal({
                              type: 'ai',
                              description: `课堂 AI 总结报错（${title}）：${aiError}`
                            })
                          }
                          className="shrink-0 underline hover:opacity-80 cursor-pointer"
                        >
                          反馈此问题
                        </button>
                      </div>
                    )}

                    {/* 空对话态：居中引导 + 3 个可直点起手词 */}
                    {chatMessages.length === 0 && !pendingUserMsg && !generatingAi && (
                      <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 text-center">
                        <div className="text-sm font-medium text-text-2">围绕本讲随时提问</div>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {[
                            '整理本讲复习讲义',
                            '提炼核心公式与易错点',
                            '通俗讲明白本讲重难点'
                          ].map(prompt => (
                            <button
                              key={prompt}
                              type="button"
                              onClick={() => void handleSendChatMessage(prompt)}
                              className="rounded-full border border-bd bg-surface-1 px-3.5 py-1.5 text-xs text-text-2 hover:border-bd-strong hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                            >
                              {prompt}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 已保存的历史对话气泡流 */}
                    {chatMessages.map((msg, idx) => {
                      const isLastAssistant =
                        msg.role === 'assistant' && lastAssistantMessage?.id === msg.id
                      const prevUserMsg =
                        msg.role === 'assistant' && idx > 0 && chatMessages[idx - 1]?.role === 'user'
                          ? chatMessages[idx - 1]
                          : null
                      const thinkingOpen = Boolean(expandedThinkingIds[msg.id])
                      const timeLabel = formatRelativeTime(msg.createdAt)
                      return (
                        <div key={msg.id} className="space-y-4">
                          {msg.role === 'user' ? (
                            <div className="group flex flex-col items-end gap-1">
                              <div className="max-w-[82%] rounded-2xl bg-surface-2 px-4 py-2.5 text-xs leading-relaxed text-text-1 whitespace-pre-wrap break-words select-text">
                                {msg.content}
                              </div>
                              <div className="flex items-center gap-1.5 pr-1 text-3xs text-text-4 select-none">
                                {timeLabel && <span>{timeLabel}</span>}
                                <button
                                  type="button"
                                  onClick={() => void handleCopyAi(msg.content, msg.id)}
                                  aria-label="复制"
                                  title="复制"
                                  className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                                >
                                  <CopyMdIcon copied={copiedMsgKey === msg.id} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRollbackLectureMessage(msg.id)}
                                  aria-label="回滚重发"
                                  title="回滚到此轮并修改重发"
                                  className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                                >
                                  <RollbackIcon />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-2.5">
                              {/* 已查阅的资料工具微标（低调单行，不抢正文视觉） */}
                              {msg.toolTraces && msg.toolTraces.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {msg.toolTraces.map(tr => (
                                    <span
                                      key={tr.id}
                                      className="inline-flex items-center gap-1 rounded-md bg-surface-2/80 px-2 py-0.5 text-2xs text-text-3"
                                    >
                                      <span>{tr.label}</span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {/* 折叠思考记录 */}
                              {msg.thinking && (
                                <div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedThinkingIds(prev => ({
                                        ...prev,
                                        [msg.id]: !prev[msg.id]
                                      }))
                                    }
                                    className="inline-flex items-center gap-1.5 text-xs text-text-3 hover:text-text-2 transition-colors cursor-pointer select-none"
                                  >
                                    <span>
                                      {msg.thinkingSec
                                        ? `已思考（用时 ${msg.thinkingSec} 秒）`
                                        : '查看思考过程'}
                                    </span>
                                    <span className="text-2xs leading-none">
                                      {thinkingOpen ? '⌃' : '›'}
                                    </span>
                                  </button>
                                  {thinkingOpen && (
                                    <div className="mt-2 max-h-72 overflow-y-auto border-l-2 border-bd-strong pl-3.5 text-xs leading-relaxed text-text-3 whitespace-pre-wrap select-text">
                                      {msg.thinking}
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Markdown + KaTeX 正文 */}
                              <MarkdownRenderer content={msg.content} />

                              {/* 极简纯图标底栏：复制 MD / 导出 .md / 重新生成 + 相对时间 */}
                              <div className="flex items-center gap-1.5 pt-0.5 text-3xs text-text-4 select-none">
                                <button
                                  type="button"
                                  onClick={() => void handleCopyAi(msg.content, msg.id)}
                                  aria-label="复制 Markdown"
                                  title="复制 Markdown (Ctrl+Shift+C)"
                                  className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                                >
                                  <CopyMdIcon copied={copiedMsgKey === msg.id} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleExportAi(msg.content)}
                                  aria-label="导出 Markdown"
                                  title="导出 .md (Ctrl+S)"
                                  className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                                >
                                  <ExportMdIcon />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveToDailyJournal(msg.content)}
                                  aria-label="记入今日日记"
                                  title="将此段总结记入今天的每日日记"
                                  className="rounded px-1.5 py-0.5 text-2xs font-medium text-text-3 hover:bg-accent/10 hover:text-accent transition-colors cursor-pointer"
                                >
                                  记入日记
                                </button>
                                {isLastAssistant && !generatingAi && prevUserMsg && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleRegenerateLectureMessage(prevUserMsg.id, prevUserMsg.content)
                                    }
                                    aria-label="重新生成"
                                    title="回滚本轮并重新生成"
                                    className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                                  >
                                    <RegenerateIcon />
                                  </button>
                                )}
                                {timeLabel && <span className="ml-1">{timeLabel}</span>}
                              </div>
                            </div>
                          )}

                          {/* 自动上下文压缩极浅分隔线 */}
                          {compactedUpToId && msg.id === compactedUpToId && (
                            <div
                              role="separator"
                              className="flex items-center gap-3 py-1 text-2xs text-text-4 select-none"
                            >
                              <div className="h-px flex-1 bg-bd" />
                              <span>已整理较早对话记忆</span>
                              <div className="h-px flex-1 bg-bd" />
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {/* 当前正在发送与流式生成中的本轮对话 */}
                    {pendingUserMsg && (
                      <div className="space-y-4">
                        <div className="flex justify-end">
                          <div className="max-w-[82%] rounded-2xl bg-surface-2 px-4 py-2.5 text-xs leading-relaxed text-text-1 whitespace-pre-wrap select-text">
                            {pendingUserMsg.content}
                          </div>
                        </div>

                        <div className="space-y-2.5">
                          {/* 工具调用实时微标 */}
                          {streamingTools.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {streamingTools.map(tr => (
                                <span
                                  key={tr.id}
                                  className={`inline-flex items-center gap-1 rounded-md bg-surface-2/80 px-2 py-0.5 text-2xs text-text-3 ${
                                    tr.status === 'running' ? 'animate-pulse' : ''
                                  }`}
                                >
                                  <span>{tr.label}</span>
                                </span>
                              ))}
                            </div>
                          )}

                          {/* 1. 等待首字：3 个安静灰点（压缩记忆时附简短状态） */}
                          {generatingAi && !streamingThinking && !streamingContent && (
                            <div className="flex items-center gap-2 py-1.5" aria-label="AI 正在思考">
                              <div className="flex items-center gap-1.5">
                                <span className="ds-wait-dot" />
                                <span className="ds-wait-dot" />
                                <span className="ds-wait-dot" />
                              </div>
                              {streamingStatus && (
                                <span className="text-2xs text-text-3">{streamingStatus}</span>
                              )}
                            </div>
                          )}

                          {/* 2. 实时思考流：细竖线 + 渐隐灰字，正文开始后自动收起 */}
                          {streamingThinking && (
                            <div>
                              <button
                                type="button"
                                onClick={() => setThinkingExpanded(v => !v)}
                                className="inline-flex items-center gap-1.5 text-xs text-text-3 hover:text-text-2 transition-colors cursor-pointer select-none"
                              >
                                <span>
                                  {streamingContent || !generatingAi
                                    ? `已思考（用时 ${Math.max(1, Math.round(streamingThinkingSec ?? aiElapsedSec))} 秒）`
                                    : '正在思考'}
                                </span>
                                <span className="text-2xs leading-none">
                                  {thinkingExpanded ? '⌃' : '›'}
                                </span>
                              </button>
                              {thinkingExpanded && (
                                <div
                                  ref={thinkScrollRef}
                                  className={`mt-2 border-l-2 border-bd-strong pl-3.5 text-xs leading-relaxed text-text-3 whitespace-pre-wrap select-text ${
                                    !streamingContent && generatingAi ? 'ds-think-scroll' : 'max-h-72 overflow-y-auto'
                                  }`}
                                >
                                  {streamingThinking}
                                </div>
                              )}
                            </div>
                          )}

                          {/* 3. 实时正文流 */}
                          {streamingContent && (
                            <MarkdownRenderer content={streamingContent} streaming={generatingAi} />
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* DeepSeek 底部圆角输入条 + 圆形发送/停止按钮 + 原地模型切换弹层 */}
                <div className="px-6 pb-4 pt-2 shrink-0">
                  <div className="mx-auto max-w-3xl space-y-2">
                    <div className="flex items-center gap-2 rounded-2xl border border-bd bg-surface-1 px-3.5 py-2 shadow-2xs transition-all hover:border-bd-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
                      <input
                        ref={lectureChatInputRef}
                        type="text"
                        value={chatInput}
                        onChange={e => setChatInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            if (!generatingAi) void handleSendChatMessage()
                          }
                        }}
                        placeholder={
                          chatMessages.length > 0
                            ? '继续追问本讲内容、公式推导或某页 PPT…'
                            : '提问本讲任意内容，或直接回车整理讲义…'
                        }
                        className="input-plain flex-1 min-w-0 text-xs text-text-1 placeholder:text-text-4"
                      />
                      {generatingAi ? (
                        <button
                          type="button"
                          onClick={() => {
                            cancelActiveAiStream()
                            setGeneratingAi(false)
                            setPendingUserMsg(null)
                            setStreamingStatus(null)
                          }}
                          aria-label="停止生成"
                          title="停止生成"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-text-1 text-surface-1 hover:opacity-85 transition-opacity cursor-pointer"
                        >
                          <span className="h-2.5 w-2.5 rounded-[2px] bg-current" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSendChatMessage()}
                          aria-label="发送消息"
                          title="发送 (Enter)"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-light transition-colors cursor-pointer"
                        >
                          <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2">
                            <path d="M10 15V5M10 5l-4.5 4.5M10 5l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      )}
                    </div>
                    <div className="flex items-center justify-between px-1 text-2xs text-text-3">
                      <div ref={modelPickerRef} className="relative">
                        <button
                          type="button"
                          aria-haspopup="listbox"
                          aria-expanded={modelPickerOpen}
                          onClick={() => {
                            if (aiProviderPreset === 'qoder') {
                              setModelPickerOpen(v => !v)
                            } else {
                              setActiveTab('settings')
                              setPendingJumpTarget({ tab: 'settings', settingsNav: 'ai', ts: Date.now() })
                              onClose()
                            }
                          }}
                          title={aiProviderPreset === 'qoder' ? '点击直接切换模型' : '前往 AI 服务设置'}
                          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                        >
                          <span className="max-w-[220px] truncate">{modelDisplayLabel}</span>
                          {aiProviderPreset === 'qoder' && (
                            <span className="text-3xs text-text-4">{modelPickerOpen ? '▴' : '▾'}</span>
                          )}
                        </button>
                        {modelPickerOpen && aiProviderPreset === 'qoder' && (
                          <div
                            role="listbox"
                            aria-label="选择课堂总结模型"
                            className="absolute bottom-full left-0 z-30 mb-1.5 w-56 overflow-hidden rounded-xl border border-bd-strong bg-surface-1 p-1 shadow-xl"
                          >
                            <div className="max-h-56 overflow-y-auto space-y-0.5">
                              {loadingModels && liveModels.length === 0 ? (
                                <div className="px-2.5 py-2 text-2xs text-text-3">正在获取可用模型…</div>
                              ) : liveModels.length === 0 ? (
                                <div className="px-2.5 py-2 text-2xs text-text-3">暂无可用模型，请检查 AI 服务状态</div>
                              ) : (
                                liveModels.map(m => {
                                  const active = m === aiModel
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      role="option"
                                      aria-selected={active}
                                      onClick={() => {
                                        setAiConfig({ aiModel: m })
                                        setModelPickerOpen(false)
                                        setActionMsg(`已切换模型：${m}`)
                                      }}
                                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                                        active
                                          ? 'bg-accent/10 font-medium text-accent'
                                          : 'text-text-1 hover:bg-surface-2'
                                      }`}
                                    >
                                      <span className="truncate font-mono">{m}</span>
                                      {active && <span className="shrink-0 text-2xs">✓</span>}
                                    </button>
                                  )
                                })
                              )}
                            </div>
                            <div className="mt-1 border-t border-bd pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setModelPickerOpen(false)
                                  setActiveTab('settings')
                                  setPendingJumpTarget({ tab: 'settings', settingsNav: 'ai', ts: Date.now() })
                                  onClose()
                                }}
                                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-2xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
                              >
                                <span>管理 AI 设置</span>
                                <span>›</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode
}
