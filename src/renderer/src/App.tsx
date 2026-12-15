import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore, type Stage } from './store/app'
import { TitleBar, applyTheme } from './components/TitleBar'
import { WindowConfirmModal } from './components/WindowConfirmModal'
import { SetupWizardModal } from './components/SetupWizardModal'
import pkg from '../../../package.json'
import { Welcome } from './pages/Welcome'
import { Login } from './pages/Login'
import { CanvasBrowser } from './pages/CanvasBrowser'
import {
  useDownloadProgressSubscription,
  useGlobalDownloadCompletion,
  useTodoDeadlineNotifier
} from './hooks/useSharedBrowserHooks'
import { prefetchCanvasCourses, prefetchCnmoocCourses, prefetchCloudConnection } from './services/prefetch'
import type { ActiveTab } from '@shared/types'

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
  const setStage = useAppStore(s => s.setStage)
  const setAuth = useAppStore(s => s.setAuth)
  const setActiveTab = useAppStore(s => s.setActiveTab)

  const resetScanResults = useAppStore(s => s.resetScanResults)

  // 记忆上一次所浏览的课程 Tab，供传输中心与设置页一键返回
  const [previousCourseTab, setPreviousCourseTab] = useState<ActiveTab>('canvas')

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
      setAuth({ loggedIn: false })
      resetScanResults()
      useAppStore.getState().setCloudUserToken(null)
      useAppStore.getState().setCloudSpaceInfo(null)
      useAppStore.getState().setCloudConnStatus('idle')
      setStage('welcome')
    } catch { /* ignore */ }
  }, [setAuth, setStage, resetScanResults])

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
          const lastVersion = useAppStore.getState().lastSetupVersion
          const hasCompleted = useAppStore.getState().hasCompletedInitialSetup
          if (!hasCompleted || !lastVersion || lastVersion !== currentVersion) {
            useAppStore.getState().setShowSetupWizardModal(true)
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
            <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden flex flex-col">
              <Suspense fallback={<div className="flex-1 flex items-center justify-center text-text-3 text-xs animate-pulse">加载中…</div>}>
                {activeTab === 'library' && <ResourceLibrary />}
                {visitedTabs.has('audited') && (
                  <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'audited' ? 'flex' : 'hidden'}`}>
                    <AuditedCourses />
                  </div>
                )}
                {visitedTabs.has('canvas') && (
                  <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'canvas' ? 'flex' : 'hidden'}`}>
                    <CanvasBrowser />
                  </div>
                )}
                {visitedTabs.has('cnmooc') && (
                  <div className={`h-full min-h-0 min-w-0 w-full flex-col ${activeTab === 'cnmooc' ? 'flex' : 'hidden'}`}>
                    <CnmoocBrowser />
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
          </StagePane>
        )}
      </main>
      <WindowConfirmModal />
      <SetupWizardModal />
    </div>
  )
}
