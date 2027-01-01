import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pickPreferredLiveModel } from '@shared/utils'
import { useAppStore } from '../../../store/app'
import { Segmented } from '../../../components/Segmented'
import { DropdownSelect, type DropdownOption } from '../../../components/widgets'
import { Button, Dialog } from '../../../components/ui'
import type {
  AiProviderPreset,
  AiUsageSummary,
  McpAccessMode,
  QoderQuotaPool,
  QoderQuotaSnapshot,
  QoderServiceStatus
} from '@shared/types'

function formatCredits(n: number | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '0'
  return Number.isInteger(n)
    ? n.toLocaleString('zh-CN')
    : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

function maskLocalKey(key: string): string {
  if (!key) return ''
  if (key.length <= 14) return '••••••••••••'
  return `${key.slice(0, 12)}••••••${key.slice(-4)}`
}

const pickInitialModelFromLive = pickPreferredLiveModel

const POOL_BAR_COLORS: Record<string, { bar: string; dot: string }> = {
  user: { bar: 'bg-accent', dot: 'bg-accent' },
  org: { bar: 'bg-emerald-500', dot: 'bg-emerald-500' },
  addon: { bar: 'bg-amber-500', dot: 'bg-amber-500' }
}

function getPoolStyle(id: string): { bar: string; dot: string } {
  return POOL_BAR_COLORS[id] || { bar: 'bg-sky-500', dot: 'bg-sky-500' }
}

export function AiSection() {
  const aiProviderPreset = useAppStore(s => s.aiProviderPreset)
  const aiEndpointUrl = useAppStore(s => s.aiEndpointUrl)
  const aiModel = useAppStore(s => s.aiModel)
  const aiSummaryStyle = useAppStore(s => s.aiSummaryStyle)
  const aiCustomSystemPrompt = useAppStore(s => s.aiCustomSystemPrompt)
  const setAiConfig = useAppStore(s => s.setAiConfig)

  const [qoderStatus, setQoderStatus] = useState<QoderServiceStatus | null>(null)
  const [qoderQuota, setQoderQuota] = useState<QoderQuotaSnapshot | null>(null)
  const [qoderModels, setQoderModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [loadingQuota, setLoadingQuota] = useState(false)
  const [authorizingQoder, setAuthorizingQoder] = useState(false)
  const [togglingService, setTogglingService] = useState(false)
  const [rotatingKey, setRotatingKey] = useState(false)
  const [showLocalKey, setShowLocalKey] = useState(false)
  const [copiedTag, setCopiedTag] = useState<string | null>(null)

  const [customKeyInput, setCustomKeyInput] = useState('')
  const [hasSavedCustomKey, setHasSavedCustomKey] = useState(false)
  const [showClearCustomKeyModal, setShowClearCustomKeyModal] = useState(false)
  const [savingCustomKey, setSavingCustomKey] = useState(false)

  const [testingAi, setTestingAi] = useState(false)
  const [togglingMcp, setTogglingMcp] = useState(false)
  const [switchingMcpMode, setSwitchingMcpMode] = useState(false)
  const [showMcpFullConfirmModal, setShowMcpFullConfirmModal] = useState(false)
  const [usageSummary, setUsageSummary] = useState<AiUsageSummary | null>(null)
  const [loadingUsage, setLoadingUsage] = useState(false)
  const [aiStatusMsg, setAiStatusMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refreshUsageSummary = useCallback(async () => {
    if (!window.api?.ai?.usageSummary) return
    setLoadingUsage(true)
    try {
      const summary = await window.api.ai.usageSummary()
      setUsageSummary(summary)
    } catch {
      /* ignore */
    } finally {
      setLoadingUsage(false)
    }
  }, [])

  useEffect(() => {
    void refreshUsageSummary()
  }, [refreshUsageSummary])

  const handleToggleMcp = useCallback(async () => {
    if (!window.api?.ai?.qoderSetMcpEnabled || togglingMcp) return
    setTogglingMcp(true)
    try {
      const next = await window.api.ai.qoderSetMcpEnabled(!qoderStatus?.mcpEnabled)
      setQoderStatus(next)
      setAiStatusMsg({
        ok: true,
        text: next.mcpEnabled
          ? next.mcpMode === 'full'
            ? '已开放本机工具接口 (MCP · 全功能模式)'
            : '已开放本机工具接口 (MCP · 仅查询模式)'
          : '已关闭本机 MCP 工具接口'
      })
    } catch (err) {
      setAiStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '切换本机 MCP 接口失败，请重试'
      })
    } finally {
      setTogglingMcp(false)
    }
  }, [qoderStatus?.mcpEnabled, togglingMcp])

  const applyMcpMode = useCallback(
    async (mode: McpAccessMode) => {
      if (!window.api?.ai?.qoderSetMcpMode || switchingMcpMode) return
      setSwitchingMcpMode(true)
      try {
        const next = await window.api.ai.qoderSetMcpMode(mode)
        setQoderStatus(next)
        setAiStatusMsg({
          ok: true,
          text:
            mode === 'full'
              ? '已切换为全功能模式：本机持有密钥的客户端可直接发起下载、导出与管理操作'
              : '已切换为仅查询模式：仅开放只读查询接口'
        })
      } catch (err) {
        setAiStatusMsg({
          ok: false,
          text: err instanceof Error ? err.message : '切换 MCP 权限档位失败，请重试'
        })
      } finally {
        setSwitchingMcpMode(false)
      }
    },
    [switchingMcpMode]
  )

  const handleSelectMcpMode = useCallback(
    (nextMode: McpAccessMode) => {
      const currentMode: McpAccessMode = qoderStatus?.mcpMode === 'full' ? 'full' : 'readonly'
      if (nextMode === currentMode || switchingMcpMode) return
      if (nextMode === 'full') {
        setShowMcpFullConfirmModal(true)
        return
      }
      void applyMcpMode('readonly')
    },
    [qoderStatus?.mcpMode, switchingMcpMode, applyMcpMode]
  )

  const flashCopied = useCallback((tag: string, text: string) => {
    if (!text) return
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setAiStatusMsg({ ok: false, text: '复制失败，请手动复制' })
      return
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedTag(tag)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopiedTag(null), 1600)
      },
      () => {
        setAiStatusMsg({ ok: false, text: '复制失败，请手动复制' })
      }
    )
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const syncLiveModelsAndQuota = useCallback(async () => {
    if (!window.api?.ai?.qoderModels || !window.api?.ai?.qoderQuota) return
    setLoadingModels(true)
    setLoadingQuota(true)
    try {
      const [modelsRes, quotaRes] = await Promise.all([
        window.api.ai.qoderModels(),
        window.api.ai.qoderQuota()
      ])
      if (modelsRes.ok) {
        setQoderModels(modelsRes.models)
        if (modelsRes.models.length > 0) {
          const current = useAppStore.getState().aiModel
          const next = pickInitialModelFromLive(modelsRes.models, current)
          if (next && next !== current) {
            setAiConfig({ aiModel: next })
          }
        }
      } else {
        setQoderModels([])
      }
      setQoderQuota(quotaRes)
      if (window.api?.ai?.qoderStatus) {
        const nextStatus = await window.api.ai.qoderStatus()
        setQoderStatus(nextStatus)
      }
    } finally {
      setLoadingModels(false)
      setLoadingQuota(false)
    }
  }, [setAiConfig])

  const loadQoderState = useCallback(async () => {
    if (!window.api?.ai?.qoderStatus) return
    try {
      const status = await window.api.ai.qoderStatus()
      setQoderStatus(status)
      if (status.enabled && status.authorized) {
        await syncLiveModelsAndQuota()
      } else {
        setQoderModels([])
        setQoderQuota(null)
      }
    } catch {
      /* ignore transient ipc errors */
    }
  }, [syncLiveModelsAndQuota])

  useEffect(() => {
    let mounted = true
    const runKeyStatus = (): void => {
      window.api?.ai?.getKeyStatus?.(aiEndpointUrl)
        .then(r => {
          if (!mounted) return
          setHasSavedCustomKey(Boolean(r?.hasKey))
          if (aiProviderPreset === 'custom') {
            if (r?.originMismatch) {
              setAiStatusMsg({
                ok: false,
                text: '接口地址已切换，请重新输入并保存新地址对应的调用密钥'
              })
            } else {
              setAiStatusMsg(prev =>
                prev?.text === '接口地址已切换，请重新输入并保存新地址对应的调用密钥' ? null : prev
              )
            }
          }
        })
        .catch(() => undefined)
    }
    if (aiProviderPreset === 'qoder') {
      runKeyStatus()
      void loadQoderState()
      return () => {
        mounted = false
      }
    }
    const debounceId = setTimeout(runKeyStatus, 300)
    return () => {
      mounted = false
      clearTimeout(debounceId)
    }
  }, [aiProviderPreset, aiEndpointUrl, loadQoderState])

  useEffect(() => {
    if (aiProviderPreset !== 'qoder' || !qoderStatus?.authorizing) return
    let mounted = true
    const timer = setInterval(() => {
      void window.api?.ai?.qoderStatus?.()
        .then(next => {
          if (!mounted || !next) return
          setQoderStatus(next)
          if (!next.authorizing && next.enabled && next.authorized) {
            void syncLiveModelsAndQuota()
          }
        })
        .catch(() => undefined)
    }, 1500)
    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [aiProviderPreset, qoderStatus?.authorizing, syncLiveModelsAndQuota])

  const handleAuthorizeQoder = async (): Promise<void> => {
    if (!window.api?.ai?.qoderAuthorize) return
    setAuthorizingQoder(true)
    setAiStatusMsg(null)
    try {
      const res = await window.api.ai.qoderAuthorize()
      if (res.ok) {
        if (res.status) setQoderStatus(res.status)
        if (res.quota) setQoderQuota(res.quota)
        if (res.models) {
          setQoderModels(res.models)
          const next = pickInitialModelFromLive(res.models, useAppStore.getState().aiModel)
          if (next) setAiConfig({ aiModel: next })
        }
        setAiStatusMsg({ ok: true, text: res.message || '已关联交大账号并开启服务' })
      } else {
        setAiStatusMsg({
          ok: false,
          text: res.error || (res.canceled ? '已取消授权' : '授权未完成，请重试')
        })
      }
    } catch (err) {
      setAiStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '授权未完成，请重试'
      })
    } finally {
      setAuthorizingQoder(false)
    }
  }

  const handleToggleQoderService = async (): Promise<void> => {
    if (!window.api?.ai?.qoderSetEnabled) return
    const nextEnabled = !(qoderStatus?.enabled ?? true)
    setTogglingService(true)
    setAiStatusMsg(null)
    try {
      const nextStatus = await window.api.ai.qoderSetEnabled(nextEnabled)
      setQoderStatus(nextStatus)
      if (!nextEnabled) {
        setQoderModels([])
        setQoderQuota(null)
        setAiStatusMsg({ ok: true, text: '已关闭交大 AI 服务与本机接口端口' })
      } else if (nextStatus.authorized) {
        await syncLiveModelsAndQuota()
        setAiStatusMsg({ ok: true, text: `已开启交大 AI 服务（${nextStatus.apiBaseUrl}）` })
      } else {
        await handleAuthorizeQoder()
      }
    } catch (err) {
      setAiStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '切换交大 AI 服务状态失败，请重试'
      })
    } finally {
      setTogglingService(false)
    }
  }

  const handleLogoutQoder = async (): Promise<void> => {
    if (!window.api?.ai?.qoderLogout) return
    setAiStatusMsg(null)
    try {
      const res = await window.api.ai.qoderLogout()
      if (res.ok) {
        setQoderQuota(null)
        setQoderModels([])
        const next = await window.api.ai.qoderStatus()
        setQoderStatus(next)
        setAiStatusMsg({ ok: true, text: '已退出交大 Qoder 授权并停止本地服务' })
      } else {
        setAiStatusMsg({ ok: false, text: res.error || '退出授权失败' })
      }
    } catch (err) {
      setAiStatusMsg({ ok: false, text: err instanceof Error ? err.message : '退出授权失败' })
    }
  }

  const handleRotateLocalKey = async (): Promise<void> => {
    if (!window.api?.ai?.qoderRotateKey) return
    setRotatingKey(true)
    setAiStatusMsg(null)
    try {
      const res = await window.api.ai.qoderRotateKey()
      if (res.ok) {
        if (res.status) setQoderStatus(res.status)
        setAiStatusMsg({ ok: true, text: '已更换新的本机调用密钥，旧密钥已立即失效' })
      } else {
        setAiStatusMsg({ ok: false, text: res.error || '重置密钥失败' })
      }
    } catch (err) {
      setAiStatusMsg({ ok: false, text: err instanceof Error ? err.message : '重置密钥失败' })
    } finally {
      setRotatingKey(false)
    }
  }

  const submitCustomApiKey = useCallback(async (apiKey: string): Promise<boolean> => {
    if (!window.api?.ai?.saveApiKey) return false
    setSavingCustomKey(true)
    try {
      const r = await window.api.ai.saveApiKey({
        apiKey,
        endpointUrl: aiEndpointUrl
      })
      if (r.ok) {
        const st = await window.api.ai.getKeyStatus(aiEndpointUrl)
        setHasSavedCustomKey(st.hasKey)
        setCustomKeyInput('')
        setAiStatusMsg({ ok: true, text: st.hasKey ? '调用密钥已加密保存' : '已清除保存的密钥' })
        return true
      }
      setAiStatusMsg({ ok: false, text: r.error || '保存失败' })
      return false
    } catch (err) {
      setAiStatusMsg({ ok: false, text: err instanceof Error ? err.message : '保存失败' })
      return false
    } finally {
      setSavingCustomKey(false)
    }
  }, [aiEndpointUrl])

  const handleSaveCustomApiKey = useCallback(async (): Promise<void> => {
    if (!window.api?.ai?.saveApiKey || savingCustomKey) return
    if (!customKeyInput.trim()) {
      if (!hasSavedCustomKey) return
      setShowClearCustomKeyModal(true)
      return
    }
    await submitCustomApiKey(customKeyInput)
  }, [customKeyInput, hasSavedCustomKey, savingCustomKey, submitCustomApiKey])

  const handleTestConnection = async (): Promise<void> => {
    if (!window.api?.ai?.testConnection) return
    setTestingAi(true)
    setAiStatusMsg(null)
    try {
      const r = await window.api.ai.testConnection({
        provider: aiProviderPreset,
        endpointUrl: aiEndpointUrl,
        model: aiProviderPreset === 'qoder' ? (selectedLiveModel || aiModel) : aiModel,
        apiKey: aiProviderPreset === 'custom' ? (customKeyInput.trim() || undefined) : undefined
      })
      setAiStatusMsg(
        r.ok
          ? { ok: true, text: `连接正常（响应耗时 ${r.latencyMs ?? 0} ms）` }
          : { ok: false, text: r.error || '连接失败' }
      )
      if (r.ok && aiProviderPreset === 'qoder') {
        void syncLiveModelsAndQuota()
      }
    } catch (err) {
      setAiStatusMsg({ ok: false, text: err instanceof Error ? err.message : '连接失败' })
    } finally {
      setTestingAi(false)
    }
  }

  // 构建合并后的所有有效额度池及分段进度比例
  const quotaPools: QoderQuotaPool[] = useMemo(() => {
    if (qoderQuota?.pools && qoderQuota.pools.length > 0) return qoderQuota.pools
    const fallback: QoderQuotaPool[] = []
    if (qoderQuota?.userQuota && (qoderQuota.userQuota.total > 0 || qoderQuota.userQuota.remaining > 0)) {
      fallback.push({
        id: 'user',
        label: '个人月度额度',
        total: qoderQuota.userQuota.total,
        used: qoderQuota.userQuota.used,
        remaining: qoderQuota.userQuota.remaining,
        available: true,
        unit: qoderQuota.userQuota.unit
      })
    }
    const orgPkg = qoderQuota?.orgResourcePackage
    if (orgPkg && (orgPkg.available || orgPkg.remaining > 0)) {
      fallback.push({
        id: 'org',
        label: '学校组织资源包',
        total: orgPkg.total,
        used: orgPkg.used,
        remaining: orgPkg.remaining,
        uncapped: true,
        available: Boolean(orgPkg.available),
        unit: orgPkg.unit
      })
    }
    if (qoderQuota?.addOnQuota && (qoderQuota.addOnQuota.total > 0 || qoderQuota.addOnQuota.remaining > 0)) {
      fallback.push({
        id: 'addon',
        label: '加购 / 赠送额度',
        total: qoderQuota.addOnQuota.total,
        used: qoderQuota.addOnQuota.used,
        remaining: qoderQuota.addOnQuota.remaining,
        available: true,
        unit: qoderQuota.addOnQuota.unit
      })
    }
    return fallback
  }, [qoderQuota])

  const activePools = quotaPools.filter(p => p.available)
  const totalRemaining = activePools.reduce((sum, p) => sum + p.remaining, 0)
  const totalCapacity = activePools.reduce((sum, p) => sum + Math.max(p.total, p.remaining), 0)
  const cappedPools = activePools.filter(p => !p.uncapped && p.total > 0)
  const cappedRemaining = cappedPools.reduce((sum, p) => sum + p.remaining, 0)
  const cappedCapacity = cappedPools.reduce((sum, p) => sum + p.total, 0)
  const totalRemainingPct =
    cappedCapacity > 0 ? Math.min(100, Math.round((cappedRemaining / cappedCapacity) * 100)) : null

  const serviceEnabled = qoderStatus?.enabled ?? true
  const isAuthorizing = authorizingQoder || Boolean(qoderStatus?.authorizing)
  const selectedLiveModel = qoderModels.includes(aiModel) ? aiModel : (qoderModels[0] || '')
  const modelOptions: DropdownOption<string>[] = useMemo(
    () => qoderModels.map(m => ({ value: m, label: m })),
    [qoderModels]
  )

  return (
    <section className="space-y-6">
      <div className="divide-y divide-bd">
        {/* 服务方式切换（对齐常规偏好行规范） */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5">
          <div className="space-y-1 max-w-md">
            <div className="text-sm font-medium text-text-1">AI 服务方式</div>
            <div className="text-xs text-text-3">
              默认接入交大合作 Qoder 服务，也可切换为任意自备 OpenAI 兼容接口
            </div>
          </div>
          <div className="shrink-0">
            <Segmented
              size="md"
              value={aiProviderPreset}
              onChange={v => {
                setAiStatusMsg(null)
                setAiConfig({ aiProviderPreset: v as AiProviderPreset })
              }}
              options={[
                { key: 'qoder', label: '交大 Qoder 服务' },
                { key: 'custom', label: '自定义接口' }
              ]}
            />
          </div>
        </div>

        {aiProviderPreset === 'qoder' ? (
          <div className="py-5 space-y-5">
            {/* 主卡：账号状态、总开关与统一合并额度条（对齐 AccountSection 云盘卡片） */}
            <div className="rounded-2xl border border-bd bg-surface-2/60 p-4 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-block h-2 w-2 rounded-full ${
                        qoderStatus?.running
                          ? 'bg-success'
                          : isAuthorizing
                            ? 'bg-amber-500 animate-pulse'
                            : 'bg-surface-4'
                      }`}
                    />
                    <span className="text-sm font-bold text-text-1">
                      {qoderQuota?.orgName || '交大 Qoder 服务'}
                    </span>
                    {qoderQuota?.plan && (
                      <span className="rounded-md bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent">
                        {qoderQuota.plan}
                      </span>
                    )}
                    <span className="rounded-md bg-surface-3 px-2 py-0.5 text-2xs font-medium text-text-2">
                      {qoderStatus?.running
                        ? '服务运行中'
                        : isAuthorizing
                          ? '正在授权…'
                          : !serviceEnabled
                            ? '已关闭'
                            : qoderStatus?.authorized
                              ? '已关联交大账号'
                              : '未关联交大账号'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs font-medium text-text-2">开启交大 AI 服务</span>
                  <button
                    type="button"
                    role="switch"
                    aria-label="开启交大 AI 服务"
                    aria-checked={serviceEnabled}
                    disabled={togglingService || isAuthorizing}
                    onClick={() => void handleToggleQoderService()}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 disabled:opacity-50 ${
                      serviceEnabled ? 'bg-accent' : 'bg-surface-4'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-150 mt-0.5 ml-0.5 ${
                        serviceEnabled ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {qoderStatus && !qoderStatus.binaryAvailable && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                  <span>当前系统安装包暂未内置交大 AI 运行组件，可切换「自定义接口」使用。</span>
                  <button
                    type="button"
                    onClick={() => setAiConfig({ aiProviderPreset: 'custom' })}
                    className="shrink-0 rounded-lg border border-amber-500/40 bg-surface-1 px-2.5 py-1 text-2xs font-semibold hover:bg-surface-2 cursor-pointer"
                  >
                    切换自定义接口
                  </button>
                </div>
              )}

              {serviceEnabled && qoderStatus?.binaryAvailable !== false && !qoderStatus?.authorized && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-bd">
                  <div className="text-xs text-text-2">
                    关联交大账号后即可使用免费 AI 额度，并开启本机兼容端口供其他软件调用。
                  </div>
                  <button
                    type="button"
                    disabled={isAuthorizing}
                    onClick={() => void handleAuthorizeQoder()}
                    className="shrink-0 rounded-xl bg-accent px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-accent-light disabled:opacity-50 cursor-pointer"
                  >
                    {isAuthorizing ? '正在授权…' : '授权交大账号'}
                  </button>
                </div>
              )}

              {/* 统一合并后的多额度池进度条与明细 */}
              {serviceEnabled && qoderStatus?.authorized && (
                <div className="space-y-3 pt-3 border-t border-bd">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text-2">可用总额度</span>
                      {quotaPools.length > 0 ? (
                        <span className="font-mono font-bold text-text-1">
                          {formatCredits(totalRemaining)} 点
                        </span>
                      ) : (
                        <span className="text-text-3">
                          {loadingQuota ? '正在读取…' : '待首次使用后同步'}
                        </span>
                      )}
                      {qoderQuota?.nextResetLabel && (
                        <span className="rounded-md bg-surface-1 border border-bd px-2 py-0.5 text-2xs text-text-3">
                          {qoderQuota.nextResetLabel}重置
                          {typeof qoderQuota.nextResetDays === 'number'
                            ? qoderQuota.nextResetDays === 0
                              ? ' · 今天'
                              : ` · 还剩 ${qoderQuota.nextResetDays} 天`
                            : ''}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-2xs">
                      <button
                        type="button"
                        disabled={loadingQuota || loadingModels}
                        onClick={() => void syncLiveModelsAndQuota()}
                        className="font-medium text-accent hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        {loadingQuota ? '刷新中…' : '刷新'}
                      </button>
                      <button
                        type="button"
                        disabled={isAuthorizing}
                        onClick={() => void handleAuthorizeQoder()}
                        className="text-text-3 hover:text-text-1 disabled:opacity-50 cursor-pointer"
                      >
                        检测并修复授权
                      </button>
                      <button
                        type="button"
                        disabled={isAuthorizing}
                        onClick={() => void handleLogoutQoder()}
                        className="text-text-3 hover:text-danger disabled:opacity-50 cursor-pointer"
                      >
                        退出授权
                      </button>
                    </div>
                  </div>

                  {quotaPools.length > 0 ? (
                    <>
                      {/* 合并分段进度条 */}
                      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-3">
                        {activePools.map(pool => {
                          const widthPct =
                            totalCapacity > 0 && pool.remaining > 0
                              ? Math.max(2, (pool.remaining / totalCapacity) * 100)
                              : 0
                          if (widthPct <= 0) return null
                          const style = getPoolStyle(pool.id)
                          return (
                            <div
                              key={pool.id}
                              title={`${pool.label}：剩余 ${formatCredits(pool.remaining)} 点`}
                              className={`h-full transition-all duration-500 ${style.bar}`}
                              style={{ width: `${widthPct}%` }}
                            />
                          )
                        })}
                      </div>

                      {/* 各额度池统一图例明细 */}
                      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 text-2xs">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
                          {quotaPools.map(pool => {
                            const style = getPoolStyle(pool.id)
                            return (
                              <div key={pool.id} className="inline-flex items-center gap-1.5 text-text-2">
                                <span className={`h-2 w-2 rounded-full ${pool.available ? style.dot : 'bg-surface-4'}`} />
                                <span>{pool.label}</span>
                                <span className="font-mono font-semibold text-text-1">
                                  {pool.uncapped
                                    ? `剩余 ${formatCredits(pool.remaining)}`
                                    : `${formatCredits(pool.remaining)} / ${formatCredits(pool.total)}`}
                                </span>
                                {!pool.available && (
                                  <span className="text-text-4">(未启用)</span>
                                )}
                              </div>
                            )
                          })}
                        </div>
                        {totalRemainingPct !== null && (
                          <span className="font-mono text-text-3">
                            合计剩余 {totalRemainingPct}%
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="text-2xs text-text-3">
                      {loadingQuota ? (
                        '正在查询交大账户各额度池…'
                      ) : qoderQuota?.error ? (
                        <span className="text-amber-600 dark:text-amber-400">
                          额度同步提示：{qoderQuota.error}
                        </span>
                      ) : (
                        '服务已就绪，首次调用 AI 总结或对话后将自动同步各额度池详情。'
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 模型选择行（标准主题下拉框 + 快捷操作） */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-1">课堂总结模型</span>
                  {qoderModels.length > 0 && (
                    <span className="rounded-md bg-surface-2 px-2 py-0.5 text-2xs text-text-3">
                      实时共 {qoderModels.length} 个
                    </span>
                  )}
                </div>
                <div className="text-xs text-text-3">
                  公式较多时推荐选用 Max / Plus 模型
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <DropdownSelect<string>
                  value={selectedLiveModel}
                  options={modelOptions}
                  onChange={val => setAiConfig({ aiModel: val })}
                  disabled={loadingModels || qoderModels.length === 0}
                  title="选择课堂总结模型"
                  placeholder={
                    loadingModels
                      ? '正在实时获取模型…'
                      : !serviceEnabled
                        ? '请先开启交大 AI 服务'
                        : !qoderStatus?.authorized
                          ? '请先授权交大账号'
                          : '暂未获取到模型'
                  }
                  align="left"
                  buttonClassName="min-w-[210px] font-mono"
                  menuClassName="font-mono"
                />
                <button
                  type="button"
                  disabled={!selectedLiveModel}
                  onClick={() => flashCopied('model', selectedLiveModel)}
                  className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 disabled:opacity-50 cursor-pointer"
                >
                  {copiedTag === 'model' ? '已复制' : '复制模型名'}
                </button>
                <button
                  type="button"
                  disabled={loadingModels || !serviceEnabled || !qoderStatus?.authorized}
                  onClick={() => void syncLiveModelsAndQuota()}
                  className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 disabled:opacity-50 cursor-pointer"
                >
                  {loadingModels ? '刷新中…' : '刷新'}
                </button>
                <button
                  type="button"
                  disabled={testingAi || !serviceEnabled || !qoderStatus?.authorized || qoderModels.length === 0}
                  onClick={() => void handleTestConnection()}
                  className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-accent-light disabled:opacity-50 cursor-pointer"
                >
                  {testingAi ? '测试中…' : '测试连接'}
                </button>
              </div>
            </div>

            {/* 应用内课堂 AI 总结使用入口指引 */}
            <div className="rounded-2xl border border-bd bg-surface-2/60 p-4 shadow-2xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-text-1">在课程中如何使用 AI 课堂总结</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => useAppStore.getState().setActiveTab('audited')}
                    className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:border-accent/40 hover:text-accent transition-colors cursor-pointer"
                  >
                    前往旁听课程 ›
                  </button>
                  <button
                    type="button"
                    onClick={() => useAppStore.getState().setActiveTab('canvas')}
                    className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:border-accent/40 hover:text-accent transition-colors cursor-pointer"
                  >
                    前往 Canvas ›
                  </button>
                </div>
              </div>
              <p className="text-xs text-text-3">
                在 Canvas 或旁听讲次中点击「预览与 AI 总结」即可进入课堂对话。
              </p>
            </div>

            {/* 本机接口卡片（供 Cursor / Claude Code / Codex / Chatbox 等本机其他软件调用） */}
            <div className="rounded-2xl border border-bd bg-surface-2/60 p-4 shadow-2xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-text-1">供本机其他软件调用</span>
                  <span className="rounded-md bg-surface-3 px-2 py-0.5 text-2xs text-text-3">
                    仅限本机访问
                  </span>
                </div>
                {qoderStatus?.running && (
                  <span className="font-mono text-2xs font-medium text-success">
                    端口 {qoderStatus.port} 运行中
                  </span>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-xs text-text-3 leading-relaxed">
                  开启交大 AI 服务后，本机网关同时兼容主流编程助手与 AI 客户端，可直接使用以下 3 种协议格式（支持
                  <code className="mx-1 rounded bg-surface-3 px-1 py-0.5 font-mono text-[11px] text-text-2">Bearer</code>
                  或
                  <code className="mx-1 rounded bg-surface-3 px-1 py-0.5 font-mono text-[11px] text-text-2">x-api-key</code>
                  鉴权）：
                </p>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 rounded-lg border border-bd bg-surface-1 px-2 py-0.5 text-text-2">
                    <span className="font-semibold text-text-1">OpenAI 对话接口</span>
                    <span className="font-mono text-text-3">/v1/chat/completions</span>
                    <span className="text-text-3">· Cursor / Cherry Studio / Chatbox</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-lg border border-bd bg-surface-1 px-2 py-0.5 text-text-2">
                    <span className="font-semibold text-text-1">OpenAI Responses</span>
                    <span className="font-mono text-text-3">/v1/responses</span>
                    <span className="text-text-3">· Codex CLI</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-lg border border-bd bg-surface-1 px-2 py-0.5 text-text-2">
                    <span className="font-semibold text-text-1">Anthropic Messages</span>
                    <span className="font-mono text-text-3">/v1/messages</span>
                    <span className="text-text-3">· Claude Code</span>
                  </span>
                </div>
              </div>

              {qoderStatus?.running && qoderStatus.apiKey ? (
                <div className="space-y-2.5 pt-1">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <span className="w-36 shrink-0 text-xs text-text-3">OpenAI / Codex 地址</span>
                    <code className="flex-1 min-w-0 truncate rounded-xl border border-bd bg-surface-1 px-3 py-1.5 font-mono text-xs text-text-1 select-all">
                      {qoderStatus.apiBaseUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => flashCopied('url', qoderStatus.apiBaseUrl)}
                      className="shrink-0 rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                    >
                      {copiedTag === 'url' ? '已复制' : '复制'}
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <span className="w-36 shrink-0 text-xs text-text-3">Claude Code / Anthropic 地址</span>
                    <code className="flex-1 min-w-0 truncate rounded-xl border border-bd bg-surface-1 px-3 py-1.5 font-mono text-xs text-text-1 select-all">
                      {qoderStatus.baseUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => flashCopied('anthropicUrl', qoderStatus.baseUrl)}
                      className="shrink-0 rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                    >
                      {copiedTag === 'anthropicUrl' ? '已复制' : '复制'}
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <span className="w-36 shrink-0 text-xs text-text-3">调用密钥</span>
                    <code className="flex-1 min-w-0 truncate rounded-xl border border-bd bg-surface-1 px-3 py-1.5 font-mono text-xs text-text-1">
                      {showLocalKey ? qoderStatus.apiKey : maskLocalKey(qoderStatus.apiKey)}
                    </code>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowLocalKey(v => !v)}
                        className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-2 hover:text-text-1 cursor-pointer"
                      >
                        {showLocalKey ? '隐藏' : '显示'}
                      </button>
                      <button
                        type="button"
                        onClick={() => flashCopied('key', qoderStatus.apiKey)}
                        className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                      >
                        {copiedTag === 'key' ? '已复制' : '复制'}
                      </button>
                      <button
                        type="button"
                        disabled={rotatingKey}
                        onClick={() => void handleRotateLocalKey()}
                        className="rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-2 hover:text-text-1 disabled:opacity-50 cursor-pointer"
                      >
                        {rotatingKey ? '重置中…' : '重置密钥'}
                      </button>
                    </div>
                  </div>

                  {/* 默认关闭的本机 MCP 开关、权限档位与接入地址 */}
                  <div className="pt-2.5 mt-2 border-t border-bd space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-text-1">开放本机工具接口 (MCP)</div>
                        <div className="text-2xs text-text-3">
                          供本机其他 AI 客户端调用课程、日程、云盘与下载能力，可在下方选择权限范围。
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-label="开放本机工具接口 (MCP)"
                        aria-checked={Boolean(qoderStatus.mcpEnabled)}
                        disabled={togglingMcp}
                        onClick={() => void handleToggleMcp()}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 disabled:opacity-50 ${
                          qoderStatus.mcpEnabled ? 'bg-accent' : 'bg-surface-4'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-150 mt-0.5 ml-0.5 ${
                            qoderStatus.mcpEnabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {qoderStatus.mcpEnabled && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <span className="w-36 shrink-0 text-xs text-text-3">接口权限范围</span>
                        <div className="flex items-center gap-2.5 flex-1 justify-between sm:justify-start">
                          <Segmented<McpAccessMode>
                            value={qoderStatus.mcpMode === 'full' ? 'full' : 'readonly'}
                            onChange={handleSelectMcpMode}
                            options={[
                              { key: 'readonly', label: '仅查询（默认）' },
                              { key: 'full', label: '全功能' }
                            ]}
                          />
                        </div>
                      </div>
                    )}

                    {qoderStatus.mcpEnabled && qoderStatus.mcpUrl && (
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        <span className="w-36 shrink-0 text-xs text-text-3">MCP 地址 (JSON-RPC)</span>
                        <code className="flex-1 min-w-0 truncate rounded-xl border border-bd bg-surface-1 px-3 py-1.5 font-mono text-xs text-text-1 select-all">
                          {qoderStatus.mcpUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => flashCopied('mcpUrl', qoderStatus.mcpUrl || '')}
                          className="shrink-0 rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                        >
                          {copiedTag === 'mcpUrl' ? '已复制' : '复制'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-bd bg-surface-1/60 px-4 py-3 text-xs text-text-3">
                  {!serviceEnabled
                    ? '打开「开启交大 AI 服务」后自动开放本机端口并显示接口地址与密钥'
                    : '完成交大账号授权后将自动开启本机接口（默认端口 10081）'}
                </div>
              )}
            </div>

            {aiStatusMsg && (
              <div className={`text-xs ${aiStatusMsg.ok ? 'text-success' : 'text-danger'}`}>
                {aiStatusMsg.text}
              </div>
            )}
          </div>
        ) : (
          /* 自定义 OpenAI 兼容接口 */
          <div className="py-5">
            <div className="rounded-2xl border border-bd bg-surface-2/60 p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-text-1">自定义 OpenAI 兼容接口</span>
                {hasSavedCustomKey && (
                  <span className="rounded-md bg-success-bg px-2 py-0.5 text-2xs font-semibold text-success">
                    密钥已加密保存
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="block text-2xs font-medium text-text-3">接口地址</span>
                  <input
                    type="text"
                    value={aiEndpointUrl}
                    onChange={e => setAiConfig({ aiEndpointUrl: e.target.value })}
                    placeholder="https://api.example.com/v1"
                    className="w-full px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="block text-2xs font-medium text-text-3">模型名称</span>
                  <input
                    type="text"
                    value={aiModel}
                    onChange={e => setAiConfig({ aiModel: e.target.value })}
                    placeholder="输入模型名称"
                    className="w-full px-3 py-1.5 font-mono text-xs"
                  />
                </label>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                <label className="flex-1 space-y-1 text-xs">
                  <span className="block text-2xs font-medium text-text-3">调用密钥</span>
                  <input
                    type="password"
                    value={customKeyInput}
                    onChange={e => setCustomKeyInput(e.target.value)}
                    placeholder={hasSavedCustomKey ? '已加密保存（输入新密钥可覆盖更新）' : '输入 API Key…'}
                    className="w-full px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <button
                  type="button"
                  disabled={savingCustomKey}
                  onClick={() => void handleSaveCustomApiKey()}
                  className="rounded-xl border border-bd bg-surface-1 px-3.5 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 disabled:opacity-50 cursor-pointer"
                >
                  {customKeyInput.trim() ? '保存密钥' : hasSavedCustomKey ? '清空密钥' : '保存密钥'}
                </button>
                <button
                  type="button"
                  disabled={testingAi}
                  onClick={() => void handleTestConnection()}
                  className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-light disabled:opacity-50 cursor-pointer"
                >
                  {testingAi ? '测试中…' : '测试连接'}
                </button>
              </div>

              {aiStatusMsg && (
                <div className={`text-xs ${aiStatusMsg.ok ? 'text-success' : 'text-danger'}`}>
                  {aiStatusMsg.text}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 课堂总结风格与自定义系统提示词（交大 Qoder 与自定义接口共用） */}
        <div className="pt-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="text-sm font-medium text-text-1">课堂总结风格</div>
            <div className="shrink-0">
              <Segmented
                size="md"
                value={aiSummaryStyle}
                onChange={v => setAiConfig({ aiSummaryStyle: v as import('@shared/types').AiSummaryStyle })}
                options={[
                  { key: 'study_guide', label: '复习讲义（推荐）' },
                  { key: 'detailed', label: '详尽笔记' },
                  { key: 'exam_cram', label: '考前速览' }
                ]}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-text-2" htmlFor="ai-custom-system-prompt">
                自定义系统提示词（可选，留空使用默认模板）
              </label>
              {aiCustomSystemPrompt.trim() && (
                <button
                  type="button"
                  onClick={() => setAiConfig({ aiCustomSystemPrompt: '' })}
                  className="text-2xs text-text-3 hover:text-accent cursor-pointer"
                >
                  恢复默认
                </button>
              )}
            </div>
            <textarea
              id="ai-custom-system-prompt"
              rows={3}
              value={aiCustomSystemPrompt}
              onChange={e => setAiConfig({ aiCustomSystemPrompt: e.target.value })}
              placeholder="例如：请用中英双语对照整理专业术语，并在最后附 3 道自测思考题…"
              className="w-full rounded-xl border border-bd bg-surface-1 px-3 py-2 text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent resize-y"
            />
          </div>
        </div>

        {/* 全局 AI 用量统计（汇总主页 AI 助手、讲次对话与批量总结） */}
        <div className="pt-5">
          <div className="rounded-2xl border border-bd bg-surface-2/60 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-text-1">AI 用量统计</span>
              <div className="flex items-center gap-2 text-2xs">
                <button
                  type="button"
                  disabled={loadingUsage}
                  onClick={() => void refreshUsageSummary()}
                  className="text-text-3 hover:text-text-1 cursor-pointer disabled:opacity-50"
                >
                  {loadingUsage ? '刷新中…' : '刷新'}
                </button>
                {usageSummary && usageSummary.totalCalls > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await window.api?.ai?.usageClear?.()
                        await refreshUsageSummary()
                      } catch (err) {
                        setAiStatusMsg({ ok: false, text: err instanceof Error ? err.message : '清空统计失败' })
                      }
                    }}
                    className="text-text-3 hover:text-danger cursor-pointer"
                  >
                    清空统计
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[
                { label: '今日消耗', value: `${formatCredits(usageSummary?.todayTokens ?? 0)}` },
                { label: '近 7 天', value: `${formatCredits(usageSummary?.last7DaysTokens ?? 0)}` },
                { label: '累计 Token', value: `${formatCredits(usageSummary?.totalTokens ?? 0)}` },
                { label: '调用次数', value: `${usageSummary?.totalCalls ?? 0} 次` }
              ].map(card => (
                <div
                  key={card.label}
                  className="rounded-xl border border-bd bg-surface-1 px-3 py-2 space-y-0.5"
                >
                  <div className="text-2xs text-text-3">{card.label}</div>
                  <div className="font-mono text-sm font-semibold text-text-1">{card.value}</div>
                </div>
              ))}
            </div>

            {usageSummary && usageSummary.byModel.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {usageSummary.byModel.slice(0, 6).map(item => (
                  <span
                    key={item.model}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs text-text-2"
                  >
                    <span className="font-mono text-text-1">{item.model}</span>
                    <span className="font-mono text-text-3">
                      {formatCredits(item.totalTokens)} ({item.calls}次)
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showMcpFullConfirmModal && (
        <Dialog
          title="切换为全功能模式"
          busy={switchingMcpMode}
          onClose={() => {
            if (!switchingMcpMode) setShowMcpFullConfirmModal(false)
          }}
          actions={
            <>
              <Button
                disabled={switchingMcpMode}
                onClick={() => setShowMcpFullConfirmModal(false)}
              >
                取消
              </Button>
              <Button
                variant="primary"
                disabled={switchingMcpMode}
                onClick={async () => {
                  await applyMcpMode('full')
                  setShowMcpFullConfirmModal(false)
                }}
              >
                确认开启
              </Button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-text-2">
            开启后，本机持有调用密钥的外部软件可直接发起下载、导出文件、管理云盘与日程待办，无需逐次确认。文件删除仍仅移入回收站，密码与登录凭据不会暴露。
          </p>
        </Dialog>
      )}

      {showClearCustomKeyModal && (
        <Dialog
          title="清除已保存的调用密钥"
          busy={savingCustomKey}
          onClose={() => {
            if (!savingCustomKey) setShowClearCustomKeyModal(false)
          }}
          actions={
            <>
              <Button
                disabled={savingCustomKey}
                onClick={() => setShowClearCustomKeyModal(false)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                disabled={savingCustomKey}
                onClick={async () => {
                  const ok = await submitCustomApiKey('')
                  if (ok) setShowClearCustomKeyModal(false)
                }}
              >
                确认清除
              </Button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-text-2">
            输入框为空，确认后将清除当前已保存的自定义调用密钥。
          </p>
        </Dialog>
      )}
    </section>
  )
}
