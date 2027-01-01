import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore, type Stage } from './store/app'
import { TitleBar, applyTheme } from './components/TitleBar'
import { WindowConfirmModal } from './components/WindowConfirmModal'
import { SetupWizardModal } from './components/SetupWizardModal'
import { FeedbackModal } from './components/FeedbackModal'
import { CopilotSidebar } from './features/copilot/CopilotSidebar'
import { resolveStartupWizardTrigger } from '@shared/release-notes'
import pkg from '../../../package.json'
import { Welcome } from './pages/Welcome'
import { Login } from './pages/Login'
import { CanvasBrowser } from './pages/CanvasBrowser'
import {
  useDownloadProgressSubscription,
  useGlobalDownloadCompletion,
  useTodoDeadlineNotifier,
  resetScheduleRefreshThrottle
} from './hooks/useSharedBrowserHooks'
import { clearRestoredBatchActive } from './download/progress'
import {
  invalidatePrefetchSession,
  prefetchCanvasCourses,
  prefetchCnmoocCourses,
  prefetchCloudConnection
} from './services/prefetch'
import { Toast } from './components/Toast'
import { useToast } from './hooks/useToast'
import {
  createBreadcrumbDeduplicator,
  extractSafeClickBreadcrumb,
  reportUiBreadcrumb
} from './utils/ui-telemetry'
import type { ActiveTab } from '@shared/types'
import type { BackupSnapshot, BackupSource } from '@shared/backup'

const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })))
const TransferCenter = lazy(() => import('./pages/TransferCenter').then(m => ({ default: m.TransferCenter })))
const CloudPanExplorer = lazy(() => import('./pages/CloudPanExplorer').then(m => ({ default: m.CloudPanExplorer })))
const ScheduleBrowser = lazy(() => import('./pages/ScheduleBrowser').then(m => ({ default: m.ScheduleBrowser })))
const ResourceLibrary = lazy(() => import('./pages/ResourceLibrary').then(m => ({ default: m.ResourceLibrary })))
const AuditedCourses = lazy(() => import('./pages/AuditedCourses').then(m => ({ default: m.AuditedCourses })))
const CnmoocBrowser = lazy(() => import('./pages/CnmoocBrowser').then(m => ({ default: m.CnmoocBrowser })))

function StagePane({ stage, children }: { stage: Stage; children: React.ReactNode }) {
  return <div key={stage} className="animate-fadeIn absolute inset-0 flex flex-col">{children}</div>
}

