import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store/app'
import { usePresenceTransition } from './FloatingDock'

/** 窗口动作：minimize=最小化按钮，close=关闭按钮（或 Alt+F4） */
type WindowAction = 'minimize' | 'close'
/** 用户选择：minimize=最小化到托盘，taskbar=最小化到任务栏，quit=退出应用，cancel=取消（保持窗口） */
type WindowChoice = 'minimize' | 'taskbar' | 'quit' | 'save_quit' | 'cancel'

// ─── 模块级单例：让 CaptionButtons / close-requested 都能触发同一个弹窗 ───
//
// 弹窗 state 提到模块级，组件 mount 时注册 setOpen，卸载时清空。
// requestWindowAction(action) 返回 Promise，组件内 resolve 它。
let openFn: ((action: WindowAction) => Promise<WindowChoice>) | null = null

/** 根据任务运行状态与用户偏好解析待执行的窗口动作：
 *  - 最小化动作：始终返回 'minimize'（不受正在下载策略拦截）；
 *  - 关闭动作且无进行中任务：按 windowCloseAction 映射（tray → 'minimize', taskbar → 'taskbar', quit → 'quit'）；
 *  - 关闭动作且有进行中任务：按 exitWhenDownloading 映射（background → 'minimize', pause_quit → 'quit', prompt → 弹窗询问）。 */
export async function resolveWindowAction(action: WindowAction): Promise<WindowChoice> {
  // 最小化按钮操作始终执行标准最小化到任务栏，不受正在下载关闭策略拦截
  if (action === 'minimize') return 'taskbar'

  const { ongoing } = await window.api.window.hasOngoingTasks()
  const { windowCloseAction, exitWhenDownloading } = useAppStore.getState()

  if (!ongoing) {
    if (windowCloseAction === 'taskbar') return 'taskbar'
    if (windowCloseAction === 'quit') return 'quit'
    return 'minimize'
  }

  // 有进行中任务且关闭窗口时：受 exitWhenDownloading 策略控制
  if (exitWhenDownloading === 'background') {
    return windowCloseAction === 'taskbar' ? 'taskbar' : 'minimize'
  }
  if (exitWhenDownloading === 'pause_quit') return 'quit'
  if (exitWhenDownloading === 'save_quit') return 'save_quit'

  if (!openFn) return 'cancel' // 弹窗未就绪，安全回退
  return openFn(action)
}

/** 执行窗口动作：查询状态与用户策略偏好 → 分流执行对应 IPC。
 *  CaptionButtons 和 close-requested 监听共用此函数。 */
export async function handleWindowAction(action: WindowAction): Promise<void> {
  const choice = await resolveWindowAction(action)
  if (choice === 'minimize') {
    await window.api.window.minimize()
  } else if (choice === 'taskbar') {
    await window.api.window.minimizeToTaskbar()
  } else if (choice === 'quit') {
    await window.api.window.cancelAndQuit()
  } else if (choice === 'save_quit') {
    await window.api.window.pauseAndQuit()
  }
  // cancel → 什么都不做
}

/** 可聚焦元素查询选择器（符合 WCAG 2.1 规范） */
export const FOCUSABLE_ELEMENTS_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 模态弹窗焦点陷阱工具函数：拦截 Tab / Shift+Tab 按键，确保焦点仅在容器内可聚焦元素间循环
 *
 * @param container 包含可聚焦元素的容器 DOM 节点
 * @param event 键盘事件（真实或模拟）
 * @returns 是否拦截并处理了焦点事件
 */
export function trapFocus(
  container: HTMLElement | null,
  event: KeyboardEvent | { key: string; shiftKey?: boolean; preventDefault: () => void }
): boolean {
  if (!container || event.key !== 'Tab') return false

  const doc = container.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_ELEMENTS_SELECTOR)
  ).filter(el => {
    if (el.hasAttribute('disabled')) return false
    if (el.getAttribute('aria-hidden') === 'true') return false
    if (el.tabIndex === -1) return false
    return true
  })

  if (focusables.length === 0) {
    event.preventDefault()
    return true
  }

  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const active = doc?.activeElement

  if (event.shiftKey) {
    // Shift + Tab：首项元素或外部焦点，回绕聚焦至末项
    if (active === first || !container.contains(active as Node)) {
      event.preventDefault()
      last.focus()
      return true
    }
  } else {
    // Tab：末项元素或外部焦点，回绕聚焦至首项
    if (active === last || !container.contains(active as Node)) {
      event.preventDefault()
      first.focus()
      return true
    }
  }

  return false
}

/** Mac 风格确认弹窗。挂载在 App 顶层（单例），监听 close-requested 事件。
 *  弹窗由模块级 openFn 触发，用户点击按钮后 resolve 对应 Promise。 */
