import { useEffect, useRef, useState } from 'react'
import type { FeedbackModalPrefill, FeedbackSubmitPayload, FeedbackType } from '@shared/types'
import { useAppStore } from '../store/app'

const FEEDBACK_TYPE_OPTIONS: Array<{ key: FeedbackType; label: string }> = [
  { key: 'bug', label: '问题反馈' },
  { key: 'feature', label: '功能建议' },
  { key: 'auth', label: '登录与账号异常' },
  { key: 'ai', label: 'AI 助手与模型问题' },
  { key: 'other', label: '其他意见' }
]

const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024

export interface FeedbackModalDialogProps {
  open: boolean
  prefill: FeedbackModalPrefill | null
  onClose: () => void
}

export function FeedbackModal() {
  const open = useAppStore(s => s.feedbackModalOpen)
  const prefill = useAppStore(s => s.feedbackModalPrefill)
  const closeFeedbackModal = useAppStore(s => s.closeFeedbackModal)
  return <FeedbackModalDialog open={open} prefill={prefill} onClose={closeFeedbackModal} />
}

export function FeedbackModalDialog({ open, prefill, onClose: closeFeedbackModal }: FeedbackModalDialogProps) {
  const [feedbackType, setFeedbackType] = useState<FeedbackType>(prefill?.type ?? 'bug')
  const [description, setDescription] = useState(prefill?.description ?? '')
  const [steps, setSteps] = useState(prefill?.steps ?? '')
  const [contact, setContact] = useState(prefill?.contact ?? '')
  const [attachLogs, setAttachLogs] = useState(true)
  const [screenshotName, setScreenshotName] = useState<string | null>(null)
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null)

  const [logsPreviewOpen, setLogsPreviewOpen] = useState(false)
  const [logsText, setLogsText] = useState('')
  const [hasDirectEndpoint, setHasDirectEndpoint] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'success' | 'error' | 'info'
    text: string
    showFallback?: boolean
  } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<FileReader | null>(null)

  const abortActiveReader = (): void => {
    if (readerRef.current) {
      try {
        readerRef.current.abort()
      } catch {
        /* ignore */
      }
      readerRef.current = null
    }
  }

  useEffect(() => {
    if (!open) return
    setFeedbackType(prefill?.type ?? 'bug')
    setDescription(prefill?.description ?? '')
    setSteps(prefill?.steps ?? '')
    setContact(prefill?.contact ?? '')
    setAttachLogs(true)
    setScreenshotName(null)
    setScreenshotDataUrl(null)
    setLogsPreviewOpen(false)
    setStatusBanner(null)

    let cancelled = false
    window.api?.feedback
      ?.getSanitizedLogs?.(200)
      .then(res => {
        if (cancelled || !res?.ok) return
        setLogsText(res.logsText || '')
        setHasDirectEndpoint(Boolean(res.hasDirectEndpoint))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      abortActiveReader()
    }
  }, [open, prefill])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialogRef.current) return
      closeFeedbackModal()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, closeFeedbackModal])

  if (!open) return null

  const buildPayload = (): FeedbackSubmitPayload => ({
    type: feedbackType,
    description: description.trim(),
    steps: steps.trim() || undefined,
    contact: contact.trim() || undefined,
    attachLogs,
    ...(screenshotDataUrl
      ? { screenshotName: screenshotName || 'screenshot.png', screenshotDataUrl }
      : {})
  })

  const handlePickScreenshot = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      setStatusBanner({ kind: 'error', text: '仅支持 PNG、JPG 或 WebP 格式的截图。' })
      return
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      setStatusBanner({ kind: 'error', text: '截图不能超过 3MB，请裁剪或压缩后重试。' })
      return
    }
    abortActiveReader()
    const reader = new FileReader()
    readerRef.current = reader
    reader.onload = () => {
      if (readerRef.current !== reader) return
      readerRef.current = null
      if (typeof reader.result === 'string') {
        setScreenshotName(file.name)
        setScreenshotDataUrl(reader.result)
        setStatusBanner(null)
      }
    }
    reader.onerror = () => {
      if (readerRef.current === reader) readerRef.current = null
    }
    reader.onabort = () => {
      if (readerRef.current === reader) readerRef.current = null
    }
    reader.readAsDataURL(file)
  }

  const handleSubmitDirect = async (): Promise<void> => {
    if (!description.trim() || submitting) return
    if (!window.api?.feedback?.submit) return
    setSubmitting(true)
    setStatusBanner(null)
    try {
      const res = await window.api.feedback.submit(buildPayload())
      if (res.ok) {
        setStatusBanner({
          kind: 'success',
          text: res.message || '反馈已提交，感谢你的协助！'
        })
      } else {
        setStatusBanner({
          kind: res.mode === 'unconfigured' ? 'info' : 'error',
          text: res.error || '直传反馈失败，可使用下方兜底方式提交。',
          showFallback: Boolean(res.fallbackAvailable)
        })
      }
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '提交异常',
        showFallback: true
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleExportReport = async (): Promise<void> => {
    if (!window.api?.feedback?.exportReport) return
    const res = await window.api.feedback.exportReport(buildPayload())
    if (res.ok) {
      setStatusBanner({
        kind: 'success',
        text: `已导出脱敏诊断报告至：${res.filePath}`
      })
    } else if (res.error && res.error !== '已取消导出') {
      setStatusBanner({ kind: 'error', text: res.error })
    }
  }

  const handleOpenGithubIssue = async (): Promise<void> => {
    if (!window.api?.feedback?.openGithubIssue) return
    const res = await window.api.feedback.openGithubIssue(buildPayload())
    if (res.ok) {
      if (res.reportMarkdown) {
        void navigator.clipboard?.writeText(res.reportMarkdown).catch(() => undefined)
      }
      setStatusBanner({
        kind: 'success',
        text: '已打开 GitHub 反馈页面，完整脱敏报告已复制到剪贴板（需要时直接 Ctrl+V 粘贴）。'
      })
    } else if (res.error) {
      setStatusBanner({ kind: 'error', text: res.error })
    }
  }

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
      onClick={closeFeedbackModal}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="提交反馈与建议"
        onClick={e => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-bd-strong bg-surface-1 shadow-2xl"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-bd px-5 py-3.5 shrink-0">
          <h2 className="text-sm font-semibold text-text-1">提交反馈与建议</h2>
          <button
            type="button"
            onClick={closeFeedbackModal}
            aria-label="关闭反馈窗口"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-sm text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* 表单内容 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {/* 1. 反馈类型 */}
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-text-1">反馈类型</legend>
            <div className="space-y-1.5">
              {FEEDBACK_TYPE_OPTIONS.map(opt => (
                <label
                  key={opt.key}
                  className="flex items-center gap-2.5 cursor-pointer text-text-1 select-none"
                >
                  <input
                    type="radio"
                    name="feedback-type"
                    checked={feedbackType === opt.key}
                    onChange={() => setFeedbackType(opt.key)}
                    className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* 2. 问题描述 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="feedback-description" className="block text-xs font-semibold text-text-1">
                问题描述
              </label>
              <button
                type="button"
                onClick={() => {
                  const seed = description.trim()
                  closeFeedbackModal()
                  window.dispatchEvent(
                    new CustomEvent('app:open-copilot', {
                      detail: {
                        draft: seed
                          ? `请帮我排查并整理预填反馈表单：${seed}`
                          : '我想提交问题反馈或功能建议，请结合运行日志帮我整理并预填反馈表单：'
                      }
                    })
                  )
                }}
                className="text-2xs font-medium text-accent hover:underline cursor-pointer"
              >
                向 AI 助手描述，自动整理填写 ›
              </button>
            </div>
            <p className="text-2xs text-text-3 leading-relaxed">
              请尽量说明预期表现、实际表现及报错信息，便于更快定位并修复。
            </p>
            <textarea
              id="feedback-description"
              rows={4}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="请描述遇到的问题或希望新增的功能…"
              className="w-full rounded-xl border border-bd bg-surface-2/50 px-3 py-2.5 text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:bg-surface-1 resize-y"
            />
          </div>

          {/* 3. 复现步骤 */}
          <div className="space-y-1.5">
            <label htmlFor="feedback-steps" className="block text-xs font-semibold text-text-1">
              复现步骤（可选）
            </label>
            <textarea
              id="feedback-steps"
              rows={3}
              value={steps}
              onChange={e => setSteps(e.target.value)}
              placeholder="例如：1. 打开某门课程 → 2. 点击 AI 总结 → 3. 出现…"
              className="w-full rounded-xl border border-bd bg-surface-2/50 px-3 py-2.5 text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:bg-surface-1 resize-y"
            />
          </div>

          {/* 4. 添加截图 */}
          <div className="space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handlePickScreenshot}
              className="hidden"
            />
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-text-2 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path
                    d="M11.5 5.25l-4.95 4.95a1.75 1.75 0 01-2.48-2.48l5.3-5.3a3 3 0 014.24 4.24l-5.65 5.66a4.25 4.25 0 01-6.01-6.01l4.95-4.95"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>添加截图（可选）</span>
              </button>
              {screenshotName && (
                <div className="flex items-center gap-2 min-w-0 text-2xs text-text-3">
                  <span className="truncate max-w-[220px]">{screenshotName}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setScreenshotName(null)
                      setScreenshotDataUrl(null)
                    }}
                    className="text-text-4 hover:text-danger cursor-pointer"
                  >
                    移除
                  </button>
                </div>
              )}
            </div>
            {screenshotDataUrl && (
              <img
                src={screenshotDataUrl}
                alt="已选截图预览"
                className="max-h-36 rounded-xl border border-bd object-contain bg-surface-2/40"
              />
            )}
          </div>

          {/* 5. 附带脱敏运行日志 + 预览 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-text-1 select-none">
                <input
                  type="checkbox"
                  checked={attachLogs}
                  onChange={e => setAttachLogs(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--accent)] cursor-pointer"
                />
                <span>附带脱敏运行日志（自动隐藏密码、令牌与本机用户名）</span>
              </label>
              <button
                type="button"
                onClick={() => setLogsPreviewOpen(v => !v)}
                className="shrink-0 text-2xs text-accent hover:underline cursor-pointer"
              >
                {logsPreviewOpen ? '收起预览' : '预览日志'}
              </button>
            </div>
            {logsPreviewOpen && (
              <pre className="max-h-40 overflow-auto rounded-xl border border-bd bg-surface-2/70 p-2.5 font-mono text-3xs leading-relaxed text-text-2 whitespace-pre-wrap break-all select-text">
                {logsText || '（当前会话暂无日志）'}
              </pre>
            )}
          </div>

          {/* 6. 联系方式（可选） */}
          <div className="space-y-1.5">
            <label htmlFor="feedback-contact" className="block text-xs font-semibold text-text-1">
              联系方式（可选）
            </label>
            <input
              id="feedback-contact"
              type="text"
              value={contact}
              onChange={e => setContact(e.target.value)}
              placeholder="邮箱或微信号，方便开发者与你确认细节"
              className="w-full px-3 py-1.5 text-xs"
            />
          </div>

          {statusBanner && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-normal break-words ${
                statusBanner.kind === 'success'
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : statusBanner.kind === 'info'
                    ? 'bg-surface-2 text-text-2'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
              }`}
            >
              {statusBanner.text}
            </div>
          )}
        </div>

        {/* 底部操作栏：直传主按钮 + 导出/GitHub 兜底 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bd px-5 py-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!description.trim() && !attachLogs}
              onClick={() => void handleExportReport()}
              className="rounded-xl border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 disabled:opacity-40 cursor-pointer"
            >
              导出诊断报告 (.md)
            </button>
            <button
              type="button"
              disabled={!description.trim()}
              onClick={() => void handleOpenGithubIssue()}
              className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 disabled:opacity-40 cursor-pointer"
            >
              前往 GitHub 提交
            </button>
          </div>
          <button
            type="button"
            disabled={!description.trim() || submitting}
            onClick={() => void handleSubmitDirect()}
            title={hasDirectEndpoint ? '直接发送到开发者反馈接口' : '尝试直传或切换下方兜底提交'}
            className="rounded-xl bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
          >
            {submitting ? '提交中…' : '提交反馈'}
          </button>
        </div>
      </div>
    </div>
  )
}
