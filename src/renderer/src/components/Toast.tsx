import { memo, useRef } from 'react'
import type { ToastState } from '../hooks/useToast'
import { usePresenceTransition } from './FloatingDock'

export interface ToastProps {
  toast: ToastState | null
  className?: string
  position?: 'bottom-center' | 'bottom-wide' | 'bottom-raised'
  onClose?: () => void
}

/**
 * 共享 Toast 提示浮条组件
 * 外层使用 fixed inset-x-0 flex justify-center 物理居中，支持平滑入场与退场过渡，绝不偏右跳动
 */
export const Toast = memo(function Toast({
  toast,
  className = '',
  position = 'bottom-center',
  onClose
}: ToastProps) {
  const isOpen = Boolean(toast)
  const { rendered, visible } = usePresenceTransition(isOpen, 180)
  const lastToastRef = useRef<ToastState | null>(toast)
  if (toast) {
    lastToastRef.current = toast
  }

  const activeToast = toast ?? lastToastRef.current
  if (!rendered || !activeToast) return null

  const icon = activeToast.type === 'success' ? '✅' : activeToast.type === 'error' ? '⚠️' : 'ℹ️'

  const colorStyles: Record<string, string> = {
    success: 'bg-surface-1/95 text-text-1 border border-bd shadow-xl',
    error: 'bg-surface-1/95 border border-rose-500/40 text-rose-600 dark:text-rose-400 shadow-xl',
    info: 'bg-surface-1/95 text-text-1 border border-bd shadow-xl'
  }

  const wrapperPos =
    position === 'bottom-wide'
      ? 'fixed bottom-16 left-4 right-4 z-[70] flex justify-center pointer-events-none'
      : position === 'bottom-raised'
        ? 'fixed bottom-20 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none'
        : 'fixed bottom-6 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none'

  const surfaceWidth = position === 'bottom-wide' ? 'w-full' : 'max-w-[min(90vw,36rem)]'
  const interactive = isOpen && visible

  return (
    <div className={wrapperPos}>
      <div
        role={activeToast.type === 'error' ? 'alert' : 'status'}
        aria-live={activeToast.type === 'error' ? 'assertive' : 'polite'}
        aria-hidden={!isOpen || undefined}
        data-testid="toast-notification"
        style={{ contain: 'layout style paint' }}
        className={`flex ${surfaceWidth} items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium backdrop-blur-md transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
          visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'
        } ${interactive ? 'pointer-events-auto' : 'pointer-events-none'} ${colorStyles[activeToast.type] || colorStyles.info} ${className}`}
      >
        <span aria-hidden="true" className="shrink-0">
          {icon}
        </span>
        <span className="min-w-0 flex-1 break-words leading-relaxed">{activeToast.text}</span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭提示"
            className="ml-1 shrink-0 rounded-md p-0.5 text-text-3 transition-colors hover:bg-surface-3 hover:text-text-1 cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  )
})
