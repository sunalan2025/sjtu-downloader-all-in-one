import type React from 'react'
import { useEffect, useId, useRef } from 'react'
import {
  SJTU_CALENDAR_ATTRIBUTION,
  resolveCalendarMonthArtwork
} from '../calendar-artwork'

export interface CalendarArtworkModalProps {
  open: boolean
  month: number
  year?: number
  onChangeMonth: (nextMonth: number) => void
  onClose: () => void
}

/**
 * 本月画卷弹窗：
 * 基于原生 `<dialog>` + `showModal()` + `closedby="any"`（含旧内核指针落点兜底），
 * 完整呈现 3:5 竖幅交大校园手绘插画与月度四季短诗，并支持左右翻阅 1 至 12 月。
 */
export function CalendarArtworkModal({
  open,
  month,
  year,
  onChangeMonth,
  onClose
}: CalendarArtworkModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const artwork = resolveCalendarMonthArtwork(month)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal()
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
    if (supportsClosedBy) return

    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }

    let pressedOutside = false
    const onPointerDown = (e: PointerEvent): void => {
      pressedOutside = isOutside(e)
    }
    const onPointerUp = (e: PointerEvent): void => {
      if (pressedOutside && isOutside(e)) {
        dialog.close()
      }
      pressedOutside = false
    }

    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onChangeMonth(month <= 1 ? 12 : month - 1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onChangeMonth(month >= 12 ? 1 : month + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, month, onChangeMonth])

  if (!open) return null

  const prevMonth = artwork.month <= 1 ? 12 : artwork.month - 1
  const nextMonth = artwork.month >= 12 ? 1 : artwork.month + 1

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = ''
        }
        onClose()
      }}
      className="cal-artwork-dialog m-auto w-[min(92vw,740px)]"
    >
      <div
        className="grid grid-cols-1 sm:grid-cols-[272px_1fr] overflow-hidden rounded-xl border border-bd bg-surface-1 text-text-1 shadow-2xl"
        style={{ '--cal-ambient-rgb': artwork.ambientRgb } as React.CSSProperties}
      >
        <div className="relative bg-surface-2 aspect-[5/8] sm:aspect-auto sm:min-h-[436px] overflow-hidden">
          <img
            src={artwork.src}
            alt={`${artwork.chineseMonth} · ${artwork.landmark}`}
            decoding="async"
            className="h-full w-full object-cover"
          />
        </div>

        <div className="flex flex-col justify-between gap-6 p-6">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-[11px] font-medium tracking-[0.14em] text-text-3 uppercase">
                  交大四季画卷{year ? ` · ${year}` : ''}
                </div>
                <h1 id={titleId} className="flex items-baseline gap-2.5 text-text-1">
                  <span className="cal-serif-display text-4xl font-normal leading-none tracking-tight tabular-nums">
                    {artwork.monthPadded}
                  </span>
                  <span className="cal-serif-display text-base font-normal text-text-2">
                    {artwork.englishName}
                  </span>
                  <span className="text-sm font-medium text-text-2">{artwork.chineseMonth}</span>
                </h1>
              </div>

              <button
                type="button"
                onClick={() => dialogRef.current?.close()}
                aria-label="关闭本月画卷"
                title="关闭 (Esc)"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="inline-flex items-center gap-2 rounded-lg bg-surface-2/80 px-2.5 py-1 text-xs font-medium text-text-2">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: `rgb(${artwork.ambientRgb})` }}
              />
              <span>{artwork.landmark}</span>
            </div>

            <div className="h-px w-10 bg-bd-strong" aria-hidden="true" />

            <div
              key={`modal-poem-${artwork.month}`}
              className="cal-poem-calligraphy space-y-2 text-[17px] leading-relaxed text-text-1"
              style={
                {
                  '--cal-brush-step': '34ms',
                  '--cal-brush-dur': '340ms'
                } as React.CSSProperties
              }
            >
              {artwork.fullPoem.map((line, lineIdx) => {
                const charOffset = artwork.fullPoem
                  .slice(0, lineIdx)
                  .reduce((sum, prev) => sum + Array.from(prev).length + 2, 0)
                return (
                  <p key={line} aria-label={line} className="m-0">
                    {Array.from(line).map((ch, idx) => (
                      <span
                        key={`${idx}-${ch}`}
                        aria-hidden="true"
                        className="cal-brush-char"
                        style={{ '--char-index': charOffset + idx } as React.CSSProperties}
                      >
                        {ch === ' ' ? '\u00A0' : ch}
                      </span>
                    ))}
                  </p>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-bd pt-4">
            <span className="text-[11px] text-text-3">{SJTU_CALENDAR_ATTRIBUTION}</span>

            <div className="inline-flex items-center gap-1 select-none">
              <button
                type="button"
                onClick={() => onChangeMonth(prevMonth)}
                aria-label="上一月画卷"
                title="上一月 (←)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-bd bg-surface-1 text-text-2 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
              <span className="px-2 text-xs font-mono text-text-3 tabular-nums">
                {artwork.monthPadded} / 12
              </span>
              <button
                type="button"
                onClick={() => onChangeMonth(nextMonth)}
                aria-label="下一月画卷"
                title="下一月 (→)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-bd bg-surface-1 text-text-2 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  )
}
