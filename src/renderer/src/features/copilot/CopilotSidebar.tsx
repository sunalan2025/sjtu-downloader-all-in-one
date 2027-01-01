import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import type {
  AiCopilotMessage,
  AiCopilotSession,
  AiCopilotSessionMeta,
  AiPendingApproval,
  AiToolTrace,
  AiUserQuestionPrompt,
  QoderQuotaSnapshot
} from '@shared/types'
import { formatDate, formatRelativeTime, pickPreferredLiveModel } from '@shared/utils'
import { useAppStore } from '../../store/app'
import { buildJournalExcerpt } from '@shared/planner-utils'
import { AI_CONTEXT_DEFAULTS } from '@shared/config/defaults'
import { MarkdownRenderer } from '../../components/MarkdownRenderer'
import {
  CopyMdIcon,
  ExportMdIcon,
  MiniProgressRing,
  RegenerateIcon,
  RollbackIcon
} from '../../components/ChatActionIcons'
import { CenteredChevron, CopilotProcessTree } from './CopilotProcessTree'

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString('zh-CN')
}

/** 轻量只读上下文同步：防抖同步应用当前页与脱敏课程/日程概览到主进程（绝不传任何密钥或 Cookie） */
export function useCopilotContextSync(enabled: boolean): void {
  const {
    activeTab,
    auth,
    cloudUserToken,
    cloudSpaceInfo,
    cloudDestRoot,
    localDestRoot,
    downloadMode,
    theme,
    concurrency,
    maxDownloadSpeedKBps,
    ddlReminderEnabled,
    ddlReminderHoursBefore,
    aiProviderPreset,
    aiModel,
    pptSaveImages,
    autoDownloadUpdate,
    fileConflictStrategy,
    canvasCourses,
    courses,
    cnmoocCourses,
    scheduleEventsCache,
    manualTodos,
    journalByDate,
    downloadHistory
  } = useAppStore(
    useShallow(s => ({
      activeTab: s.activeTab,
      auth: s.auth,
      cloudUserToken: s.cloudUserToken,
      cloudSpaceInfo: s.cloudSpaceInfo,
      cloudDestRoot: s.cloudDestRoot,
      localDestRoot: s.localDestRoot,
      downloadMode: s.downloadMode,
      theme: s.theme,
      concurrency: s.concurrency,
      maxDownloadSpeedKBps: s.maxDownloadSpeedKBps,
      ddlReminderEnabled: s.ddlReminderEnabled,
      ddlReminderHoursBefore: s.ddlReminderHoursBefore,
      aiProviderPreset: s.aiProviderPreset,
      aiModel: s.aiModel,
      pptSaveImages: s.pptSaveImages,
      autoDownloadUpdate: s.autoDownloadUpdate,
      fileConflictStrategy: s.fileConflictStrategy,
      canvasCourses: s.canvasCourses,
      courses: s.courses,
      cnmoocCourses: s.cnmoocCourses,
      scheduleEventsCache: s.scheduleEventsCache,
      manualTodos: s.manualTodos,
      journalByDate: s.journalByDate,
      downloadHistory: s.downloadHistory
    }))
  )

  useEffect(() => {
    if (!enabled || !window.api?.ai?.copilotSyncContext) return
    const timer = window.setTimeout(() => {
      void window.api.ai
        .copilotSyncContext({
          activeTab,
          loggedIn: Boolean(auth?.loggedIn),
          accountName: auth?.accountName,
          studentId: auth?.studentId,
          cloudConnected: Boolean(cloudUserToken),
          cloudSpaceUsedBytes: cloudSpaceInfo?.size ? Number(cloudSpaceInfo.size) : undefined,
          cloudSpaceCapacityBytes: cloudSpaceInfo?.capacity ? Number(cloudSpaceInfo.capacity) : undefined,
          cloudDestRoot,
          localDestRoot,
          downloadMode,
          theme,
          concurrency,
          maxDownloadSpeedKBps,
          ddlReminderEnabled,
          ddlReminderHoursBefore,
          aiProviderPreset,
          aiModel,
          pptSaveImages,
          autoDownloadUpdate,
          fileConflictStrategy,
          canvasCourses: canvasCourses.map(c => ({
            id: c.courseId,
            name: c.name,
            term: c.term,
            teacher: c.teachers?.join('、')
          })),
          auditedCourses: courses.map(c => ({
            resourceId: c.id,
            name: c.name,
            teacher: c.teacher,
            term: c.term
          })),
          cnmoocCourses: cnmoocCourses.map(c => ({
            courseId: c.courseId,
            name: c.name
          })),
          scheduleEvents: scheduleEventsCache.map(ev => ({
            id: ev.id,
            title: ev.title,
            type: ev.type,
            startTime: ev.startTime,
            endTime: ev.endTime,
            location: ev.location,
            courseName: ev.courseName,
            teacher: ev.teacher,
            submissionStatus: ev.submissionStatus
          })),
          recentDownloads: downloadHistory.slice(0, 40).map(h => ({
            taskId: h.taskId,
            fileName: h.fileName,
            courseName: h.courseName,
            status: h.cloudPath && !h.filePath ? '已转存云盘' : '已完成',
            filePath: h.filePath
          })),
          manualTodos: manualTodos.slice(0, 120),
          journalEntries: Object.values(journalByDate)
            .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
            .slice(0, 30)
            .map(j => ({
              dateKey: j.dateKey,
              mood: j.mood,
              tags: j.tags,
              excerpt: buildJournalExcerpt(j.content, 160),
              updatedAt: j.updatedAt
            }))
        })
        .catch(() => undefined)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [
    activeTab,
    aiModel,
    aiProviderPreset,
    auth,
    autoDownloadUpdate,
    canvasCourses,
    cloudDestRoot,
    cloudSpaceInfo,
    cloudUserToken,
    cnmoocCourses,
    concurrency,
    courses,
    ddlReminderEnabled,
    ddlReminderHoursBefore,
    downloadHistory,
    downloadMode,
    enabled,
    fileConflictStrategy,
    journalByDate,
    localDestRoot,
    manualTodos,
    maxDownloadSpeedKBps,
    pptSaveImages,
    scheduleEventsCache,
    theme
  ])
}

export interface CopilotSidebarProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const MIN_PANEL_WIDTH = 360
const MAX_PANEL_WIDTH = 560
const DEFAULT_PANEL_WIDTH = 400

export function CopilotSidebar({ open, onOpenChange }: CopilotSidebarProps) {
  useCopilotContextSync(open)

  const [panelWidth, setPanelWidth] = useState(DEFAULT_PANEL_WIDTH)
  const [narrowViewport, setNarrowViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 960 : false
  )
  const [viewMode, setViewMode] = useState<'chat' | 'history'>('chat')
  const [sessions, setSessions] = useState<AiCopilotSessionMeta[]>([])
  const [activeSession, setActiveSession] = useState<AiCopilotSession | null>(null)
  const [chatInput, setChatInput] = useState('')
  const [pendingUserMsg, setPendingUserMsg] = useState<AiCopilotMessage | null>(null)
  const [streamingContent, setStreamingContent] = useState('')
  const [streamingTools, setStreamingTools] = useState<AiToolTrace[]>([])
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null)
  const [pendingApprovals, setPendingApprovals] = useState<AiPendingApproval[]>([])
  const [pendingQuestions, setPendingQuestions] = useState<AiUserQuestionPrompt[]>([])
  const [customQuestionInputs, setCustomQuestionInputs] = useState<Record<string, string>>({})
  const [aiElapsedSec, setAiElapsedSec] = useState(0)
  const [generating, setGenerating] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false)
  const [qoderQuota, setQoderQuota] = useState<QoderQuotaSnapshot | null>(null)
  const [compactingNow, setCompactingNow] = useState(false)
  const [approvalDirOverrides, setApprovalDirOverrides] = useState<Record<string, string>>({})
  const [liveModels, setLiveModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)

  const activeReqIdRef = useRef<string | null>(null)
  const startTsRef = useRef<number | null>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const chatInputRef = useRef<HTMLInputElement>(null)
  const modelPickerRef = useRef<HTMLDivElement>(null)
  const contextPopoverRef = useRef<HTMLDivElement>(null)
  const hasLoadedInitialSessionRef = useRef(false)
  const streamingContentRef = useRef('')
  const streamingFlushTimerRef = useRef<number | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const focusTimerRef = useRef<number | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const [pendingDockCollapsed, setPendingDockCollapsed] = useState(false)

  const clearStreamingBuffer = useCallback((): void => {
    streamingContentRef.current = ''
    if (streamingFlushTimerRef.current !== null) {
      clearTimeout(streamingFlushTimerRef.current)
      streamingFlushTimerRef.current = null
    }
    setStreamingContent('')
  }, [])

  useEffect(() => {
    return () => {
      if (streamingFlushTimerRef.current !== null) window.clearTimeout(streamingFlushTimerRef.current)
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current)
      resizeCleanupRef.current?.()
    }
  }, [])

  const {
    aiProviderPreset,
    aiEndpointUrl,
    aiModel,
    aiCustomSystemPrompt,
    setAiConfig,
    setActiveTab,
    setPendingJumpTarget
  } = useAppStore(
    useShallow(s => ({
      aiProviderPreset: s.aiProviderPreset,
      aiEndpointUrl: s.aiEndpointUrl,
      aiModel: s.aiModel,
      aiCustomSystemPrompt: s.aiCustomSystemPrompt,
      setAiConfig: s.setAiConfig,
      setActiveTab: s.setActiveTab,
      setPendingJumpTarget: s.setPendingJumpTarget
    }))
  )

  useEffect(() => {
    const onResize = (): void => setNarrowViewport(window.innerWidth < 960)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onOpenCopilot = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ draft?: string }>).detail
      setViewMode('chat')
      if (detail?.draft) {
        setChatInput(detail.draft)
      }
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current)
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null
        chatInputRef.current?.focus()
      }, 60)
    }
    window.addEventListener('app:open-copilot', onOpenCopilot)
    return () => window.removeEventListener('app:open-copilot', onOpenCopilot)
  }, [])

  const refreshSessions = useCallback(async (): Promise<AiCopilotSessionMeta[]> => {
    if (!window.api?.ai?.copilotListSessions) return []
    try {
      const list = await window.api.ai.copilotListSessions()
      setSessions(list)
      return list
    } catch {
      return []
    }
  }, [])

  // 展开侧栏时仅初次加载最近会话列表（不随 activeSession 变更反复请求模型列表）
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void refreshSessions().then(async list => {
      if (cancelled || hasLoadedInitialSessionRef.current || list.length === 0) return
      hasLoadedInitialSessionRef.current = true
      const loaded = await window.api?.ai?.copilotLoadSession?.(list[0].id).catch(() => null)
      if (!cancelled && loaded) {
        setActiveSession(prev => prev ?? loaded)
      }
    })
    return () => {
      cancelled = true
    }
  }, [open, refreshSessions])

  useEffect(() => {
    if (!open || aiProviderPreset !== 'qoder' || !window.api?.ai?.qoderModels) return
    let cancelled = false
    setLoadingModels(true)
    window.api.ai
      .qoderModels()
      .then(res => {
        if (cancelled) return
        if (res.ok && res.models.length > 0) {
          setLiveModels(res.models)
          const cur = useAppStore.getState().aiModel
          if (!cur || !res.models.includes(cur)) {
            const picked = pickPreferredLiveModel(res.models, cur)
            if (picked) setAiConfig({ aiModel: picked })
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

  // 订阅流式事件（思考 / 工具调用 / L1 审批卡 / 页面导航 / 正文增量 / 压缩 / 完成）
  useEffect(() => {
    if (!window.api?.ai?.onCopilotStream) return
    return window.api.ai.onCopilotStream(ev => {
      const isExternalMcpAction =
        ev.requestId === 'mcp' &&
        (ev.type === 'navigate' || ev.type === 'preferences_updated' || ev.type === 'refresh_triggered')
      if (!isExternalMcpAction && (!activeReqIdRef.current || ev.requestId !== activeReqIdRef.current)) return
      if (ev.type === 'status' && ev.status) {
        setStreamingStatus(ev.status)
      } else if (ev.type === 'navigate' && ev.jumpTarget) {
        if (ev.jumpTarget.scheduleViewMode) {
          useAppStore.getState().setScheduleViewMode(ev.jumpTarget.scheduleViewMode)
        }
        if (ev.jumpTarget.selectedDate) {
          useAppStore.getState().setSelectedScheduleDate(ev.jumpTarget.selectedDate)
        }
        setActiveTab(ev.jumpTarget.tab)
        setPendingJumpTarget(ev.jumpTarget)
      } else if (ev.type === 'feedback_prefill' && ev.feedbackPrefill) {
        useAppStore.getState().openFeedbackModal(ev.feedbackPrefill)
      } else if (ev.type === 'preferences_updated' && ev.preferencesPatch) {
        const p = ev.preferencesPatch
        const st = useAppStore.getState()
        if (p.theme) st.setTheme(p.theme)
        if (p.localDestRoot !== undefined) st.setLocalDestRoot(p.localDestRoot)
        if (p.cloudDestRoot !== undefined) st.setCloudDestRoot(p.cloudDestRoot)
        if (p.downloadMode) st.setDownloadMode(p.downloadMode)
        if (typeof p.concurrency === 'number') st.setConcurrency(p.concurrency)
        if (typeof p.maxDownloadSpeedKBps === 'number') st.setMaxDownloadSpeedKBps(p.maxDownloadSpeedKBps)
        if (typeof p.ddlReminderEnabled === 'boolean') st.setDdlReminderEnabled(p.ddlReminderEnabled)
        if (typeof p.ddlReminderHoursBefore === 'number') st.setDdlReminderHoursBefore(p.ddlReminderHoursBefore)
        if (p.aiModel) st.setAiConfig({ aiModel: p.aiModel })
        if (typeof p.pptSaveImages === 'boolean') st.setPptSaveImages(p.pptSaveImages)
        if (typeof p.autoDownloadUpdate === 'boolean') st.setAutoDownloadUpdate(p.autoDownloadUpdate)
        if (p.fileConflictStrategy) st.setFileConflictStrategy(p.fileConflictStrategy)
      } else if (ev.type === 'refresh_triggered' && ev.refreshTarget) {
        if (ev.refreshTarget === 'schedule') {
          void window.api?.schedule
            ?.fetchEvents?.()
            .then(res => {
              if (res?.ok && Array.isArray(res.events)) {
                useAppStore.getState().setScheduleEventsCache(res.events)
              }
            })
            .catch(() => undefined)
        }
        window.dispatchEvent(new CustomEvent('app:copilot-refresh', { detail: { target: ev.refreshTarget } }))
      } else if (ev.type === 'approval_required' && ev.approval) {
        const incoming = ev.approval
        setPendingApprovals(prev => [...prev.filter(a => a.approvalId !== incoming.approvalId), incoming])
      } else if (ev.type === 'approval_resolved' && ev.approval) {
        const resolved = ev.approval
        setPendingApprovals(prev =>
          prev.map(a => (a.approvalId === resolved.approvalId ? resolved : a))
        )
      } else if (ev.type === 'question_required' && ev.question) {
        const incoming = ev.question
        setPendingQuestions(prev => [...prev.filter(q => q.questionId !== incoming.questionId), incoming])
      } else if (ev.type === 'question_resolved' && ev.question) {
        const resolved = ev.question
        setPendingQuestions(prev =>
          prev.map(q => (q.questionId === resolved.questionId ? resolved : q))
        )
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
      } else if (ev.type === 'compacted' && ev.session) {
        setActiveSession(prev =>
          prev
            ? {
                ...prev,
                compactedSummary: ev.session!.compactedSummary,
                compactedUpToMessageId: ev.session!.compactedUpToMessageId,
                compactedCount: ev.session!.compactedCount
              }
            : ev.session!
        )
      } else if (ev.type === 'thinking' && ev.thinking) {
        setStreamingStatus(null)
      } else if (ev.type === 'delta' && ev.delta) {
        setStreamingStatus(null)
        streamingContentRef.current += ev.delta
        if (streamingFlushTimerRef.current === null) {
          streamingFlushTimerRef.current = window.setTimeout(() => {
            streamingFlushTimerRef.current = null
            setStreamingContent(streamingContentRef.current)
          }, 60)
        }
      } else if (ev.type === 'done') {
        if (ev.session) setActiveSession(ev.session)
        setPendingUserMsg(null)
        clearStreamingBuffer()
        setStreamingTools([])
        setStreamingStatus(null)
        setPendingApprovals([])
        setPendingQuestions([])
        setGenerating(false)
        activeReqIdRef.current = null
        void refreshSessions()
      } else if (ev.type === 'error') {
        setGenerating(false)
        setPendingUserMsg(null)
        clearStreamingBuffer()
        setStreamingTools([])
        setStreamingStatus(null)
        setPendingApprovals([])
        setPendingQuestions([])
        activeReqIdRef.current = null
        if (ev.error && ev.error !== '已取消生成') {
          setErrorMsg(ev.error)
        }
      }
    })
  }, [clearStreamingBuffer, refreshSessions, setActiveTab, setPendingJumpTarget])

  useEffect(() => {
    if (!generating) return
    const t0 = startTsRef.current ?? Date.now()
    startTsRef.current = t0
    const timer = window.setInterval(() => {
      setAiElapsedSec(Math.max(1, Math.round((Date.now() - t0) / 1000)))
    }, 500)
    return () => window.clearInterval(timer)
  }, [generating])

  useEffect(() => {
    const el = chatScrollRef.current
    if (!el || !open || viewMode !== 'chat') return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 200
    if (nearBottom || pendingUserMsg || pendingApprovals.length > 0 || pendingQuestions.length > 0) {
      el.scrollTop = el.scrollHeight
    }
  }, [
    activeSession?.messages.length,
    open,
    pendingApprovals.length,
    pendingQuestions.length,
    pendingUserMsg,
    streamingContent,
    streamingTools.length,
    viewMode
  ])

  // 打开右下角上下文与额度浮层时实时刷新交大 Qoder 额度池
  useEffect(() => {
    if (!contextPopoverOpen || aiProviderPreset !== 'qoder' || !window.api?.ai?.qoderQuota) return
    let cancelled = false
    window.api.ai
      .qoderQuota()
      .then(res => {
        if (!cancelled && res?.ok) setQoderQuota(res)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [contextPopoverOpen, aiProviderPreset])

  useEffect(() => {
    if (!modelPickerOpen && !contextPopoverOpen) return
    const onOutside = (e: MouseEvent): void => {
      if (modelPickerOpen && modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setModelPickerOpen(false)
      }
      if (contextPopoverOpen && contextPopoverRef.current && !contextPopoverRef.current.contains(e.target as Node)) {
        setContextPopoverOpen(false)
      }
    }
    window.addEventListener('mousedown', onOutside)
    return () => window.removeEventListener('mousedown', onOutside)
  }, [modelPickerOpen, contextPopoverOpen])

  const cancelActive = useCallback((): void => {
    const id = activeReqIdRef.current
    if (id) {
      activeReqIdRef.current = null
      void window.api?.ai?.copilotCancel?.(id).catch(() => undefined)
    }
    setGenerating(false)
    setPendingUserMsg(null)
    clearStreamingBuffer()
    setPendingApprovals([])
    setPendingQuestions([])
    setStreamingStatus(null)
  }, [clearStreamingBuffer])

  const handleStartNewSession = useCallback(async (): Promise<void> => {
    cancelActive()
    setErrorMsg(null)
    setViewMode('chat')
    if (window.api?.ai?.copilotCreateSession) {
      const created = await window.api.ai.copilotCreateSession().catch(() => null)
      setActiveSession(created)
      void refreshSessions()
    } else {
      setActiveSession(null)
    }
  }, [cancelActive, refreshSessions])

  const handleSelectSession = useCallback(
    async (sessionId: string): Promise<void> => {
      cancelActive()
      setErrorMsg(null)
      const loaded = await window.api?.ai?.copilotLoadSession?.(sessionId).catch(() => null)
      if (loaded) {
        setActiveSession(loaded)
        setViewMode('chat')
      }
    },
    [cancelActive]
  )

  const handleDeleteSession = useCallback(
    async (sessionId: string): Promise<void> => {
      await window.api?.ai?.copilotDeleteSession?.(sessionId).catch(() => undefined)
      if (activeSession?.id === sessionId) {
        setActiveSession(null)
      }
      await refreshSessions()
    },
    [activeSession?.id, refreshSessions]
  )

  const handleSend = useCallback(
    async (overridePrompt?: string): Promise<void> => {
      if (!window.api?.ai?.copilotSendMessage) return
      const text = (overridePrompt !== undefined ? overridePrompt : chatInput).trim()
      if (!text || generating) return

      if (overridePrompt === undefined) setChatInput('')
      setViewMode('chat')
      setErrorMsg(null)

      const reqId = `cpr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      activeReqIdRef.current = reqId
      startTsRef.current = Date.now()
      setPendingUserMsg({
        id: `pending_${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: Date.now()
      })
      setGenerating(true)
      clearStreamingBuffer()
      setStreamingTools([])
      setStreamingStatus(null)
      setPendingApprovals([])
      setPendingQuestions([])
      setAiElapsedSec(0)

      try {
        const res = await window.api.ai.copilotSendMessage({
          requestId: reqId,
          sessionId: activeSession?.id,
          userMessage: text,
          provider: aiProviderPreset,
          endpointUrl: aiEndpointUrl,
          model: aiModel,
          customSystemPrompt: aiCustomSystemPrompt.trim() || undefined
        })
        if (res.ok && res.session) {
          setActiveSession(res.session)
          setPendingUserMsg(null)
          clearStreamingBuffer()
          setStreamingTools([])
          setPendingApprovals([])
          setPendingQuestions([])
          void refreshSessions()
        } else if (!res.ok && res.error && res.error !== '已取消生成') {
          setErrorMsg(res.error || '发送失败')
          setPendingUserMsg(null)
          if (overridePrompt === undefined) setChatInput(text)
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '发送失败')
        setPendingUserMsg(null)
        if (overridePrompt === undefined) setChatInput(text)
      } finally {
        if (activeReqIdRef.current === reqId) {
          activeReqIdRef.current = null
        }
        setGenerating(false)
        setStreamingStatus(null)
      }
    },
    [
      activeSession?.id,
      aiCustomSystemPrompt,
      aiEndpointUrl,
      aiModel,
      aiProviderPreset,
      chatInput,
      clearStreamingBuffer,
      generating,
      refreshSessions
    ]
  )

  const handleResolveApproval = useCallback(
    async (approvalId: string, approved: boolean): Promise<void> => {
      const overrideDir = approvalDirOverrides[approvalId]
      await window.api?.ai
        ?.copilotResolveApproval?.({
          approvalId,
          approved,
          ...(approved && overrideDir ? { overrides: { localDestDir: overrideDir } } : {})
        })
        .catch(() => undefined)
    },
    [approvalDirOverrides]
  )

  const handlePickApprovalDir = useCallback(async (approvalId: string): Promise<void> => {
    const picked = await window.api?.selectFolder?.().catch(() => null)
    if (picked) {
      setApprovalDirOverrides(prev => ({ ...prev, [approvalId]: picked }))
    }
  }, [])

  const handleResolveQuestion = useCallback(async (questionId: string, answer: string | null): Promise<void> => {
    await window.api?.ai?.copilotResolveQuestion?.({ questionId, answer }).catch(() => undefined)
  }, [])

  const handleManualCompact = useCallback(async (): Promise<void> => {
    if (!activeSession?.id || compactingNow || generating || !window.api?.ai?.copilotCompactSession) return
    setCompactingNow(true)
    setErrorMsg(null)
    try {
      const res = await window.api.ai.copilotCompactSession({
        sessionId: activeSession.id,
        provider: aiProviderPreset,
        endpointUrl: aiEndpointUrl,
        model: aiModel
      })
      if (res.ok && res.session) {
        setActiveSession(res.session)
        void refreshSessions()
      } else if (res.error) {
        setErrorMsg(res.error)
      }
    } finally {
      setCompactingNow(false)
    }
  }, [activeSession?.id, aiEndpointUrl, aiModel, aiProviderPreset, compactingNow, generating, refreshSessions])

  const flashNotice = useCallback((msg: string): void => {
    setNoticeMsg(msg)
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setNoticeMsg(prev => (prev === msg ? null : prev))
    }, 2400)
  }, [])

  const handleCopyMessage = useCallback(async (msgId: string, content: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(content)
      setCopiedKey(msgId)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedKey(prev => (prev === msgId ? null : prev))
      }, 1600)
    } catch {
      /* ignore */
    }
  }, [])

  const handleExportMessage = useCallback(
    async (content: string): Promise<void> => {
      if (!content || !window.api?.saveTextFile) return
      const titleBase = (activeSession?.title || 'AI助手笔记').replace(/[\\/:*?"<>|]/g, '').slice(0, 32)
      const r = await window.api.saveTextFile(`${titleBase}.md`, `${content}\n`)
      if (r.ok) flashNotice('已导出 Markdown 文件')
    },
    [activeSession?.title, flashNotice]
  )

  const handleRollbackToMessage = useCallback(
    async (messageId: string): Promise<void> => {
      if (!activeSession?.id || !window.api?.ai?.copilotRollback) return
      cancelActive()
      setErrorMsg(null)
      const res = await window.api.ai.copilotRollback({
        sessionId: activeSession.id,
        messageId
      })
      if (res.ok && res.session) {
        setActiveSession(res.session)
        if (typeof res.restoredPrompt === 'string' && res.restoredPrompt) {
          setChatInput(res.restoredPrompt)
          window.setTimeout(() => chatInputRef.current?.focus(), 0)
        }
        flashNotice('已回滚到该轮，可直接修改重发')
        void refreshSessions()
      } else if (res.error) {
        setErrorMsg(res.error)
      }
    },
    [activeSession?.id, cancelActive, flashNotice, refreshSessions]
  )

  const handleRegenerateFromUser = useCallback(
    async (userMsgId: string, userPrompt: string): Promise<void> => {
      if (!activeSession?.id || generating || !window.api?.ai?.copilotRollback) return
      const rolled = await window.api.ai.copilotRollback({
        sessionId: activeSession.id,
        messageId: userMsgId
      })
      if (rolled.ok && rolled.session) {
        setActiveSession(rolled.session)
      }
      await handleSend(userPrompt)
    },
    [activeSession?.id, generating, handleSend]
  )

  const handleRollbackQueuedTasks = useCallback(
    async (approvalId: string, taskIds: string[]): Promise<void> => {
      if (!window.api?.ai?.copilotRollbackTasks || taskIds.length === 0) return
      const res = await window.api.ai.copilotRollbackTasks({
        sessionId: activeSession?.id,
        approvalId,
        taskIds
      })
      if (res.ok) {
        if (res.session) setActiveSession(res.session)
        flashNotice(
          res.canceledCount > 0
            ? `已撤回 ${res.canceledCount} 项未完成任务`
            : '相关任务已完成，未改动已落盘文件'
        )
      } else if (res.error) {
        setErrorMsg(res.error)
      }
    },
    [activeSession?.id, flashNotice]
  )

  const handleStartResize = useCallback(
    (e: React.MouseEvent): void => {
      e.preventDefault()
      resizeCleanupRef.current?.()
      const startX = e.clientX
      const startW = panelWidth
      const onMove = (ev: MouseEvent): void => {
        const delta = startX - ev.clientX
        setPanelWidth(Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, startW + delta)))
      }
      const onUp = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        resizeCleanupRef.current = null
      }
      resizeCleanupRef.current = onUp
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [panelWidth]
  )

  const modelDisplayLabel = useMemo(() => {
    if (aiProviderPreset === 'qoder') return aiModel || '交大 Qoder'
    return aiModel || aiEndpointUrl || '自定义接口'
  }, [aiEndpointUrl, aiModel, aiProviderPreset])

  const messages = useMemo(() => activeSession?.messages ?? [], [activeSession?.messages])
  const compactedUpToId = activeSession?.compactedUpToMessageId ?? null

  const activePendingQuestions = useMemo(
    () => pendingQuestions.filter(q => q.status === 'pending'),
    [pendingQuestions]
  )
  const resolvedQuestions = useMemo(
    () => pendingQuestions.filter(q => q.status !== 'pending'),
    [pendingQuestions]
  )
  const activePendingApprovals = useMemo(
    () => pendingApprovals.filter(ap => ap.status === 'pending'),
    [pendingApprovals]
  )
  const resolvedApprovals = useMemo(
    () => pendingApprovals.filter(ap => ap.status !== 'pending'),
    [pendingApprovals]
  )
  const activePendingDockKey = useMemo(
    () =>
      [
        ...activePendingQuestions.map(q => q.questionId),
        ...activePendingApprovals.map(a => a.approvalId)
      ].join('|'),
    [activePendingQuestions, activePendingApprovals]
  )

  useEffect(() => {
    if (activePendingDockKey) {
      setPendingDockCollapsed(false)
    }
  }, [activePendingDockKey])

  // 估算当前活动上下文占用（系统指令与工具 + 对话内容 vs 128k 上下文窗口）
  const contextMetrics = useMemo(() => {
    const CONTEXT_WINDOW_BUDGET = AI_CONTEXT_DEFAULTS.contextWindowTokens
    const SYSTEM_TOOLS_BASE = 1_100
    let conversationTokens = activeSession?.activeContextTokens ?? 0
    if (conversationTokens === 0 && messages.length > 0) {
      const anchorIdx = compactedUpToId ? messages.findIndex(m => m.id === compactedUpToId) : -1
      const activeSlice = anchorIdx >= 0 ? messages.slice(anchorIdx + 1) : messages
      const chars =
        activeSlice.reduce((sum, m) => sum + m.content.length, 0) +
        (activeSession?.compactedSummary?.length || 0)
      conversationTokens = Math.ceil(chars / 2)
    }
    const systemTokens = messages.length > 0 ? SYSTEM_TOOLS_BASE : 0
    const usedTokens = systemTokens + conversationTokens
    const freeTokens = Math.max(0, CONTEXT_WINDOW_BUDGET - usedTokens)
    const pct = Math.min(100, Math.round((usedTokens / CONTEXT_WINDOW_BUDGET) * 100))
    const systemPct = Math.min(100, (systemTokens / CONTEXT_WINDOW_BUDGET) * 100)
    const convPct = Math.min(100 - systemPct, (conversationTokens / CONTEXT_WINDOW_BUDGET) * 100)
    const anchorIdx = compactedUpToId ? messages.findIndex(m => m.id === compactedUpToId) : -1
    const activeCount = anchorIdx >= 0 ? messages.length - anchorIdx - 1 : messages.length
    return {
      usedTokens,
      systemTokens,
      conversationTokens,
      freeTokens,
      budget: CONTEXT_WINDOW_BUDGET,
      pct,
      systemPct,
      convPct,
      activeCount,
      compactedCount: activeSession?.compactedCount || 0,
      cachedTokens: activeSession?.cachedTokens || 0,
      totalTokens: activeSession?.totalTokens || 0
    }
  }, [activeSession, compactedUpToId, messages])

  // 收起态：在页面右下角保留个性化「灵动伴侣徽章」悬浮入口
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label="打开 AI 助手"
        title="AI 助手"
        className="group fixed bottom-6 right-6 z-[45] flex h-12 w-12 items-center justify-center rounded-full border border-bd-strong bg-surface-1 text-accent shadow-lg transition-all duration-200 hover:scale-105 hover:border-accent hover:bg-accent hover:text-white active:scale-95 cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-1 rounded-full bg-accent/10 transition-colors group-hover:bg-white/15"
        />
        <svg className="relative h-6 w-6 transition-transform duration-200 group-hover:-translate-y-0.5" viewBox="0 0 28 28" fill="none" aria-hidden="true">
          {/* 顶部信号微光小天线 */}
          <path d="M14 3.5V6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="14" cy="2.8" r="1.4" fill="currentColor" />
          {/* 圆润桌面伴侣轮廓 */}
          <rect
            x="4.5"
            y="6.5"
            width="19"
            height="15.5"
            rx="7"
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
          />
          {/* 灵动微笑双眼与腮红点 */}
          <path d="M9.8 14C9.8 12.9 10.6 12.2 11.4 12.2C12.2 12.2 12.6 12.9 12.6 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M15.4 14C15.4 12.9 16.2 12.2 17 12.2C17.8 12.2 18.2 12.9 18.2 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          {/* 微笑小嘴与小星耀点缀 */}
          <path d="M12.2 17.3C13.2 18.1 14.8 18.1 15.8 17.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="23.2" cy="7.2" r="1.3" fill="currentColor" className="opacity-80" />
        </svg>
      </button>
    )
  }

  const panelBody = (
    <aside
      aria-label="AI 助手侧边栏"
      style={narrowViewport ? undefined : { width: panelWidth }}
      className={`relative flex h-full flex-col border-l border-bd bg-surface-1 select-none ${
        narrowViewport ? 'fixed inset-y-0 right-0 z-[55] w-[min(92vw,420px)] shadow-2xl' : 'shrink-0'
      }`}
    >
      {/* 左侧拖拽调宽手柄（仅桌面停靠分栏模式显示） */}
      {!narrowViewport && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整 AI 助手侧边栏宽度"
          onMouseDown={handleStartResize}
          className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/20 transition-colors"
        />
      )}

      {/* 顶栏：标题 + 对话/历史切换 + 新对话 + 收起 */}
      <div className="flex items-center justify-between gap-2 border-b border-bd px-3.5 py-2.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-text-1 whitespace-nowrap">AI 助手</span>
          <div className="inline-flex items-center rounded-lg bg-surface-2 p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setViewMode('chat')}
              className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                viewMode === 'chat' ? 'bg-surface-1 font-medium text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-1'
              }`}
            >
              对话
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('history')
                void refreshSessions()
              }}
              className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                viewMode === 'history' ? 'bg-surface-1 font-medium text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-1'
              }`}
            >
              历史
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleStartNewSession()}
            title="新对话"
            aria-label="新对话"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M8 3v10M3 8h10" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            title="收起到右下角"
            aria-label="收起 AI 助手"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* 主体：历史会话列表 或 多轮对话流 */}
      {viewMode === 'history' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
          {sessions.length === 0 ? (
            <div className="py-16 text-center text-xs text-text-3">暂无历史会话</div>
          ) : (
            sessions.map(item => {
              const isActive = activeSession?.id === item.id
              return (
                <div
                  key={item.id}
                  className={`group flex items-start justify-between gap-2 rounded-xl border p-2.5 transition-colors cursor-pointer ${
                    isActive
                      ? 'border-accent/40 bg-accent/5'
                      : 'border-bd bg-surface-1 hover:border-bd-strong hover:bg-surface-2/60'
                  }`}
                  onClick={() => void handleSelectSession(item.id)}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="truncate text-xs font-medium text-text-1">{item.title}</div>
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-text-3">
                      <span>{formatDate(item.updatedAt)}</span>
                      <span>· {item.messageCount} 条消息</span>
                      {item.totalTokens > 0 && (
                        <span className="font-mono">· {formatTokenCount(item.totalTokens)} tokens</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="删除会话"
                    title="删除会话"
                    onClick={e => {
                      e.stopPropagation()
                      void handleDeleteSession(item.id)
                    }}
                    className="rounded-md p-1 text-text-4 opacity-0 group-hover:opacity-100 hover:bg-rose-500/10 hover:text-rose-500 transition-all cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              )
            })
          )}
        </div>
      ) : (
        <>
          <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4 select-text">
            {noticeMsg && (
              <div className="rounded-lg bg-accent/10 px-3 py-1.5 text-center text-2xs text-accent">
                {noticeMsg}
              </div>
            )}
            {errorMsg && (
              <div className="flex items-start justify-between gap-2 rounded-xl bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400">
                <span className="min-w-0 flex-1 whitespace-normal break-words">{errorMsg}</span>
                <button
                  type="button"
                  onClick={() =>
                    useAppStore.getState().openFeedbackModal({
                      type: 'ai',
                      description: `AI 助手调用报错：${errorMsg}`
                    })
                  }
                  className="shrink-0 underline hover:opacity-80 cursor-pointer"
                >
                  反馈此问题
                </button>
              </div>
            )}

            {messages.length === 0 && !pendingUserMsg && !generating && (
              <div className="flex min-h-[240px] flex-col items-center justify-center gap-4 text-center px-2">
                <div className="space-y-1">
                  <div className="text-sm font-medium text-text-1">有什么可以帮你？</div>
                  <div className="text-2xs text-text-3">支持查询课程、日程与云盘，写操作均需你确认后执行</div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {[
                    '查一下我最近有哪些作业 DDL 和考试',
                    '列出我当前的课程列表',
                    '看看云盘空间和最近的下载记录'
                  ].map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void handleSend(prompt)}
                      className="rounded-full border border-bd bg-surface-1 px-3 py-1.5 text-2xs text-text-2 hover:border-bd-strong hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg, idx) => {
              const isLastAssistant = msg.role === 'assistant' && idx === messages.length - 1
              const prevUser =
                msg.role === 'assistant' && idx > 0 && messages[idx - 1]?.role === 'user'
                  ? messages[idx - 1]
                  : null
              const timeLabel = formatRelativeTime(msg.createdAt)
              return (
                <div key={msg.id} className="space-y-3">
                  {msg.role === 'user' ? (
                    <div className="group flex flex-col items-end gap-1">
                      <div className="max-w-[85%] rounded-2xl bg-surface-2 px-3.5 py-2 text-xs leading-relaxed text-text-1 whitespace-pre-wrap break-words">
                        {msg.content}
                      </div>
                      <div className="flex items-center gap-1.5 pr-1 text-3xs text-text-4 select-none">
                        {timeLabel && <span>{timeLabel}</span>}
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg.id, msg.content)}
                          aria-label="复制"
                          title="复制"
                          className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                        >
                          <CopyMdIcon copied={copiedKey === msg.id} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRollbackToMessage(msg.id)}
                          aria-label="回滚重发"
                          title="回滚到此轮并修改重发"
                          className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                        >
                          <RollbackIcon />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <CopilotProcessTree
                        traces={msg.toolTraces ?? []}
                        elapsedSec={msg.elapsedSec}
                        thinkingSec={msg.thinkingSec}
                        thinking={msg.thinking}
                      />

                      {msg.questions && msg.questions.length > 0 && (
                        <div className="space-y-1.5">
                          {msg.questions.map(q => (
                            <div
                              key={q.questionId}
                              className="rounded-xl border border-bd bg-surface-2 px-3 py-2 text-2xs space-y-1"
                            >
                              <div className="font-medium text-text-2 whitespace-normal break-words leading-relaxed">
                                {q.question}
                              </div>
                              <div className="text-text-3 whitespace-normal break-words leading-relaxed">
                                {q.status === 'answered' && q.answer ? `已选择：${q.answer}` : '已跳过'}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {msg.approvals && msg.approvals.length > 0 && (
                        <div className="space-y-1.5">
                          {msg.approvals.map(ap => (
                            <div
                              key={ap.approvalId}
                              className={`rounded-xl border px-3 py-2 text-2xs text-text-2 ${
                                ap.danger
                                  ? 'border-rose-500/35 bg-rose-500/5'
                                  : 'border-bd bg-surface-2/70'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`font-medium whitespace-normal break-words ${
                                    ap.danger ? 'text-rose-500' : 'text-text-1'
                                  }`}
                                >
                                  {ap.title}
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  {ap.status === 'approved' &&
                                    ap.queuedTaskIds &&
                                    ap.queuedTaskIds.length > 0 &&
                                    !ap.rolledBack && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleRollbackQueuedTasks(ap.approvalId, ap.queuedTaskIds!)
                                        }
                                        title="仅撤回本次仍在排队或下载中的任务，不删除已落盘文件"
                                        className="rounded-md border border-bd bg-surface-1 px-2 py-0.5 text-3xs text-text-2 hover:border-rose-500/40 hover:text-rose-500 transition-colors cursor-pointer"
                                      >
                                        撤回任务
                                      </button>
                                    )}
                                  <span
                                    className={
                                      ap.rolledBack
                                        ? 'text-text-3'
                                        : ap.status === 'approved'
                                          ? 'text-success'
                                          : 'text-text-3'
                                    }
                                  >
                                    {ap.rolledBack
                                      ? '已撤回任务'
                                      : ap.status === 'approved'
                                        ? '已确认执行'
                                        : '已取消'}
                                  </span>
                                </div>
                              </div>
                              {ap.summary && (
                                <div className="mt-0.5 text-text-3 whitespace-normal break-words leading-relaxed">
                                  {ap.summary}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <MarkdownRenderer content={msg.content} />

                      {/* 参考图极简纯图标底栏：复制 MD / 导出 .md / 重新生成 + 相对时间 */}
                      <div className="flex items-center gap-1.5 pt-0.5 text-3xs text-text-4 select-none">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg.id, msg.content)}
                          aria-label="复制 Markdown"
                          title="复制 Markdown"
                          className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                        >
                          <CopyMdIcon copied={copiedKey === msg.id} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportMessage(msg.content)}
                          aria-label="导出 Markdown"
                          title="导出 .md"
                          className="rounded p-1 text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                        >
                          <ExportMdIcon />
                        </button>
                        {isLastAssistant && !generating && prevUser && (
                          <button
                            type="button"
                            onClick={() => void handleRegenerateFromUser(prevUser.id, prevUser.content)}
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

                  {compactedUpToId && msg.id === compactedUpToId && (
                    <div
                      role="separator"
                      className="flex items-center gap-2 py-0.5 text-2xs text-text-4 select-none"
                    >
                      <div className="h-px flex-1 bg-bd" />
                      <span>已整理较早对话记忆</span>
                      <div className="h-px flex-1 bg-bd" />
                    </div>
                  )}
                </div>
              )
            })}

            {/* 当前进行中的提问与响应 */}
            {pendingUserMsg && (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-surface-2 px-3.5 py-2 text-xs leading-relaxed text-text-1 whitespace-pre-wrap">
                    {pendingUserMsg.content}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {/* 执行中单行动态状态（方案 2），可按需点开查看已完成步骤 */}
                  {generating &&
                    pendingApprovals.every(a => a.status !== 'pending') &&
                    pendingQuestions.every(q => q.status !== 'pending') && (
                      <CopilotProcessTree
                        traces={streamingTools}
                        isLive
                        elapsedSec={aiElapsedSec}
                        liveStatus={streamingStatus}
                      />
                    )}

                  {/* 已作答的追问与已处理的审批：仅在对话流中保留一行极简状态记录 */}
                  {resolvedQuestions.map(q => (
                    <div
                      key={q.questionId}
                      className="flex items-center gap-1.5 text-2xs text-text-3 leading-relaxed"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                      <span className="min-w-0 whitespace-normal break-words">
                        {q.answer ? `已选择：${q.answer}` : `已跳过追问：${q.question}`}
                      </span>
                    </div>
                  ))}
                  {resolvedApprovals.map(ap => (
                    <div
                      key={ap.approvalId}
                      className="flex items-center gap-1.5 text-2xs text-text-3 leading-relaxed"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          ap.status === 'approved' ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'
                        }`}
                      />
                      <span className="min-w-0 whitespace-normal break-words">
                        {ap.status === 'approved' ? `已确认执行 · ${ap.title}` : `已取消操作 · ${ap.title}`}
                      </span>
                    </div>
                  ))}

                  {streamingContent && <MarkdownRenderer content={streamingContent} streaming={generating} />}
                </div>
              </div>
            )}
          </div>

          {/* 底部输入区 + 独立悬浮确认浮层（z-20，脱离对话滚动层紧贴输入框正上方） */}
          <div className="relative border-t border-bd px-3.5 py-3 shrink-0 space-y-2">
            {(activePendingQuestions.length > 0 || activePendingApprovals.length > 0) && (
              <div
                role="region"
                aria-label="待处理确认浮层"
                className="absolute bottom-full left-3 right-3 z-20 mb-2"
              >
                {pendingDockCollapsed ? (
                  <button
                    type="button"
                    onClick={() => setPendingDockCollapsed(false)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-bd-strong bg-surface-1 px-3.5 py-2 text-xs shadow-lg hover:bg-surface-2 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 font-medium text-text-1">
                      <span className="h-2 w-2 rounded-full bg-accent animate-pulse" />
                      <span>
                        待你确认（{activePendingQuestions.length + activePendingApprovals.length} 项）
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-2xs text-text-3 leading-none">
                      <span>展开</span>
                      <CenteredChevron expanded={true} />
                    </span>
                  </button>
                ) : (
                  <div className="flex max-h-[52vh] flex-col overflow-hidden rounded-2xl border border-bd-strong bg-surface-1 shadow-xl animate-fadeIn">
                    <div className="flex items-center justify-between gap-2 border-b border-bd bg-surface-2 px-3.5 py-2 shrink-0">
                      <span className="inline-flex items-center gap-1.5 text-2xs font-semibold text-text-1">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            activePendingApprovals.some(a => a.danger) ? 'bg-rose-500 animate-pulse' : 'bg-accent'
                          }`}
                        />
                        <span>
                          {activePendingQuestions.length > 0 && activePendingApprovals.length > 0
                            ? `待你确认（${activePendingQuestions.length + activePendingApprovals.length} 项）`
                            : activePendingQuestions.length > 0
                              ? '需要你确认选择'
                              : activePendingApprovals.some(a => a.danger)
                                ? '高危操作待确认'
                                : '待你确认（常规操作）'}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingDockCollapsed(true)}
                        aria-label="收起待确认卡片"
                        title="暂时收起查看对话"
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-text-3 hover:bg-surface-3 hover:text-text-1 cursor-pointer"
                      >
                        <span>收起</span>
                        <CenteredChevron expanded={false} />
                      </button>
                    </div>

                    <div className="overflow-y-auto p-3.5 space-y-3 text-xs">
                      {activePendingQuestions.map(q => {
                        const customVal = customQuestionInputs[q.questionId] || ''
                        return (
                          <div
                            key={q.questionId}
                            role="group"
                            aria-label="需要你确认选择"
                            className="space-y-2.5"
                          >
                            <div className="font-semibold text-text-1 whitespace-normal break-words leading-relaxed">
                              {q.question}
                            </div>
                            <div className="space-y-1.5">
                              {q.options.map((opt, i) => (
                                <button
                                  key={`${q.questionId}_${i}`}
                                  type="button"
                                  onClick={() => void handleResolveQuestion(q.questionId, opt)}
                                  className="flex w-full items-start gap-2.5 rounded-xl border border-bd bg-surface-2 px-3 py-2 text-left transition-colors hover:border-accent/50 hover:bg-accent/5 cursor-pointer"
                                >
                                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-surface-1 text-3xs font-medium text-text-2">
                                    {i + 1}
                                  </span>
                                  <span className="flex-1 min-w-0 text-xs text-text-1 whitespace-normal break-words leading-relaxed">
                                    {opt}
                                  </span>
                                </button>
                              ))}

                              {q.allowCustom !== false && (
                                <div className="flex items-center gap-1.5 rounded-xl border border-bd bg-surface-2 px-2.5 py-1.5">
                                  <input
                                    type="text"
                                    value={customVal}
                                    onChange={e =>
                                      setCustomQuestionInputs(prev => ({
                                        ...prev,
                                        [q.questionId]: e.target.value
                                      }))
                                    }
                                    onKeyDown={e => {
                                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && customVal.trim()) {
                                        e.preventDefault()
                                        void handleResolveQuestion(q.questionId, customVal.trim())
                                      }
                                    }}
                                    placeholder="其他补充说明…"
                                    className="input-plain flex-1 min-w-0 text-xs text-text-1 placeholder:text-text-4"
                                  />
                                  <button
                                    type="button"
                                    disabled={!customVal.trim()}
                                    onClick={() => void handleResolveQuestion(q.questionId, customVal.trim())}
                                    className="shrink-0 rounded-lg bg-accent px-2.5 py-1 text-2xs font-medium text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                                  >
                                    提交
                                  </button>
                                </div>
                              )}

                              <div className="flex justify-end pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => void handleResolveQuestion(q.questionId, null)}
                                  className="text-2xs text-text-3 hover:text-text-1 cursor-pointer"
                                >
                                  跳过
                                </button>
                              </div>
                            </div>
                          </div>
                        )
                      })}

                      {activePendingApprovals.map(ap => (
                        <div
                          key={ap.approvalId}
                          role="group"
                          aria-label={ap.danger ? '高危操作待确认' : '待确认操作'}
                          className={`space-y-2 pt-2.5 first:pt-0 ${
                            ap.danger
                              ? 'rounded-xl border border-rose-500/40 bg-rose-500/5 p-3'
                              : 'border-t border-bd first:border-t-0'
                          }`}
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            {ap.danger && (
                              <span className="inline-flex items-center rounded-md border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-500">
                                高危风险
                              </span>
                            )}
                            <span
                              className={`font-semibold whitespace-normal break-words leading-relaxed ${
                                ap.danger ? 'text-rose-500' : 'text-text-1'
                              }`}
                            >
                              {ap.title}
                            </span>
                          </div>
                          {ap.summary && (
                            <div className="text-2xs text-text-2 whitespace-normal break-words leading-relaxed">
                              {ap.summary}
                            </div>
                          )}
                          {ap.editableDir && (
                            <div className="flex items-start justify-between gap-2 rounded-xl border border-bd bg-surface-2 px-2.5 py-1.5 text-2xs">
                              <span
                                className="min-w-0 flex-1 font-mono text-text-1 whitespace-normal break-all leading-relaxed"
                                title={approvalDirOverrides[ap.approvalId] || ap.editableDir}
                              >
                                {approvalDirOverrides[ap.approvalId] || ap.editableDir}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handlePickApprovalDir(ap.approvalId)}
                                className="shrink-0 text-accent hover:underline cursor-pointer"
                              >
                                改选目录
                              </button>
                            </div>
                          )}
                          {ap.details.length > 0 && (
                            <ul className="space-y-1 text-2xs text-text-3 pl-3.5 list-disc">
                              {ap.details.map((line, i) => (
                                <li key={i} className="whitespace-normal break-words leading-relaxed">
                                  {line}
                                </li>
                              ))}
                            </ul>
                          )}
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleResolveApproval(ap.approvalId, false)}
                              className="rounded-lg border border-bd bg-surface-2 px-3 py-1 text-2xs font-medium text-text-2 hover:bg-surface-3 cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleResolveApproval(ap.approvalId, true)}
                              className={`rounded-lg px-3 py-1 text-2xs font-semibold text-white cursor-pointer ${
                                ap.danger
                                  ? 'bg-rose-600 hover:bg-rose-500'
                                  : 'bg-accent hover:bg-accent-light'
                              }`}
                            >
                              确认执行
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="flex items-center gap-2 rounded-2xl border border-bd bg-surface-1 px-3 py-1.5 shadow-2xs transition-all hover:border-bd-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
              <input
                ref={chatInputRef}
                type="text"
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (!generating) void handleSend()
                  }
                }}
                placeholder="问课程、查日程，或让我帮你整理笔记…"
                className="input-plain flex-1 min-w-0 text-xs text-text-1 placeholder:text-text-4"
              />
              {generating ? (
                <button
                  type="button"
                  onClick={cancelActive}
                  aria-label="停止生成"
                  title="停止生成"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-text-1 text-surface-1 hover:opacity-85 cursor-pointer"
                >
                  <span className="h-2.5 w-2.5 rounded-[2px] bg-current" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!chatInput.trim()}
                  onClick={() => void handleSend()}
                  aria-label="发送消息"
                  title="发送 (Enter)"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M10 15V5M10 5l-4.5 4.5M10 5l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 px-0.5 text-2xs text-text-3">
              <div ref={modelPickerRef} className="relative min-w-0">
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
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
                >
                  <span className="max-w-[160px] truncate">{modelDisplayLabel}</span>
                  {aiProviderPreset === 'qoder' && (
                    <CenteredChevron expanded={modelPickerOpen} className="text-text-4" />
                  )}
                </button>

                {modelPickerOpen && aiProviderPreset === 'qoder' && (
                  <div
                    role="listbox"
                    aria-label="选择 AI 助手模型"
                    className="absolute bottom-full left-0 z-30 mb-1.5 w-52 overflow-hidden rounded-xl border border-bd-strong bg-surface-1 p-1 shadow-xl"
                  >
                    <div className="max-h-52 overflow-y-auto space-y-0.5">
                      {loadingModels && liveModels.length === 0 ? (
                        <div className="px-2.5 py-2 text-2xs text-text-3">正在获取可用模型…</div>
                      ) : liveModels.length === 0 ? (
                        <div className="px-2.5 py-2 text-2xs text-text-3">暂无可用模型</div>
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
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                                active ? 'bg-accent/10 font-medium text-accent' : 'text-text-1 hover:bg-surface-2'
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

              {/* 右下角：纯圆形进度环图标 + 上下文窗口与额度双区浮层 */}
              <div ref={contextPopoverRef} className="relative shrink-0">
                <button
                  type="button"
                  aria-label={`上下文窗口已用 ${contextMetrics.pct}%`}
                  aria-haspopup="dialog"
                  aria-expanded={contextPopoverOpen}
                  onClick={() => setContextPopoverOpen(v => !v)}
                  title={`上下文 ${contextMetrics.pct}% · 点击查看详情与额度`}
                  className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-surface-2 transition-colors cursor-pointer"
                >
                  <MiniProgressRing
                    percent={contextMetrics.pct}
                    size={18}
                    tone={contextMetrics.pct >= 80 ? 'warn' : 'default'}
                  />
                </button>

                {contextPopoverOpen && (
                  <div
                    role="dialog"
                    aria-label="上下文与额度详情"
                    className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-2xl border border-bd-strong bg-surface-1 p-3.5 shadow-xl space-y-3 text-2xs"
                  >
                    {/* 上半区：上下文窗口 */}
                    <div className="space-y-2">
                      <div className="text-3xs font-medium text-text-3">上下文窗口</div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold text-text-1 tabular-nums">
                          {contextMetrics.pct}% 已用
                        </span>
                        <span className="font-mono text-2xs text-text-3 tabular-nums">
                          {formatTokenCount(contextMetrics.usedTokens)} / {formatTokenCount(contextMetrics.budget)} tokens
                        </span>
                      </div>

                      {/* 分段进度条：深灰(指令与工具) + 中灰(对话内容) + 浅底(剩余空间) */}
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                        {contextMetrics.systemPct > 0 && (
                          <div
                            className="h-full shrink-0 bg-zinc-700 dark:bg-zinc-200 transition-all"
                            style={{ width: `${Math.min(100, Math.max(2, contextMetrics.systemPct))}%` }}
                          />
                        )}
                        {contextMetrics.convPct > 0 && (
                          <div
                            className="h-full shrink-0 bg-zinc-400 dark:bg-zinc-500 transition-all"
                            style={{
                              width: `${Math.min(
                                Math.max(0, 100 - (contextMetrics.systemPct > 0 ? Math.min(100, Math.max(2, contextMetrics.systemPct)) : 0)),
                                Math.max(2, contextMetrics.convPct)
                              )}%`
                            }}
                          />
                        )}
                      </div>

                      <div className="space-y-1 pt-0.5 text-text-2">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-zinc-700 dark:bg-zinc-200" />
                            <span>指令与工具</span>
                          </span>
                          <span className="font-mono tabular-nums">{formatTokenCount(contextMetrics.systemTokens)}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                            <span>对话内容</span>
                          </span>
                          <span className="font-mono tabular-nums">{formatTokenCount(contextMetrics.conversationTokens)}</span>
                        </div>
                        <div className="flex items-center justify-between text-text-3">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full border border-bd-strong" />
                            <span>剩余空间</span>
                          </span>
                          <span className="font-mono tabular-nums">{formatTokenCount(contextMetrics.freeTokens)}</span>
                        </div>
                        {contextMetrics.cachedTokens > 0 && (
                          <div className="flex items-center justify-between text-text-3">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="h-2 w-2 rounded-full bg-emerald-500" />
                              <span>缓存命中</span>
                            </span>
                            <span className="font-mono text-success tabular-nums">
                              {formatTokenCount(contextMetrics.cachedTokens)}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span className="text-3xs text-text-4">
                          已整理记忆 {contextMetrics.compactedCount} 次
                        </span>
                        <button
                          type="button"
                          disabled={compactingNow || generating || contextMetrics.activeCount <= 2 || !activeSession?.id}
                          onClick={() => void handleManualCompact()}
                          className="rounded-lg border border-bd bg-surface-2 px-2 py-0.5 text-3xs font-medium text-text-1 hover:bg-surface-3 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                        >
                          {compactingNow ? '整理中…' : '整理记忆'}
                        </button>
                      </div>
                    </div>

                    {/* 下半区：额度用量（使用交大 Qoder 时展示实时额度池与迷你圆环） */}
                    <div className="border-t border-bd pt-2.5 space-y-2">
                      <div className="text-3xs font-medium text-text-3">额度用量</div>
                      {aiProviderPreset === 'qoder' && qoderQuota?.pools && qoderQuota.pools.length > 0 ? (
                        <div className="space-y-2">
                          {qoderQuota.pools.map(pool => {
                            const leftPct =
                              pool.total > 0 ? Math.min(100, Math.max(0, Math.round((pool.remaining / pool.total) * 100))) : 100
                            return (
                              <div key={pool.id} className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-medium text-text-1">{pool.label}</div>
                                  {qoderQuota.nextResetLabel && (
                                    <div className="text-3xs text-text-4">
                                      {qoderQuota.nextResetLabel}重置
                                      {typeof qoderQuota.nextResetDays === 'number'
                                        ? ` · 还剩 ${qoderQuota.nextResetDays} 天`
                                        : ''}
                                    </div>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span
                                    className={`font-mono text-2xs tabular-nums ${
                                      leftPct <= 15 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-text-2'
                                    }`}
                                  >
                                    剩余 {leftPct}%
                                  </span>
                                  <MiniProgressRing
                                    percent={leftPct}
                                    size={16}
                                    tone={leftPct <= 15 ? 'warn' : 'success'}
                                  />
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between text-3xs text-text-3">
                        <span>本会话累计消耗</span>
                        <span className="font-mono text-text-2 tabular-nums">
                          {formatTokenCount(contextMetrics.totalTokens)} tokens
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </aside>
  )

  return narrowViewport ? (
    <>
      <div
        className="fixed inset-0 z-[54] bg-black/25 backdrop-blur-[1px]"
        onClick={() => onOpenChange(false)}
      />
      {panelBody}
    </>
  ) : (
    panelBody
  )
}
