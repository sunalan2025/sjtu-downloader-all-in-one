import { memo, useMemo } from 'react'
import { marked } from 'marked'
import katex from 'katex'
import DOMPurify from 'dompurify'

const ALLOWED_MD_TAGS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr', 'div', 'span',
  'strong', 'b', 'em', 'i', 'del', 's', 'u', 'sub', 'sup', 'mark',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'code',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'a'
]

const ALLOWED_MD_ATTR = [
  'class', 'href', 'title', 'target', 'rel',
  'colspan', 'rowspan', 'align', 'scope',
  'tabindex', 'role', 'aria-label'
]

/**
 * 在 Node SSR（例如 Vitest 单元测试）无 DOM 环境下使用的兜底 HTML 净化器；
 * 浏览器运行时始终走 DOMPurify 严格白名单净化。
 */
function sanitizeHtmlFallback(html: string): string {
  return html
    .replace(/<(script|style|iframe|object|embed|form|input|button|textarea)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|form|input|button|textarea|img)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data):[\s\S]*?\2/gi, '$1=$2#$2')
}

const FORBIDDEN_MD_TAGS = [
  'script', 'style', 'iframe', 'object', 'embed',
  'form', 'input', 'button', 'textarea', 'select',
  'svg', 'math', 'meta', 'link', 'base'
]

function sanitizeMarkdownHtml(rawHtml: string): string {
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: ALLOWED_MD_TAGS,
      ALLOWED_ATTR: ALLOWED_MD_ATTR,
      FORBID_TAGS: FORBIDDEN_MD_TAGS,
      ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      // 必须为 true：DOMPurify 仅在 KEEP_CONTENT 为 true 时放行 #text 文本节点，
      // 设为 false 且传自定义 ALLOWED_TAGS 会把表格/列表/段落内的所有纯文本清空。
      KEEP_CONTENT: true
    })
  }
  return sanitizeHtmlFallback(rawHtml)
}

function renderLatexSafely(expr: string, displayMode: boolean): string {
  const cleaned = expr.trim()
  if (!cleaned) return ''
  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false
    })
  } catch {
    return cleaned
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
}

function createPlaceholderNonce(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/-/g, '')
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 仅在 HTML 标签之外的纯文本段替换占位符，彻底杜绝占位符出现在属性引号内时引发属性逃逸。
 */
function replacePlaceholdersOutsideTags(
  html: string,
  pattern: RegExp,
  replacer: (index: number) => string
): string {
  return html
    .split(/(<[^>]*>)/)
    .map((segment, i) => {
      if (i % 2 === 1) return segment
      return segment.replace(pattern, (_m, idxStr: string) => replacer(Number(idxStr)))
    })
    .join('')
}

/**
 * 将 Markdown + LaTeX（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`）编译为安全 HTML：
 * 1. 使用单次随机 nonce 隔离代码块与公式，防止 Markdown 解析器破坏 LaTeX 中的 `_`、`*`、`\\` 或与字面量碰撞；
 * 2. 用 `marked`（GFM 表格/换行）生成 HTML 并给每个表格套上可键盘横向滚动的 `.md-table-wrapper`；
 * 3. 对所有非信任 Markdown HTML 执行严格白名单净化（DOMPurify），再仅在文本节点内回填 `trust: false` 的 KaTeX 输出。
 */