export default function App() {
  const stage = useAppStore(s => s.stage)
  const theme = useAppStore(s => s.theme)
  const activeTab = useAppStore(s => s.activeTab)
  const feedbackModalOpen = useAppStore(s => s.feedbackModalOpen)
  const showSetupWizardModal = useAppStore(s => s.showSetupWizardModal)
  const setStage = useAppStore(s => s.setStage)
  const setAuth = useAppStore(s => s.setAuth)
  const setActiveTab = useAppStore(s => s.setActiveTab)

  const resetScanResults = useAppStore(s => s.resetScanResults)

  // 记忆上一次所浏览的课程 Tab，供传输中心与设置页一键返回
  const [previousCourseTab, setPreviousCourseTab] = useState<ActiveTab>('canvas')
  const [copilotOpen, setCopilotOpen] = useState(false)
  const { toast, showToast, hideToast } = useToast(3500)

  useEffect(() => {
    if (activeTab === 'canvas' || activeTab === 'audited' || activeTab === 'cnmooc' || activeTab === 'schedule') {
      setPreviousCourseTab(activeTab)
    }
  }, [activeTab])

  const handleSettingsClick = () => {
    if (activeTab === 'settings') {
      setActiveTab(previousCourseTab)
    } else {
      setActiveTab('settings')
    }
  }

  const handleTransferClick = () => {
    if (activeTab === 'transfer') {
      setActiveTab(previousCourseTab)
    } else {
      setActiveTab('transfer')
    }
  }

  // Subscribe to download progress once at App level
  useDownloadProgressSubscription()
  // [Bug Fix / 重载语义] 接管快照恢复批次的收尾（页面级 hook 在重载后不会收尾）
  useGlobalDownloadCompletion()
  // 临期 DDL 与考试桌面提醒调度
  useTodoDeadlineNotifier(stage === 'browser')

  const handleLogout = useCallback(async () => {
    try {
      await window.api.auth.logout()
      invalidatePrefetchSession()
      resetScheduleRefreshThrottle()
      const st = useAppStore.getState()
      clearRestoredBatchActive()
      setAuth({ loggedIn: false })
      resetScanResults({ clearDownloads: true })
      st.resetCanvasScanResults()
      st.resetCnmoocScanResults()
      st.setCloudUserToken(null)
      st.setCloudSpaceInfo(null)
      st.setCloudConnStatus('idle')
      useAppStore.setState({
        scheduleEventsCache: [],
        scheduleSnapshot: null,
        manualTodos: [],
        todoCompletedIds: {},
        journalByDate: {},
        lastJournalCloudSyncAt: undefined,
        plannerHydrated: false,
        selectedScheduleDate: null,
        notifiedTodoKeys: {},
        librarySearchEntries: []
      })
      setStage('welcome')
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : String(err)
      showToast(msg, 'error')
    }
  }, [setAuth, setStage, resetScanResults, showToast])

  useEffect(() => {
    const onError = (ev: ErrorEvent): void => {
      void window.api?.feedback
        ?.reportRendererLog?.({
          level: 'error',
          scope: 'renderer',
          message: ev.error?.stack || ev.message || '未知前端运行时异常'
        })
        .catch(() => undefined)
    }
    const onRejection = (ev: PromiseRejectionEvent): void => {
      const reason = ev.reason instanceof Error ? ev.reason.stack || ev.reason.message : String(ev.reason)
      void window.api?.feedback
        ?.reportRendererLog?.({
          level: 'error',
          scope: 'renderer',
          message: `UnhandledRejection: ${reason}`
        })
        .catch(() => undefined)
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)

    const shouldEmit = createBreadcrumbDeduplicator(250)
    const onGlobalClick = (ev: MouseEvent): void => {
      const target = ev.target as HTMLElement | null
      if (target?.tagName === 'SELECT') return
      const currentTab = useAppStore.getState().activeTab
      const msg = extractSafeClickBreadcrumb(ev.target, currentTab)
      if (msg && shouldEmit(msg)) {
        reportUiBreadcrumb('ui:click', msg)
      }
    }
    const onGlobalChange = (ev: Event): void => {
      const target = ev.target as HTMLElement | null
      if (!target || target.tagName !== 'SELECT') return
      const currentTab = useAppStore.getState().activeTab
      const msg = extractSafeClickBreadcrumb(target, currentTab)
      if (msg && shouldEmit(msg)) {
        reportUiBreadcrumb('ui:click', msg)
      }
    }
    window.addEventListener('click', onGlobalClick, true)
    window.addEventListener('change', onGlobalChange, true)

    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      window.removeEventListener('click', onGlobalClick, true)
      window.removeEventListener('change', onGlobalChange, true)
    }
  }, [])

  const prevStageRef = useRef<Stage | null>(null)
  useEffect(() => {
    if (prevStageRef.current && prevStageRef.current !== stage) {
      reportUiBreadcrumb('ui:nav', `应用阶段切换: ${prevStageRef.current} -> ${stage}`)
    }
    prevStageRef.current = stage
  }, [stage])

  const prevTabRef = useRef<ActiveTab | null>(null)
  useEffect(() => {
    if (prevTabRef.current && prevTabRef.current !== activeTab) {
      reportUiBreadcrumb('ui:nav', `切换页面: ${prevTabRef.current} -> ${activeTab}`)
    }
    prevTabRef.current = activeTab
  }, [activeTab])

  const prevCopilotRef = useRef(false)
  useEffect(() => {
    if (prevCopilotRef.current !== copilotOpen) {
      reportUiBreadcrumb('ui:modal', copilotOpen ? '打开 AI 助手侧边栏' : '关闭 AI 助手侧边栏')
      prevCopilotRef.current = copilotOpen
    }
  }, [copilotOpen])

  useEffect(() => {
    const onOpenCopilot = (): void => setCopilotOpen(true)
    window.addEventListener('app:open-copilot', onOpenCopilot)
    return () => window.removeEventListener('app:open-copilot', onOpenCopilot)
  }, [])

  const prevFeedbackModalRef = useRef(false)
  useEffect(() => {
    if (prevFeedbackModalRef.current !== feedbackModalOpen) {
      reportUiBreadcrumb('ui:modal', feedbackModalOpen ? '打开反馈与建议弹窗' : '关闭反馈与建议弹窗')
      prevFeedbackModalRef.current = feedbackModalOpen
    }
  }, [feedbackModalOpen])

  const prevWizardRef = useRef(false)
  useEffect(() => {
    if (prevWizardRef.current !== showSetupWizardModal) {
      reportUiBreadcrumb('ui:modal', showSetupWizardModal ? '打开引导与版本更新弹窗' : '关闭引导与版本更新弹窗')
      prevWizardRef.current = showSetupWizardModal
    }
  }, [showSetupWizardModal])

  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (): void => applyTheme('system')
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [theme])

  useEffect(() => {
    if (!window.api?.auth?.onUpdated) return
    return window.api.auth.onUpdated(updated => {
      setAuth(updated)
    })
  }, [setAuth])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const a = await window.api.auth.status()
        if (cancelled) return
        setAuth(a)
        if (a.loggedIn) {
          const currentVersion = window.api?.version || pkg.version
          const state = useAppStore.getState()
          const trigger = resolveStartupWizardTrigger(state, currentVersion)
          if (trigger !== 'none') {
            state.setSetupWizardMode(trigger)
            state.setShowSetupWizardModal(true)
          }
          setStage('browser')
          const cloudToken = await window.api.cloudpan.getCachedToken()
          if (cloudToken) {
            useAppStore.getState().setCloudUserToken(cloudToken)
          }
        } else {
          useAppStore.getState().setCloudUserToken(null)
          useAppStore.getState().setCloudSpaceInfo(null)
          // 若本地保险库已有保存账号，直接跳过介绍页进入登录页触发自动登录直达主页
          let hasSavedCreds = false
          try {
            const creds = await window.api.credentials?.list()
            hasSavedCreds = Array.isArray(creds) && creds.length > 0
          } catch {
            hasSavedCreds = false
          }
          if (!cancelled) {
            setStage(hasSavedCreds || a.expired ? 'login' : 'welcome')
          }
        }
      } catch {
        if (!cancelled) setStage('welcome')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [setAuth, setStage])

  // 主进程个人待办与每日日记统一持久化同步（含一次性从历史 localStorage 无损迁移）
  useEffect(() => {
    const plannerApi = window.api?.planner
    if (!plannerApi) return
    let active = true
    void (async () => {
      try {
        const currentState = useAppStore.getState()
        const mig = await plannerApi.migrateFromRenderer({
          manualTodos: currentState.manualTodos,
          todoCompletedIds: currentState.todoCompletedIds
        })
        if (active && mig?.ok && mig.snapshot) {
          useAppStore.getState().applyPlannerSnapshot(mig.snapshot)
        }
      } catch {
        /* ignore */
      }
    })()
    const unsubscribe = plannerApi.onChanged?.(snapshot => {
      if (snapshot) useAppStore.getState().applyPlannerSnapshot(snapshot)
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [])

  // 全局资源库检索索引同步（无论当前停留在哪个栏目，Ctrl+K 随时可直搜已订阅课程与归档资源）
  useEffect(() => {
    const backupApi = window.api?.backup
    if (!backupApi?.snapshot) return
    const sourceLabels: Record<BackupSource, string> = { canvas: 'Canvas', cnmooc: 'CNMOOC', audited: '旁听' }
    let mounted = true
    const syncLibraryIndex = async () => {
      try {
        const snap: BackupSnapshot = await backupApi.snapshot('library')
        if (!mounted || !Array.isArray(snap?.subscriptions)) return
        const entries = snap.subscriptions.map(sub => {
          const courseResources = (snap.resources || []).filter(r => r.course.key === sub.course.key)
          return {
            key: sub.id,
            courseKey: sub.course.key,
            courseName: sub.course.name,
            platform: sourceLabels[sub.course.source] || sub.course.source,
            itemCount: courseResources.length,
            hasUpdates: courseResources.some(r => !sub.lastCheckedAt || r.lastSeenAt >= sub.lastCheckedAt),
            fileNames: courseResources.slice(0, 60).map(r => r.spec.fileName)
          }
        })
        useAppStore.getState().setLibrarySearchEntries(entries)
      } catch {
        /* ignore */
      }
    }
    void syncLibraryIndex()
    const unsub = backupApi.onChanged?.(() => {
      void syncLibraryIndex()
    })
    return () => {
      mounted = false
      unsub?.()
    }
  }, [])

  // 退出后重新登录（App 未卸载）时，若内存规划数据已清空则重新从主进程加载
  useEffect(() => {
    if (stage !== 'browser') return
    const plannerApi = window.api?.planner
    if (!plannerApi?.load || useAppStore.getState().plannerHydrated) return
    let active = true
    void plannerApi
      .load()
      .then(res => {
        if (active && res?.ok && res.snapshot) {
          useAppStore.getState().applyPlannerSnapshot(res.snapshot)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [stage])

  const prefetchedRef = useRef(false)
  useEffect(() => {
    if (stage !== 'browser') {
      prefetchedRef.current = false
      return
    }
    if (prefetchedRef.current) return
    prefetchedRef.current = true
    void Promise.allSettled([
      prefetchCanvasCourses(),
      prefetchCnmoocCourses(),
      prefetchCloudConnection()
    ])
  }, [stage])

  // 惰性挂载 + 页面状态常驻（Keep-Alive）：初次点击才实例化，挂载后常驻 DOM 移出渲染树，零重绘、零显存浪费、状态永不丢失
  const [visitedTabs, setVisitedTabs] = useState<Set<ActiveTab>>(() => new Set([activeTab]))

  useEffect(() => {
    setVisitedTabs(prev => {
      if (prev.has(activeTab)) return prev
      const next = new Set(prev)
      next.add(activeTab)
      return next
    })
  }, [activeTab])

  return (
    <div className="flex h-full min-h-0 min-w-0 w-full flex-col">
      <TitleBar
        onOpenSettings={handleSettingsClick}
        onOpenTransfer={handleTransferClick}
      />
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {stage === 'booting' && (
          <div className="flex flex-1 items-center justify-center bg-surface-1 text-xs text-text-3 select-none">
            <span className="animate-pulse">正在恢复登录状态…</span>
          </div>
        )}
        {stage === 'welcome' && (
          <StagePane stage="welcome">
            <Welcome />
          </StagePane>
        )}
        {stage === 'login' && (
          <StagePane stage="login">
            <Login />
          </StagePane>
        )}
        {stage === 'browser' && (
          <StagePane stage="browser">
            <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden flex flex-row">
              <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden flex flex-col">
                <Suspense fallback={<div className="flex-1 flex items-center justify-center text-text-3 text-xs animate-pulse">加载中…</div>}>
                  {activeTab === 'library' && <ResourceLibrary />}
                  {visitedTabs.has('audited') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'audited' ? 'flex' : 'hidden'}`}>
                      <AuditedCourses isActive={activeTab === 'audited'} />
                    </div>
                  )}
                  {visitedTabs.has('canvas') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'canvas' ? 'flex' : 'hidden'}`}>
                      <CanvasBrowser isActive={activeTab === 'canvas'} />
                    </div>
                  )}
                  {visitedTabs.has('cnmooc') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'cnmooc' ? 'flex' : 'hidden'}`}>
                      <CnmoocBrowser isActive={activeTab === 'cnmooc'} />
                    </div>
                  )}
                  {visitedTabs.has('schedule') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'schedule' ? 'flex' : 'hidden'}`}>
                      <ScheduleBrowser />
                    </div>
                  )}
                  {visitedTabs.has('transfer') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'transfer' ? 'flex' : 'hidden'}`}>
                      <TransferCenter isActive={activeTab === 'transfer'} />
                    </div>
                  )}
                  {visitedTabs.has('settings') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'settings' ? 'flex' : 'hidden'}`}>
                      <Settings onLogout={() => void handleLogout()} />
                    </div>
                  )}
                  {visitedTabs.has('cloudpan') && (
                    <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'cloudpan' ? 'flex' : 'hidden'}`}>
                      <CloudPanExplorer />
                    </div>
                  )}
                </Suspense>
              </div>
              <CopilotSidebar open={copilotOpen} onOpenChange={setCopilotOpen} />
            </div>
          </StagePane>
        )}
      </main>
      <WindowConfirmModal />
      <SetupWizardModal />
      <FeedbackModal />
      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}