export function WindowConfirmModal() {
  const windowCloseAction = useAppStore(s => s.windowCloseAction)
  const [state, setState] = useState<{ action: WindowAction; resolve: (c: WindowChoice) => void } | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  const modalCardRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // 注册模块级触发器：返回 Promise，组件内 setState + 保存 resolve
    openFn = (action: WindowAction): Promise<WindowChoice> =>
      new Promise<WindowChoice>(resolve => {
        // 若已有弹窗打开，先 resolve 旧Promise 为 cancel 再开新的（防重复）
        if (stateRef.current) stateRef.current.resolve('cancel')
        setState({ action, resolve })
      })
    return () => { openFn = null }
  }, [])

  // 监听 Alt+F4 / 任务栏关闭 → 触发 close 弹窗
  useEffect(() => {
    return window.api.window.onCloseRequested(() => { void handleWindowAction('close') })
  }, [])

  const close = useCallback((c: WindowChoice) => {
    setState(prev => {
      prev?.resolve(c)
      return null
    })
  }, [])

  // 焦点陷阱与键盘快捷键监听：打开时自动聚焦首个按钮，Tab 循环防逃逸，Escape 退出
  useEffect(() => {
    if (!state) return

    const focusFirstElement = () => {
      const first = modalCardRef.current?.querySelector<HTMLElement>(FOCUSABLE_ELEMENTS_SELECTOR)
      first?.focus()
    }

    focusFirstElement()
    const timer = setTimeout(focusFirstElement, 30)

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close('cancel')
        return
      }
      if (e.key === 'Tab') {
        trapFocus(modalCardRef.current, e)
      }
    }

    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [state, close])

  const isOpen = Boolean(state)
  const { rendered, visible } = usePresenceTransition(isOpen, 240)
  const lastStateRef = useRef(state)
  if (state) lastStateRef.current = state

  const activeState = state ?? lastStateRef.current
  if (!rendered || !activeState) return null

  const isClose = activeState.action === 'close'

  return (
    <div
      className={`fixed inset-0 z-[100] flex items-center justify-center ${
        visible ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      aria-describedby="confirm-modal-desc"
    >
      {/* 毛玻璃遮罩 */}
      <div
        className={`ui-modal-backdrop absolute inset-0 bg-black/35 backdrop-blur-sm ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={() => close('cancel')}
      />
      {/* Mac 风格弹窗卡片 */}
      <div
        ref={modalCardRef}
        data-state={visible ? 'open' : 'closed'}
        className={`ui-modal-card relative w-[360px] rounded-2xl border border-bd-strong bg-surface-1 p-5 shadow-2xl ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="flex flex-col items-center gap-3 text-center">
          {/* 标题图标 */}
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-full ${
              isClose ? 'bg-danger-bg text-danger' : 'bg-warning-bg text-warning'
            }`}
          >
            {isClose ? (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            )}
          </div>
          <div>
            <div id="confirm-modal-title" className="text-base font-semibold text-text-1">
              {isClose ? '关闭应用？' : '最小化窗口？'}
            </div>
            <p id="confirm-modal-desc" className="mt-1.5 text-xs leading-relaxed text-text-3">
              应用有正在进行的下载/上传任务。
              <br />
              {windowCloseAction === 'taskbar'
                ? '最小化到任务栏可让任务在后台继续，取消下载并退出将中止全部任务。'
                : '最小化到托盘可让任务在后台继续，取消下载并退出将中止全部任务。'}
            </p>
          </div>
        </div>

        {/* 按钮区：Mac 风格 — 主按钮填充，次按钮描边 */}
        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => close(windowCloseAction === 'taskbar' ? 'taskbar' : 'minimize')}
            className="h-9 rounded-lg bg-accent text-sm font-medium text-white transition-all hover:brightness-110 active:scale-[0.98]"
          >
            {windowCloseAction === 'taskbar' ? '最小化到任务栏' : '最小化到托盘'}
          </button>
          <button
            type="button"
            onClick={() => close('save_quit')}
            className="h-9 rounded-lg border border-bd text-sm font-medium text-text-1 hover:bg-surface-3"
          >
            保存任务并退出
          </button>
          <button
            type="button"
            onClick={() => close('quit')}
            className="h-9 rounded-lg bg-danger text-sm font-medium text-white transition-all hover:brightness-110 active:scale-[0.98]"
          >
            取消下载并退出
          </button>
          <button
            type="button"
            onClick={() => close('cancel')}
            className="h-9 rounded-lg border border-bd bg-transparent text-sm font-medium text-text-2 transition-all hover:bg-surface-3 active:scale-[0.98]"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  )
}
