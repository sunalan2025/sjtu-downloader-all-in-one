import { app } from 'electron'
import type { FeedbackSubmitPayload, FeedbackSubmitResult, FeedbackType } from '../shared/types'
import { formatSanitizedLogsText, logAppOperation, redactSensitiveText } from './utils/logger'

export const GITHUB_REPO_ISSUES_NEW_URL =
  'https://github.com/sunalan2025/sjtu-downloader-all-in-one/issues/new'

export const DEFAULT_FEEDBACK_ENDPOINT = 'https://feedback.hisunalan.me/feedback'

const MAX_SCREENSHOT_DATA_URL_BYTES = 4 * 1024 * 1024 // ~3MB 原图 Base64 上限
const SUBMIT_TIMEOUT_MS = 15_000

const FEEDBACK_TYPE_LABELS: Record<FeedbackType, { zh: string; label: string }> = {
  bug: { zh: '问题反馈', label: 'bug' },
  feature: { zh: '功能建议', label: 'enhancement' },
  auth: { zh: '登录与账号异常', label: 'auth' },
  ai: { zh: 'AI 助手与模型问题', label: 'ai' },
  other: { zh: '其他意见', label: 'feedback' }
}

export function isValidFeedbackEndpointUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return false
  try {
    const u = new URL(trimmed)
    if (u.protocol === 'https:') return true
    if (u.protocol === 'http:') {
      const h = u.hostname.toLowerCase()
      return h === '127.0.0.1' || h === 'localhost' || h === '::1'
    }
    return false
  } catch {
    return false
  }
}

export function resolveFeedbackEndpoint(): string {
  const runtimeEnv = (process.env.SJTU_FEEDBACK_ENDPOINT || '').trim()
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined
  const rawBuildEnv = metaEnv?.MAIN_VITE_FEEDBACK_ENDPOINT
  const buildEnv = typeof rawBuildEnv === 'string' ? rawBuildEnv.trim() : ''
  const candidate = runtimeEnv || buildEnv || DEFAULT_FEEDBACK_ENDPOINT
  return isValidFeedbackEndpointUrl(candidate) ? candidate : ''
}

export function getAppVersionSafe(): string {
  try {
    return app.getVersion() || 'unknown'
  } catch {
    return 'unknown'
  }
}

export function validateScreenshotDataUrl(dataUrl?: string): { ok: boolean; error?: string } {
  if (!dataUrl) return { ok: true }
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(dataUrl)) {
    return { ok: false, error: '仅支持 PNG / JPG / WebP 格式的截图文件' }
  }
  if (Buffer.byteLength(dataUrl, 'utf8') > MAX_SCREENSHOT_DATA_URL_BYTES) {
    return { ok: false, error: '截图文件过大，请选择不超过 3MB 的图片' }
  }
  return { ok: true }
}

