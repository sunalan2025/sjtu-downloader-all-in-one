/**
 * 交大课程下载器 · 反馈收集与邮件转发服务端（Cloudflare Worker）
 *
 * 使用 Cloudflare 原生 Email Routing（cloudflare:email）免费发信，零第三方密钥依赖。
 *
 * Cloudflare Dashboard 配置清单：
 * 1. Worker 名称：sjtu-feedback
 * 2. Bindings（绑定）：
 *    - Send email：变量名 SEND_EMAIL（需在 Email Routing 中验证目标收件邮箱）
 * 3. Variables and Secrets（环境变量）：
 *    - SENDER_EMAIL    = feedback@your-domain.example（需为你账号下已开启 Email Routing 的域名）
 *    - RECIPIENT_EMAIL = your-email@example.com
 *    - （可选）GITHUB_TOKEN / GITHUB_REPO / WEBHOOK_URL
 * 4. Domains & Routes（自定义域名）：
 *    - feedback.your-domain.example
 */

/* global btoa, caches */
import { EmailMessage } from 'cloudflare:email'

const MAX_BODY_BYTES = 4.5 * 1024 * 1024
const RATE_LIMIT_WINDOW_SEC = 600 // 10 分钟窗口
const RATE_LIMIT_MAX_REQUESTS = 5 // 单 IP 10 分钟最多 5 条反馈

function toBase64Bytes(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function toBase64Utf8(text) {
  return toBase64Bytes(new TextEncoder().encode(text))
}

function wrapBase64(b64) {
  return b64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '')
}

function encodeMimeHeaderUtf8(text) {
  const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim()
  return `=?UTF-8?B?${toBase64Utf8(clean)}?=`
}

function sanitizeHeaderAddr(addr) {
  return String(addr || '').replace(/[\r\n<>"]/g, '').trim()
}

function sanitizeFilename(name, fallback) {
  const safe = String(name || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64)
  return safe || fallback
}

function parseScreenshotDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null
  const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i)
  if (!m) return null
  const subtype = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase()
  const base64Data = m[2]
  if (base64Data.length > 4 * 1024 * 1024) return null
  return {
    mimeType: `image/${subtype}`,
    ext: subtype === 'jpeg' ? 'jpg' : subtype,
    base64Data
  }
}

