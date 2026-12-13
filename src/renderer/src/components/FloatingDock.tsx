import { useEffect, useRef, useState, type ReactNode } from 'react'

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * 统一的悬浮层入场/退场状态机：
 * - 初次关闭（含 SSR）时不渲染任何节点，保持零 DOM 开销；
 * - 打开时通过双帧 rAF 触发平滑入场过渡；
 * - 关闭时保留节点并在播放退场动画（默认 180ms）后卸载，支持中途重新打开无缝打断。
 */
export function usePresenceTransition(
  open: boolean,
  durationMs = 180
): {
  rendered: boolean
  visible: boolean
} {
  const isBrowser = typeof window !== 'undefined'
  const [rendered, setRendered] = useState(open)
  const [visible, setVisible] = useState(() => (!isBrowser ? open : false))

  useEffect(() => {
    if (!isBrowser) return

    let raf1 = 0
    let raf2 = 0
    let exitTimer: ReturnType<typeof setTimeout> | null = null

    if (open) {
      setRendered(true)
      if (prefersReducedMotion()) {
        setVisible(true)
      } else {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => {
            setVisible(true)
          })
        })
      }
    } else if (rendered) {
      setVisible(false)
      const delay = prefersReducedMotion() ? 0 : durationMs
      exitTimer = setTimeout(() => {
        setRendered(false)
      }, delay)
    }

    return () => {
      if (raf1) cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
      if (exitTimer) clearTimeout(exitTimer)
    }
  }, [open, rendered, durationMs, isBrowser])

  return { rendered: open || rendered, visible: !isBrowser ? open : visible }
}

export interface FloatingDockProps {
  open: boolean
  bottomClass?: string
  zIndexClass?: string
  role?: 'toolbar' | 'status' | 'alert'
  ariaLive?: 'polite' | 'assertive'
  ariaLabel?: string
  testId?: string
  durationMs?: number
  surfaceClassName?: string
  contain?: boolean
  children: ReactNode
}

/**
 * 共享底部居中悬浮容器：
 * - 外层通过 fixed inset-x-0 flex justify-center 物理居中，绝不依赖 translateX(-50%)，杜绝动画首帧偏右跳动；
 * - 内层内置双向入场/退场过渡动画，并在退场期间冻结末帧内容避免文案闪变。
 */
export function FloatingDock({
  open,
  bottomClass = 'bottom-6',
  zIndexClass = 'z-40',
  role,
  ariaLive,
  ariaLabel,
  testId,
  durationMs = 180,
  surfaceClassName = '',
  contain = true,
  children
}: FloatingDockProps) {
  const { rendered, visible } = usePresenceTransition(open, durationMs)
  const lastChildrenRef = useRef<ReactNode>(children)
  if (open) {
    lastChildrenRef.current = children
  }

  if (!rendered) return null

  const content = open ? children : lastChildrenRef.current
  const interactive = open && visible

  return (
    <div className={`fixed ${bottomClass} inset-x-0 ${zIndexClass} flex justify-center px-4 pointer-events-none`}>
      <div
        role={role}
        aria-live={ariaLive}
        aria-label={ariaLabel}
        aria-hidden={!open || undefined}
        data-testid={testId}
        style={contain ? { contain: 'layout style paint' } : undefined}
        className={`max-w-full transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
          visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-3 scale-[0.98]'
        } ${interactive ? 'pointer-events-auto' : 'pointer-events-none'} ${surfaceClassName}`}
      >
        {content}
      </div>
    </div>
  )
}
