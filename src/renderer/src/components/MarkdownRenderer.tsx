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

/**
 * 将 Markdown + LaTeX（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`）编译为安全 HTML：
 * 1. 先隔离代码块与公式，防止 Markdown 解析器破坏 LaTeX 中的 `_`、`*`、`\\`；
 * 2. 用 `marked`（GFM 表格/换行）生成 HTML 并给每个表格套上可键盘横向滚动的 `.md-table-wrapper`；
 * 3. 对所有非信任 Markdown HTML 执行严格白名单净化（DOMPurify），再回填 `trust: false` 的 KaTeX 输出。
 */
export function renderMarkdownToSafeHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return ''

  const codeSlots: string[] = []
  const withProtectedCode = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, match => {
    const idx = codeSlots.push(match) - 1
    return `@@CODE_SLOT_${idx}@@`
  })

  const mathSlots: Array<{ expr: string; display: boolean }> = []
  const pushMath = (expr: string, display: boolean): string => {
    const idx = mathSlots.push({ expr, display }) - 1
    return display ? `\n\n@@MATH_BLOCK_${idx}@@\n\n` : `@@MATH_INLINE_${idx}@@`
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
    /@@CODE_SLOT_(\d+)@@/g,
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

  // 回填 KaTeX 渲染结果（trust: false 保证不会产生脚本或外链注入）
  return sanitized
    .replace(/(?:<p>)?@@MATH_BLOCK_(\d+)@@(?:<\/p>)?/g, (_m, idxStr: string) => {
      const slot = mathSlots[Number(idxStr)]
      return slot ? `<div class="md-math-block">${renderLatexSafely(slot.expr, true)}</div>` : ''
    })
    .replace(/@@MATH_INLINE_(\d+)@@/g, (_m, idxStr: string) => {
      const slot = mathSlots[Number(idxStr)]
      return slot ? renderLatexSafely(slot.expr, false) : ''
    })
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