export function renderMarkdownToSafeHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return ''

  const nonce = createPlaceholderNonce()
  const codePrefix = `MDCODE${nonce}X`
  const mathBlockPrefix = `MDMATHB${nonce}X`
  const mathInlinePrefix = `MDMATHI${nonce}X`
  const codeSlotRe = new RegExp(`${escapeRegExp(codePrefix)}(\\d+)END`, 'g')
  const mathBlockParaRe = new RegExp(`<p>\\s*${escapeRegExp(mathBlockPrefix)}(\\d+)END\\s*</p>`, 'g')
  const mathBlockTextRe = new RegExp(`${escapeRegExp(mathBlockPrefix)}(\\d+)END`, 'g')
  const mathInlineTextRe = new RegExp(`${escapeRegExp(mathInlinePrefix)}(\\d+)END`, 'g')

  const codeSlots: string[] = []
  const withProtectedCode = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, match => {
    const idx = codeSlots.push(match) - 1
    return `${codePrefix}${idx}END`
  })

  const mathSlots: Array<{ expr: string; display: boolean }> = []
  const pushMath = (expr: string, display: boolean): string => {
    const idx = mathSlots.push({ expr, display }) - 1
    return display ? `\n\n${mathBlockPrefix}${idx}END\n\n` : `${mathInlinePrefix}${idx}END`
  }

  let withProtectedMath = withProtectedCode
    // 独立公式块 $$...$$
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => pushMath(inner, true))
    // 兼容 \[...\]
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => pushMath(inner, true))
    // 兼容 \(...\)
    .replace(/\\\((.+?)\\\)/g, (_m, inner: string) => pushMath(inner, false))
    // 标准行内公式 $...$（避免误伤纯货币价格如 $100）
    .replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (full, inner: string) => {
      if (/^\d+(?:[.,]\d+)?$/.test(inner.trim())) return full
      return pushMath(inner, false)
    })

  // 还原代码块占位符后交由 marked 编译
  withProtectedMath = withProtectedMath.replace(
    codeSlotRe,
    (_m, idxStr: string) => codeSlots[Number(idxStr)] ?? ''
  )

  const parsed = String(
    marked.parse(withProtectedMath, {
      async: false,
      gfm: true,
      breaks: true
    })
  )

  // 给 GFM 表格套上符合无障碍与响应式规范的横向滚动容器，并为外链补齐安全属性
  const enhanced = parsed
    .replace(
      /<table>([\s\S]*?)<\/table>/gi,
      '<div tabindex="0" role="region" aria-label="数据表格" class="md-table-wrapper"><table>$1</table></div>'
    )
    .replace(
      /<a\s+href="(https?:\/\/[^"]+)"/gi,
      '<a href="$1" target="_blank" rel="noopener noreferrer"'
    )

  const sanitized = sanitizeMarkdownHtml(enhanced)

  // 先将整段仅包含独立公式占位符的 <p> 节点替换为公式块容器（仅匹配闭合 <p>...</p>，不会命中属性引号内内容）
  const withBlocks = sanitized.replace(mathBlockParaRe, (_m, idxStr: string) => {
    const slot = mathSlots[Number(idxStr)]
    return slot ? `<div class="md-math-block">${renderLatexSafely(slot.expr, true)}</div>` : ''
  })

  // 再仅在 HTML 标签外的纯文本段中回填剩余 KaTeX 渲染结果（trust: false 保证不会产生脚本或外链注入）
  const withRemainingBlocks = replacePlaceholdersOutsideTags(
    withBlocks,
    mathBlockTextRe,
    idx => {
      const slot = mathSlots[idx]
      return slot ? `<div class="md-math-block">${renderLatexSafely(slot.expr, true)}</div>` : ''
    }
  )
  return replacePlaceholdersOutsideTags(
    withRemainingBlocks,
    mathInlineTextRe,
    idx => {
      const slot = mathSlots[idx]
      return slot ? renderLatexSafely(slot.expr, false) : ''
    }
  )
}

/** 将 Markdown 讲义清洗为干净易粘贴的纯文本（适合直接贴入 Word / 微信 / 笔记软件） */
export function markdownToPlainText(markdown: string): string {
  if (!markdown) return ''
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*\|?[-:|\s]+\|?\s*$/gm, '')
    .replace(/^\s*\|(.+)\|\s*$/gm, (_m, row: string) =>
      row
        .split('|')
        .map(cell => cell.trim())
        .filter(Boolean)
        .join('  |  ')
    )
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(?<!\*)\*(?!\*)([^*\n]+)\*(?!\*)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner: string) => inner.trim())
    .replace(/\$([^\n$]+)\$/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface MarkdownRendererProps {
  content: string
  streaming?: boolean
  className?: string
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  streaming = false,
  className = ''
}: MarkdownRendererProps) {
  const safeHtml = useMemo(() => renderMarkdownToSafeHtml(content), [content])

  return (
    <div className={`md-prose select-text ${className}`}>
      <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
      {streaming && (
        <span
          aria-hidden="true"
          className="inline-block ml-1 h-3.5 w-1.5 align-middle rounded-xs bg-accent animate-pulse"
        />
      )}
    </div>
  )
})