export function buildFeedbackDiagnosticMarkdown(payload: FeedbackSubmitPayload): string {
  const typeMeta = FEEDBACK_TYPE_LABELS[payload.type] || FEEDBACK_TYPE_LABELS.other
  const safeDesc = redactSensitiveText((payload.description || '').trim())
  const safeSteps = redactSensitiveText((payload.steps || '').trim())
  const safeContact = redactSensitiveText((payload.contact || '').trim())
  const logsText = payload.attachLogs ? formatSanitizedLogsText(200) : ''

  const lines: string[] = [
    `# [${typeMeta.zh}] 交大课程下载器反馈报告`,
    '',
    '## 运行环境',
    `- 应用版本：v${getAppVersionSafe()}`,
    `- 操作系统：${process.platform} (${process.arch})`,
    `- Node / Electron：Node ${process.versions.node} / Electron ${process.versions.electron || 'N/A'}`,
    `- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    ...(safeContact ? [`- 联系方式：${safeContact}`] : []),
    '',
    '## 问题描述',
    safeDesc || '（未填写）'
  ]

  if (safeSteps) {
    lines.push('', '## 复现步骤', safeSteps)
  }

  if (payload.attachLogs) {
    lines.push('', '## 脱敏运行日志（最近 200 条）', '```text', logsText, '```')
  }

  return `${lines.join('\n')}\n`
}

export function buildGithubFeedbackIssueUrl(payload: FeedbackSubmitPayload): string {
  const typeMeta = FEEDBACK_TYPE_LABELS[payload.type] || FEEDBACK_TYPE_LABELS.other
  const firstLine = (payload.description || '').trim().split(/\r?\n/)[0]?.slice(0, 48) || '用户反馈'
  const title = `[${typeMeta.zh}] ${redactSensitiveText(firstLine)}`
  const fullMd = buildFeedbackDiagnosticMarkdown(payload)
  // 浏览器 URL 长度保守控制在 3200 字符以内，超长时提示直接 Ctrl+V 粘贴剪贴板中的完整日志
  const body =
    fullMd.length <= 2800
      ? fullMd
      : `${fullMd.slice(0, 2200)}\n\n…（完整脱敏日志已自动复制到剪贴板，请直接 Ctrl+V 粘贴替换，或拖入导出的诊断报告文件与截图）`

  const params = new URLSearchParams({
    title,
    labels: typeMeta.label,
    body
  })
  return `${GITHUB_REPO_ISSUES_NEW_URL}?${params.toString()}`
}

export async function submitFeedbackReport(
  payload: FeedbackSubmitPayload,
  opts: { endpointOverride?: string } = {}
): Promise<FeedbackSubmitResult> {
  const desc = (payload.description || '').trim()
  if (!desc) {
    return { ok: false, error: '请填写问题描述或建议内容' }
  }

  const shotCheck = validateScreenshotDataUrl(payload.screenshotDataUrl)
  if (!shotCheck.ok) {
    return { ok: false, error: shotCheck.error }
  }

  const reportMarkdown = buildFeedbackDiagnosticMarkdown(payload)
  const endpoint =
    opts.endpointOverride !== undefined
      ? isValidFeedbackEndpointUrl(opts.endpointOverride)
        ? opts.endpointOverride.trim()
        : ''
      : resolveFeedbackEndpoint()

  if (!endpoint) {
    logAppOperation('feedback', '未配置直传端点，提示使用导出或 GitHub 兜底', { type: payload.type }, 'warn')
    return {
      ok: false,
      mode: 'unconfigured',
      fallbackAvailable: true,
      reportMarkdown,
      error: '当前客户端尚未配置直传接收地址，可直接点下方「导出诊断报告」或「前往 GitHub 提交」。'
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SUBMIT_TIMEOUT_MS)

  try {
    const body = {
      type: payload.type,
      typeLabel: (FEEDBACK_TYPE_LABELS[payload.type] || FEEDBACK_TYPE_LABELS.other).zh,
      description: redactSensitiveText(desc).slice(0, 8000),
      steps: redactSensitiveText((payload.steps || '').trim()).slice(0, 4000),
      contact: redactSensitiveText((payload.contact || '').trim()).slice(0, 120),
      appVersion: getAppVersionSafe(),
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron || '',
      logs: payload.attachLogs ? formatSanitizedLogsText(200) : '',
      ...(payload.screenshotDataUrl
        ? {
            screenshotName: payload.screenshotName || 'screenshot.png',
            screenshotDataUrl: payload.screenshotDataUrl
          }
        : {}),
      submittedAt: new Date().toISOString()
    }

    logAppOperation('feedback', '正在直传反馈报告', {
      type: payload.type,
      attachLogs: Boolean(payload.attachLogs),
      hasScreenshot: Boolean(payload.screenshotDataUrl)
    })

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `sjtu-course-downloader/${getAppVersionSafe()}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })

    if (!resp.ok) {
      const errSnippet = (await resp.text().catch(() => '')).slice(0, 180)
      logAppOperation('feedback', '直传反馈失败', { status: resp.status }, 'warn')
      return {
        ok: false,
        mode: 'direct',
        fallbackAvailable: true,
        reportMarkdown,
        error: `反馈服务器返回 HTTP ${resp.status}${errSnippet ? `：${errSnippet}` : ''}，可使用下方兜底导出。`
      }
    }

    let ticketId: string | undefined
    try {
      const json = (await resp.json()) as { id?: string; ticketId?: string; issueUrl?: string }
      ticketId = json.ticketId || json.id
    } catch {
      /* 非 JSON 200 响应也视作投递成功 */
    }

    logAppOperation('feedback', '反馈报告直传成功', { type: payload.type, ticketId })
    return {
      ok: true,
      mode: 'direct',
      ticketId,
      reportMarkdown,
      message: ticketId ? `反馈已提交（编号 ${ticketId}），感谢你的协助！` : '反馈已成功提交，感谢你的协助！'
    }
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? '提交超时，请检查网络或使用下方导出报告兜底'
        : err instanceof Error
          ? err.message
          : String(err)
    logAppOperation('feedback', '直传反馈异常', { error: msg }, 'error')
    return {
      ok: false,
      mode: 'direct',
      fallbackAvailable: true,
      reportMarkdown,
      error: `发送失败（${msg}），可使用下方「导出诊断报告」或「前往 GitHub 提交」。`
    }
  } finally {
    clearTimeout(timer)
  }
}
