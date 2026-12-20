import type React from 'react'
import { useRef, useState } from 'react'
import { useClickOutside } from '../../../hooks/useClickOutside'
import { useAppStore } from '../../../store/app'
import { getTodayLocalDateKey } from '../calendar-utils'
import { TodoDuePicker } from './TodoDuePicker'

/** 日程页面右下角 AI 图标正上方的圆形「+」快速添加浮钮与弹窗 */
export function QuickAddTodoFab() {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [courseName, setCourseName] = useState('')
  const [dueAt, setDueAt] = useState(() => `${getTodayLocalDateKey()}T23:59`)
  const addManualTodo = useAppStore(s => s.addManualTodo)
  const wrapRef = useRef<HTMLDivElement>(null)

  useClickOutside(wrapRef, () => setOpen(false), {
    enabled: open,
    onEscape: () => setOpen(false)
  })

  const handleToggle = (): void => {
    setOpen(prev => {
      const next = !prev
      if (next && !dueAt) {
        setDueAt(`${getTodayLocalDateKey()}T23:59`)
      }
      return next
    })
  }

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!title.trim()) return
    addManualTodo(
      title.trim(),
      dueAt.trim() || `${getTodayLocalDateKey()}T23:59`,
      courseName.trim() || undefined
    )
    setTitle('')
    setCourseName('')
    setDueAt(`${getTodayLocalDateKey()}T23:59`)
    setOpen(false)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('app:toast', {
          detail: { message: '已添加到日历与待办', type: 'success' }
        })
      )
    }
  }

  return (
    <div ref={wrapRef}>
      <button
        type="button"
        onClick={handleToggle}
        aria-label="添加日程与待办"
        aria-expanded={open}
        title="添加日程与待办"
        className={`fixed bottom-[84px] right-6 z-[45] flex h-12 w-12 items-center justify-center rounded-full border shadow-lg transition-all duration-200 hover:scale-105 active:scale-95 cursor-pointer ${
          open
            ? 'border-accent bg-accent text-white'
            : 'border-bd-strong bg-surface-1 text-text-1 hover:border-accent hover:text-accent'
        }`}
      >
        <svg viewBox="0 0 24 24" className={`h-5 w-5 transition-transform duration-200 ${open ? 'rotate-45' : ''}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="新建日程与待办"
          className="fixed bottom-[144px] right-6 z-50 w-[min(92vw,360px)] rounded-2xl border border-bd-strong bg-surface-1 p-4 shadow-2xl space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-text-1">新建日程与待办</h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭新建弹窗"
              className="rounded-lg p-1 text-xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-2.5">
            <input
              type="text"
              autoFocus
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="输入待办事项、备忘或个人日程..."
              className="w-full px-3 py-2 text-sm text-text-1 placeholder:text-text-4"
            />
            <input
              type="text"
              value={courseName}
              onChange={e => setCourseName(e.target.value)}
              placeholder="关联课程或标签（可选）"
              className="w-full px-3 py-1.5 text-xs text-text-2 placeholder:text-text-4"
            />
            <div className="flex items-center justify-between gap-2 pt-1">
              <TodoDuePicker
                value={dueAt}
                contextDateKey={getTodayLocalDateKey()}
                onChange={setDueAt}
              />
              <button
                type="submit"
                disabled={!title.trim()}
                className="rounded-xl bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                添加
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
