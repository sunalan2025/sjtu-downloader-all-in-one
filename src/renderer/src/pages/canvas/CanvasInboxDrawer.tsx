import { useCallback, useEffect, useState } from 'react'
import { CANVAS_BASE_URL, type CanvasInboxConversation } from '@shared/types'
import { formatDate } from '@shared/utils'
import { Spinner } from '../../components/Spinner'
import { Segmented } from '../../components/Segmented'

type InboxScope = 'inbox' | 'unread' | 'starred'

interface CanvasInboxDrawerProps {
  open: boolean
  onClose: () => void
  onUnreadCountChange?: (count: number) => void
  onNotify?: (message: string, type?: 'error' | 'info' | 'success') => void
}

export function CanvasInboxDrawer({
  open,
  onClose,
  onUnreadCountChange,
  onNotify
}: CanvasInboxDrawerProps) {
  const [scope, setScope] = useState<InboxScope>('inbox')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conversations, setConversations] = useState<CanvasInboxConversation[]>([])
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [detailById, setDetailById] = useState<Record<number, CanvasInboxConversation>>({})
  const [loadingDetailId, setLoadingDetailId] = useState<number | null>(null)

  const toggleExpandConversation = useCallback(
    async (convId: number) => {
      if (expandedId === convId) {
        setExpandedId(null)
        return
      }
      setExpandedId(convId)
      if (detailById[convId] || !window.api?.canvas?.getConversation) return
      setLoadingDetailId(convId)
      try {
        const res = await window.api.canvas.getConversation(convId)
        if (res.ok && res.conversation) {
          setDetailById(prev => ({ ...prev, [convId]: res.conversation! }))
        }
      } catch {
        /* fallback to lastMessage */
      } finally {
        setLoadingDetailId(prev => (prev === convId ? null : prev))
      }
    },
    [expandedId, detailById]
  )

  const loadInbox = useCallback(
    async (nextScope: InboxScope, forceRefresh = false) => {
      if (!window.api?.canvas?.listInbox) return
      setLoading(true)
      setError(null)
      try {
        const res = await window.api.canvas.listInbox({ scope: nextScope, limit: 30, forceRefresh })
        if (!res.ok) {
          setError(res.error || '读取课程消息失败')
          return
        }
        setConversations(res.conversations || [])
        if (nextScope === 'inbox' || nextScope === 'unread') {
          onUnreadCountChange?.(res.unreadCount || 0)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取课程消息失败')
      } finally {
        setLoading(false)
      }
    },
    [onUnreadCountChange]
  )

  useEffect(() => {
    if (!open) return
    void loadInbox(scope)
  }, [open, scope, loadInbox])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const openCanvasInboxWeb = async (): Promise<void> => {
    try {
      const res = await window.api.openExternal(`${CANVAS_BASE_URL}/conversations`)
      if (res && !res.ok) {
        onNotify?.(res.error || '无法打开 Canvas 站内信页面', 'error')
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : '无法打开 Canvas 站内信页面', 'error')
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex justify-end bg-black/35 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="课程消息"
    >
      <div
        className="flex h-full w-full max-w-md flex-col border-l border-bd bg-surface-1 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-bd px-4 py-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-text-1 truncate">课程消息</h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadInbox(scope, true)}
              className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-xs font-medium text-text-2 hover:text-text-1 disabled:opacity-50 cursor-pointer"
            >
              {loading ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              onClick={() => void openCanvasInboxWeb()}
              className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-xs font-medium text-text-2 hover:text-text-1 cursor-pointer"
            >
              网页端查看
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭课程消息"
              className="rounded-lg p-1.5 text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between border-b border-bd bg-surface-2/40 px-4 py-2 shrink-0">
          <Segmented<InboxScope>
            size="sm"
            value={scope}
            onChange={setScope}
            options={[
              { key: 'inbox', label: '全部消息' },
              { key: 'unread', label: '未读' },
              { key: 'starred', label: '星标' }
            ]}
          />
          <span className="text-2xs text-text-3">共 {conversations.length} 条</span>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {loading && conversations.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-text-3 gap-2">
              <Spinner size={22} />
              <span className="text-xs">正在加载课程消息…</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-warning-ring bg-warning-bg px-3.5 py-3 text-xs text-warning">
              {error}
            </div>
          ) : conversations.length === 0 ? (
            <div className="py-16 text-center text-xs text-text-3">
              {scope === 'unread' ? '当前没有未读课程消息' : '暂无课程消息记录'}
            </div>
          ) : (
            conversations.map(item => {
              const isExpanded = expandedId === item.id
              const detail = detailById[item.id]
              const threadMessages = detail?.messages || []
              return (
                <div
                  key={item.id}
                  onClick={() => void toggleExpandConversation(item.id)}
                  className={`rounded-xl border p-3 space-y-1.5 transition-colors cursor-pointer ${
                    item.workflowState === 'unread'
                      ? 'border-accent/35 bg-accent/5 hover:border-accent/55'
                      : 'border-bd bg-surface-2/50 hover:border-bd-strong'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {item.workflowState === 'unread' && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-accent" title="未读" />
                      )}
                      <span className="text-xs font-semibold text-text-1 truncate" title={item.subject}>
                        {item.subject}
                      </span>
                    </div>
                    <span className="shrink-0 text-2xs text-text-3 tabular-nums">
                      {item.lastMessageAt ? formatDate(item.lastMessageAt, { includeTime: true }) : ''}
                    </span>
                  </div>
                  {(item.contextName || item.participants.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-text-3">
                      {item.contextName && (
                        <span className="rounded bg-surface-1 px-1.5 py-0.5 border border-bd truncate max-w-[200px]">
                          {item.contextName}
                        </span>
                      )}
                      {item.participants.length > 0 && (
                        <span className="truncate max-w-[180px]">{item.participants.slice(0, 3).join('、')}</span>
                      )}
                      {item.messageCount > 1 && <span>· {item.messageCount} 条往来</span>}
                    </div>
                  )}
                  {isExpanded ? (
                    <div className="pt-1.5 border-t border-bd space-y-2">
                      {loadingDetailId === item.id ? (
                        <div className="flex items-center gap-1.5 py-2 text-2xs text-text-3">
                          <Spinner size={12} />
                          <span>正在展开完整消息…</span>
                        </div>
                      ) : threadMessages.length > 0 ? (
                        threadMessages.map(msg => (
                          <div
                            key={msg.id}
                            className="rounded-lg bg-surface-1/80 border border-bd px-2.5 py-2 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2 text-3xs text-text-3">
                              <span className="font-medium text-text-2">{msg.authorName || '发件人'}</span>
                              <span>{msg.createdAt ? formatDate(msg.createdAt, { includeTime: true }) : ''}</span>
                            </div>
                            <p className="text-xs leading-relaxed text-text-1 whitespace-pre-wrap break-words select-text">
                              {msg.body}
                            </p>
                          </div>
                        ))
                      ) : (
                        <p className="text-xs leading-relaxed text-text-2 whitespace-pre-wrap break-words select-text">
                          {item.lastMessage || '（暂无正文内容）'}
                        </p>
                      )}
                    </div>
                  ) : (
                    item.lastMessage && (
                      <p className="text-xs leading-relaxed text-text-2 whitespace-pre-wrap break-words line-clamp-3">
                        {item.lastMessage}
                      </p>
                    )
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