function buildRawMimeEmail({
  fromAddr,
  toAddr,
  subject,
  textBody,
  ticketId,
  logsText,
  screenshot,
  screenshotName
}) {
  const safeFrom = sanitizeHeaderAddr(fromAddr)
  const safeTo = sanitizeHeaderAddr(toAddr)
  const fromDomain = safeFrom.split('@')[1] || 'feedback.local'
  const boundary = `----SJTUFeedback_${ticketId}_${Math.random().toString(36).slice(2, 10)}`

  const headers = [
    `From: ${encodeMimeHeaderUtf8('交大课程下载器反馈')} <${safeFrom}>`,
    `To: <${safeTo}>`,
    `Subject: ${encodeMimeHeaderUtf8(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${ticketId}.${Date.now()}@${fromDomain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ''
  ]

  const parts = []

  // Part 1: UTF-8 纯文本正文
  parts.push(
    [
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(toBase64Utf8(textBody))
    ].join('\r\n')
  )

  // Part 2: 脱敏运行日志附件（如附带）
  if (logsText && logsText.trim()) {
    const logFileName = `logs-${ticketId}.txt`
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: text/plain; charset="UTF-8"; name="${logFileName}"`,
        `Content-Disposition: attachment; filename="${logFileName}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(toBase64Utf8(logsText))
      ].join('\r\n')
    )
  }

  // Part 3: 用户截图附件（如附带，QQ 邮箱可直接内联预览）
  if (screenshot) {
    const fileName = sanitizeFilename(screenshotName, `screenshot-${ticketId}.${screenshot.ext}`)
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: ${screenshot.mimeType}; name="${fileName}"`,
        `Content-Disposition: attachment; filename="${fileName}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(screenshot.base64Data)
      ].join('\r\n')
    )
  }

  return `${headers.join('\r\n')}\r\n${parts.join('\r\n')}\r\n--${boundary}--\r\n`
}

async function checkIpRateLimit(request) {
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
    const bucket = Math.floor(Date.now() / (RATE_LIMIT_WINDOW_SEC * 1000))
    const cacheKey = new Request(`https://rate-limit.internal/${encodeURIComponent(ip)}/${bucket}`)
    const cache = caches.default
    const existing = await cache.match(cacheKey)
    const count = existing ? Number(await existing.text()) || 0 : 0
    if (count >= RATE_LIMIT_MAX_REQUESTS) {
      return { allowed: false, count }
    }
    await cache.put(
      cacheKey,
      new Response(String(count + 1), {
        headers: { 'Cache-Control': `max-age=${RATE_LIMIT_WINDOW_SEC}` }
      })
    )
    return { allowed: true, count: count + 1 }
  } catch {
    return { allowed: true, count: 0 }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 })
    }

    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      return Response.json({
        ok: true,
        service: 'sjtu-feedback-worker',
        emailBindingReady: Boolean(env.SEND_EMAIL)
      })
    }

    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'Method Not Allowed' }, { status: 405 })
    }

    // 基础来源校验：拦截普通爬虫与未带客户端标识的探测请求
    const ua = request.headers.get('User-Agent') || ''
    if (!ua.startsWith('sjtu-course-downloader/')) {
      return Response.json({ ok: false, error: 'Forbidden client' }, { status: 403 })
    }

    const contentLength = Number(request.headers.get('content-length') || 0)
    if (contentLength > MAX_BODY_BYTES) {
      return Response.json({ ok: false, error: 'Payload too large' }, { status: 413 })
    }

    const limit = await checkIpRateLimit(request)
    if (!limit.allowed) {
      return Response.json(
        { ok: false, error: '提交过于频繁，请 10 分钟后再试' },
        { status: 429 }
      )
    }

    let payload
    try {
      payload = await request.json()
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
    }

    const description = String(payload?.description || '').trim().slice(0, 8000)
    if (!description) {
      return Response.json({ ok: false, error: 'description is required' }, { status: 400 })
    }

    const typeLabel = String(payload?.typeLabel || payload?.type || '反馈').slice(0, 24)
    const steps = String(payload?.steps || '').trim().slice(0, 4000)
    const contact = String(payload?.contact || '').trim().slice(0, 120)
    const appVersion = String(payload?.appVersion || 'unknown').slice(0, 32)
    const platform = `${String(payload?.platform || '')} (${String(payload?.arch || '')})`
    const electronVersion = String(payload?.electronVersion || '').slice(0, 32)
    const logs = String(payload?.logs || '').slice(0, 80_000)
    const screenshot = parseScreenshotDataUrl(payload?.screenshotDataUrl)
    const screenshotName = String(payload?.screenshotName || '')
    const ticketId = `FB-${Date.now().toString(36).toUpperCase()}`
    const submittedAt = String(payload?.submittedAt || new Date().toISOString())

    const firstLine = description.split(/\r?\n/)[0].slice(0, 36)
    const subject = `[交大课程下载器反馈][${typeLabel}] ${firstLine} (v${appVersion} · ${ticketId})`

    const textLines = [
      `反馈编号：${ticketId}`,
      `反馈类型：${typeLabel}`,
      `应用版本：v${appVersion}${electronVersion ? ` (Electron ${electronVersion})` : ''}`,
      `运行平台：${platform}`,
      `提交时间：${submittedAt}`,
      contact ? `用户联系方式：${contact}` : '用户联系方式：（未填写）',
      `附带截图：${screenshot ? `是（见附件 ${sanitizeFilename(screenshotName, `screenshot-${ticketId}.${screenshot.ext}`)}）` : '否'}`,
      `附带脱敏日志：${logs ? `是（完整日志见附件 logs-${ticketId}.txt）` : '否'}`,
      '',
      '================ 问题描述 ================',
      description
    ]

    if (steps) {
      textLines.push('', '================ 复现步骤 ================', steps)
    }

    if (logs) {
      const preview = logs.length > 4000 ? `${logs.slice(-4000)}\n...（以上为末尾 4000 字预览，完整日志请查看附件）` : logs
      textLines.push('', '================ 脱敏运行日志（摘要） ================', preview)
    }

    const textBody = textLines.join('\r\n')

    // 1. 核心投递通道：Cloudflare 原生 Email Routing 发信
    const fromAddr = String(env.SENDER_EMAIL || '').trim()
    const toAddr = String(env.RECIPIENT_EMAIL || '').trim()

    if (!env.SEND_EMAIL || !fromAddr || !toAddr) {
      return Response.json(
        { ok: false, error: 'Worker 尚未完成 SEND_EMAIL / SENDER_EMAIL / RECIPIENT_EMAIL 配置' },
        { status: 500 }
      )
    }

    try {
      const rawMime = buildRawMimeEmail({
        fromAddr,
        toAddr,
        subject,
        textBody,
        ticketId,
        logsText: logs,
        screenshot,
        screenshotName
      })
      const emailMsg = new EmailMessage(fromAddr, toAddr, rawMime)
      await env.SEND_EMAIL.send(emailMsg)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return Response.json(
        { ok: false, error: `邮件投递失败: ${msg}` },
        { status: 502 }
      )
    }

    // 2. 可选附加通道（如同时配置了 GitHub Issue 或 Webhook）
    const extraTasks = []
    if (env.GITHUB_TOKEN && env.GITHUB_REPO) {
      extraTasks.push(
        fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'sjtu-feedback-worker'
          },
          body: JSON.stringify({
            title: `[${typeLabel}] ${firstLine}`,
            body: textBody
          })
        })
      )
    }

    if (env.WEBHOOK_URL) {
      extraTasks.push(
        fetch(env.WEBHOOK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msg_type: 'text',
            content: {
              text: `[${typeLabel} · ${ticketId}] v${appVersion} (${platform})\n${description.slice(0, 600)}${
                contact ? `\n联系：${contact}` : ''
              }`
            }
          })
        })
      )
    }

    if (extraTasks.length > 0) {
      await Promise.allSettled(extraTasks)
    }

    return Response.json({ ok: true, ticketId })
  }
}
