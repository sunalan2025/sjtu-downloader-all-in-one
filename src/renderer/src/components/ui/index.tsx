import { useCallback, useEffect, useId, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type PointerEvent, type ReactNode } from 'react'

export function Page({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ui-page ${className}`} {...props} />
}
export function Toolbar({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ui-toolbar ${className}`} {...props} />
}
const buttonVariants = {
  secondary: 'ui-button-secondary',
  primary: 'ui-button-primary',
  danger: 'ui-button-danger'
}
export function Button({
  variant = 'secondary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'secondary' | 'primary' | 'danger' }) {
  return <button type={type} className={`ui-button ${buttonVariants[variant]} ${className}`} {...props} />
}
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ui-empty">
      <h2 className="text-base font-semibold text-text-1">{title}</h2>
      {children && <div className="mt-2 text-sm text-text-2">{children}</div>}
    </div>
  )
}

const DIALOG_EXIT_MS = 240

function isOutsideDialogBounds(event: PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

/** Native modal supplies focus containment, Escape, scroll containment and smooth 240ms enter/exit transitions. */
export function Dialog({
  title,
  children,
  onClose,
  busy = false,
  actions,
  overflowVisible = false
}: {
  title: string
  children: ReactNode
  onClose: () => void
  busy?: boolean
  actions?: ReactNode
  overflowVisible?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const closingRef = useRef(false)
  const pressedOutsideRef = useRef(false)
  const id = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal()
    }
    return () => {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close()
      }
    }
  }, [])

  const requestClose = useCallback(() => {
    if (busy || closingRef.current) return
    const dialog = ref.current
    if (!dialog || !dialog.open) {
      onClose()
      return
    }
    closingRef.current = true
    dialog.setAttribute('data-closing', '')
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = reducedMotion ? 100 : DIALOG_EXIT_MS

    const finish = () => {
      if (dialog.hasAttribute('data-closing')) {
        dialog.removeAttribute('data-closing')
      }
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close()
      }
      onClose()
    }

    const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: false }) : []
    if (animations.length > 0) {
      void Promise.race([
        Promise.allSettled(animations.map(a => a.finished)),
        new Promise<void>(resolve => setTimeout(resolve, duration + 40))
      ]).then(finish)
    } else {
      window.setTimeout(finish, duration)
    }
  }, [busy, onClose])

  return (
    <dialog
      ref={ref}
      className={`ui-dialog${overflowVisible ? ' !overflow-visible' : ''}`}
      aria-labelledby={id}
      onCancel={e => {
        e.preventDefault()
        requestClose()
      }}
      onPointerDown={e => {
        const dialog = ref.current
        pressedOutsideRef.current = Boolean(dialog && isOutsideDialogBounds(e, dialog))
      }}
      onPointerUp={e => {
        const dialog = ref.current
        if (pressedOutsideRef.current && dialog && isOutsideDialogBounds(e, dialog)) {
          requestClose()
        }
        pressedOutsideRef.current = false
      }}
    >
      <div className="ui-dialog-header">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        <Button aria-label="关闭弹窗" disabled={busy} onClick={requestClose}>
          ✕
        </Button>
      </div>
      <div className={`ui-dialog-body${overflowVisible ? ' !overflow-visible' : ''}`}>{children}</div>
      {actions && <div className="ui-dialog-footer">{actions}</div>}
    </dialog>
  )
}
