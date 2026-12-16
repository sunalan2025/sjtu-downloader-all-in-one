/**
 * 前端交互轨迹日志（面包屑）：
 * 记录页面/标签跳转、弹窗开关与交互控件点击，严格不采集输入框文本、密码或私密正文。
 */

const INTERACTIVE_SELECTOR = [
  'button',
  'a',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '[role="option"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'select',
  'summary',
  '[data-log-action]'
].join(', ')

const SENSITIVE_INPUT_TYPES = new Set(['password', 'text', 'email', 'search', 'tel', 'number', 'url'])

export interface UiBreadcrumbLikeElement {
  tagName?: string
  type?: string
  checked?: boolean
  selectedOptions?: ArrayLike<{ text?: string }>
  textContent?: string | null
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
  closest?: (selector: string) => UiBreadcrumbLikeElement | null
  parentElement?: UiBreadcrumbLikeElement | null
}

function normalizeLabel(raw: string | null | undefined, maxLen = 40): string {
  if (!raw) return ''
  const compact = raw.replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact
}

/**
 * 从点击/变更事件目标提取脱敏、简短的交互描述；若命中文本/密码输入框或非交互空白区域则返回 null。
 */
export function extractSafeClickBreadcrumb(
  rawTarget: unknown,
  activeTab?: string
): string | null {
  if (!rawTarget || typeof rawTarget !== 'object') return null

  let el = rawTarget as UiBreadcrumbLikeElement
  if (!el.tagName && el.parentElement) {
    el = el.parentElement
  }
  if (!el.tagName) return null

  const rawTag = el.tagName.toUpperCase()
  const rawType = (el.type || '').toLowerCase()
  if (rawTag === 'TEXTAREA' || el.isContentEditable) return null
  if (rawTag === 'INPUT' && SENSITIVE_INPUT_TYPES.has(rawType)) return null

  const interactive =
    typeof el.closest === 'function' ? el.closest(INTERACTIVE_SELECTOR) : el
  if (!interactive || !interactive.tagName) return null

  const tag = interactive.tagName.toUpperCase()
  const inputType = (interactive.type || '').toLowerCase()
  if (tag === 'TEXTAREA' || interactive.isContentEditable) return null
  if (tag === 'INPUT' && SENSITIVE_INPUT_TYPES.has(inputType)) return null

  const attr = (name: string): string =>
    typeof interactive.getAttribute === 'function' ? interactive.getAttribute(name) || '' : ''

  let label =
    normalizeLabel(attr('data-log-action')) ||
    normalizeLabel(attr('aria-label')) ||
    normalizeLabel(attr('title'))

  if (!label && tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio')) {
    const labelAncestor = typeof interactive.closest === 'function' ? interactive.closest('label') : null
    label = normalizeLabel(labelAncestor?.textContent)
  }

  if (!label && tag === 'SELECT') {
    const selectedText = interactive.selectedOptions?.[0]?.text
    label = normalizeLabel(selectedText) || '下拉选项'
  }

  if (!label) {
    label = normalizeLabel(interactive.textContent)
  }

  if (!label) return null

  let action = '点击'
  let stateSuffix = ''

  if (tag === 'INPUT' && inputType === 'checkbox') {
    action = '切换开关'
    stateSuffix = interactive.checked ? ' -> 开启' : ' -> 关闭'
  } else if (tag === 'INPUT' && inputType === 'radio') {
    action = '选择'
  } else if (attr('role') === 'switch') {
    action = '切换开关'
    const checked = attr('aria-checked')
    if (checked === 'true') stateSuffix = ' -> 关闭'
    else if (checked === 'false') stateSuffix = ' -> 开启'
  } else if (tag === 'SELECT') {
    action = '切换下拉'
  }

  const tabSuffix = activeTab ? ` (tab=${activeTab})` : ''
  return `${action}「${label}」${stateSuffix}${tabSuffix}`
}

export function createBreadcrumbDeduplicator(windowMs = 250): (msg: string, now?: number) => boolean {
  let lastMsg = ''
  let lastTs = 0
  return (msg: string, now = Date.now()): boolean => {
    if (msg === lastMsg && now - lastTs < windowMs) return false
    lastMsg = msg
    lastTs = now
    return true
  }
}

export function reportUiBreadcrumb(scope: 'ui:nav' | 'ui:click' | 'ui:modal', message: string): void {
  if (!message.trim()) return
  void window.api?.feedback
    ?.reportRendererLog?.({
      level: 'info',
      scope,
      message
    })
    .catch(() => undefined)
}
