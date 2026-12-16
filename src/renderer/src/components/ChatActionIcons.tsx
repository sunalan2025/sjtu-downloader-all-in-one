/** AI 对话统一极简线性图标组件（主页 AI 助手与讲次弹窗共用，确保视觉完全一致） */

export function CopyMdIcon({ copied = false }: { copied?: boolean }) {
  if (copied) {
    return (
      <svg className="h-3.5 w-3.5 text-success" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M3.5 8.5l3 3 6-6.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="5.25" y="5.25" width="7.5" height="8" rx="1.5" />
      <path d="M10.75 5.25V4A1.25 1.25 0 009.5 2.75h-5A1.25 1.25 0 003.25 4v6.5A1.25 1.25 0 004.5 11.75h.75" strokeLinecap="round" />
    </svg>
  )
}

export function RollbackIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M6 3.25L3.25 6L6 8.75" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.75 6H9.75a3.375 3.375 0 110 6.75H7.25" strokeLinecap="round" />
    </svg>
  )
}

export function ExportMdIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M8 2.75v6.75M5.5 7l2.5 2.5L10.5 7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.25 10.75v1.5a1 1 0 001 1h7.5a1 1 0 001-1v-1.5" strokeLinecap="round" />
    </svg>
  )
}

export function RegenerateIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M12.75 8a4.75 4.75 0 11-1.3-3.28" strokeLinecap="round" />
      <path d="M12.75 3.25v2.25H10.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function MiniProgressRing({
  percent,
  size = 16,
  tone = 'default'
}: {
  percent: number
  size?: number
  tone?: 'default' | 'warn' | 'success'
}) {
  const clamped = Math.max(0, Math.min(100, percent))
  const r = 6
  const circ = 2 * Math.PI * r
  const strokeClass =
    tone === 'warn'
      ? 'text-amber-500'
      : tone === 'success'
        ? 'text-emerald-600 dark:text-emerald-400'
        : 'text-text-2'

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className="-rotate-90 shrink-0"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2.1" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeDasharray={circ}
        strokeDashoffset={circ * (1 - clamped / 100)}
        className={strokeClass}
      />
    </svg>
  )
}
