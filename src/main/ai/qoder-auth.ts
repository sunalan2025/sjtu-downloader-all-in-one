import { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import type { QoderAuthorizeResult } from '../../shared/types'
import { getAccountName } from '../auth'
import { sjtuSession } from '../session'
import {
  applyQoderPat,
  checkQoderPatCreationCooldown,
  ensureManagedQoderRunning,
  fetchQoderModels,
  fetchQoderQuota,
  getActiveQoderPat,
  getQoderServiceStatus,
  isCurrentQoderPatInvalid,
  isQoderAccountExplicitlyLoggedOut,
  isQoderServiceEnabled,
  isValidQoderPat,
  resolveActiveSjtuAccountKey,
  resolveQoderBinaryPath,
  setQoderAuthorizingGetter
} from './qoder-service'

const QODER_INTEGRATIONS_URL = 'https://qoder.cn/account/integrations'
const QODER_SIGNIN_HOST = 'qoder.cn'
const SILENT_TIMEOUT_MS = 35_000
const INTERACTIVE_TIMEOUT_MS = 180_000
const POLL_INTERVAL_MS = 1200
const PAT_REGEX = /\b(pt-[A-Za-z0-9_-]{12,})\b/

let inFlightAuth: Promise<QoderAuthorizeResult> | null = null
let bootstrapInFlight = false
let silentBootstrapAttemptedKey = ''

setQoderAuthorizingGetter(() => Boolean(inFlightAuth))

/** 构造交大企业登录邮箱（Qoder 后端仅校验 @sjtu.edu.cn 域名并路由至交大 OIDC） */
export function buildSjtuEnterpriseEmail(accountName?: string | null): string {
  const raw = (accountName || '').trim()
  if (raw && /^[A-Za-z0-9._-]+$/.test(raw)) {
    return `${raw.toLowerCase()}@sjtu.edu.cn`
  }
  return 'student@sjtu.edu.cn'
}

/** 计算个人访问令牌过期时间戳（当前 +364 天当日 23:59:59.999，安全落在 Qoder 1 年上限内） */
export function computeQoderPatExpiresAt(now = new Date()): number {
  const d = new Date(now.getTime())
  d.setDate(d.getDate() + 364)
  d.setHours(23, 59, 59, 999)
  return d.getTime()
}

/**
 * 构造稳定的本机专属令牌名称（绝不使用日期或时间戳，避免产生大量脚本特征命名）。
 * 同一台设备始终使用同一个自然名称，多台设备（如笔记本与台式机）自然区分互不覆盖。
 */
export function buildStableDeviceTokenName(
  platform: NodeJS.Platform = process.platform,
  host?: string
): string {
  const osTag = platform === 'win32' ? 'Win' : platform === 'darwin' ? 'Mac' : 'Linux'
  const rawHost = (host ?? hostname() ?? 'local').trim().toLowerCase() || 'local'
  const shortHash = createHash('sha256').update(`${platform}:${rawHost}`).digest('hex').slice(0, 4)
  return `SJTU-Course-Downloader-${osTag}-${shortHash}`
}

interface SignInStepOutcome {
  state: 'captcha' | 'clicked_sso' | 'clicked_submit' | 'switched_tab' | 'waiting' | 'unknown'
}

interface CreatePatOutcome {
  ok: boolean
  token?: string
  needManual?: boolean
  error?: string
}

/**
 * 打开软件或 jAccount 登录成功后自动调用：
 * 1. 若当前交大账号本地已有加密令牌，立即拉起本地网关并在后台预热同步额度；
 * 2. 若无令牌（且未主动退出授权）或已有令牌被上游返回 401 失效，错峰在后台静默完成交大 SSO 重签与额度同步（遇验证码则静默退让，绝不弹窗打扰）。
 */
export async function autoBootstrapQoderOnLogin(): Promise<void> {
  if (bootstrapInFlight) return
  if (!isQoderServiceEnabled()) return
  if (!resolveQoderBinaryPath()) return

  bootstrapInFlight = true
  try {
    const accountKey = resolveActiveSjtuAccountKey()
    const attemptKey = accountKey || '_default'
    let existingPat = await getActiveQoderPat()
    let needsSilentAcquire = !existingPat && !isQoderAccountExplicitlyLoggedOut(accountKey)

    if (existingPat) {
      const started = await ensureManagedQoderRunning()
      if (started.ok) {
        console.log('[qoder] 启动自动复用本地令牌并运行服务:', started.baseUrl)
        await fetchQoderQuota().catch(() => undefined)
        if (isCurrentQoderPatInvalid(existingPat)) {
          needsSilentAcquire = true
          existingPat = ''
        }
      }
    }

    if (
      needsSilentAcquire &&
      silentBootstrapAttemptedKey !== attemptKey &&
      checkQoderPatCreationCooldown(accountKey) === 0
    ) {
      silentBootstrapAttemptedKey = attemptKey
      // 错峰等待 2.5 秒，避免与主流程 Canvas / 课表 / 好大学 SSO 隐藏窗口同时争抢 jAccount
      await new Promise(r => setTimeout(r, 2500))
      if (!isQoderServiceEnabled()) return
      console.log('[qoder] 检测到 jAccount 已就绪，正在后台静默获取/修复 Qoder 授权与额度…')
      const res = await authorizeQoderWithJaccount({ showWindow: false, silentOnly: true })
      if (res.ok) {
        console.log('[qoder] 后台静默获取权限与额度成功')
      } else {
        console.log('[qoder] 后台静默获取未完成（可在 设置 → AI 服务 手动授权）:', res.error || '需人工验证')
      }
    }
  } catch (err) {
    console.warn('[qoder] 启动自动运行本地服务异常（不阻塞主流程）:', err)
  } finally {
    bootstrapInFlight = false
  }
}

/**
 * 交大账号 Qoder 授权与修复入口（严格防风控、防重复建令牌）：
 * 1. 先检查当前交大账号是否已有有效本地令牌；若本地与上游校验可用，直接复用返回（0 次访问 qoder.cn）；
 * 2. 若确实无令牌或旧令牌已失效，再检查 10 分钟创建冷却，防止短时间反复请求建令牌；
 * 3. 以温和的类人节奏完成企业登录与单条同名替换创建，遇验证码/风控在非静默模式立即弹窗由用户亲自完成，静默模式则安全退让。
 */
export async function authorizeQoderWithJaccount(opts?: {
  showWindow?: boolean
  silentOnly?: boolean
}): Promise<QoderAuthorizeResult> {
  if (inFlightAuth) return inFlightAuth

  inFlightAuth = runGuardedAuthorization(Boolean(opts?.showWindow), Boolean(opts?.silentOnly))
  try {
    return await inFlightAuth
  } finally {
    inFlightAuth = null
  }
}

async function runGuardedAuthorization(
  initialShow: boolean,
  silentOnly = false
): Promise<QoderAuthorizeResult> {
  const accountKey = resolveActiveSjtuAccountKey()

  // 1. 优先校验并复用当前账号已有本地令牌；不仅检查本地模型清单，还须验证上游未返回 401 失效
  const existingPat = await getActiveQoderPat()
  if (existingPat && !isCurrentQoderPatInvalid(existingPat)) {
    const started = await ensureManagedQoderRunning()
    if (started.ok) {
      const [modelsRes, quota, status] = await Promise.all([
        fetchQoderModels(),
        fetchQoderQuota(),
        getQoderServiceStatus()
      ])
      const tokenStillValid =
        modelsRes.ok &&
        modelsRes.models.length > 0 &&
        quota.ok &&
        !quota.error &&
        (!quota.pendingSync || (quota.pools?.length ?? 0) > 0) &&
        !isCurrentQoderPatInvalid(existingPat)
      if (tokenStillValid) {
        return {
          ok: true,
          message: '当前交大账号授权仍有效，已自动恢复服务（未重复创建凭证）',
          status,
          quota,
          models: modelsRes.models
        }
      }
      console.warn('[qoder-auth] 本地 Qoder 个人令牌上游校验未通过，将自动进入重新授权流程:', quota.error || modelsRes.error || 'unknown')
    }
  } else if (existingPat) {
    console.warn('[qoder-auth] 检测到本地 Qoder 个人令牌已失效，将直接重新授权替换')
  }

  // 2. 创建冷却防抖（10 分钟内禁止重复调用 Qoder 建令牌）
  const cooldownMs = checkQoderPatCreationCooldown(accountKey)
  if (cooldownMs > 0) {
    const waitMins = Math.max(1, Math.ceil(cooldownMs / 60_000))
    return {
      ok: false,
      error: `刚刚已更新过授权，为保障账号安全请于 ${waitMins} 分钟后再试`
    }
  }

  return runQoderAuthorizationFlow(initialShow, silentOnly)
}

async function runQoderAuthorizationFlow(
  initialShow: boolean,
  silentOnly = false
): Promise<QoderAuthorizeResult> {
  const session = sjtuSession()
  const email = buildSjtuEnterpriseEmail(getAccountName())

  const win = new BrowserWindow({
    show: initialShow,
    width: 1020,
    height: 740,
    title: '交大账号授权 Qoder',
    autoHideMenuBar: true,
    webPreferences: {
      session,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })

  let closedByUser = false
  let revealed = initialShow
  let deadline = Date.now() + (initialShow ? INTERACTIVE_TIMEOUT_MS : SILENT_TIMEOUT_MS)

  win.on('closed', () => {
    closedByUser = true
  })

  // [P2-18 安全加固] Qoder 授权窗共享 sjtuSession，严格限定导航域与弹窗拦截
  const isAllowedQoderAuthNav = (rawUrl: string): boolean => {
    try {
      const u = new URL(rawUrl)
      if (u.protocol !== 'https:') return false
      const h = u.hostname.toLowerCase()
      return (
        h === 'qoder.cn' ||
        h.endsWith('.qoder.cn') ||
        h === 'qoder.com' ||
        h.endsWith('.qoder.com') ||
        h === 'sjtu.edu.cn' ||
        h.endsWith('.sjtu.edu.cn') ||
        h.endsWith('.aliyun.com') ||
        h.endsWith('.alicdn.com') ||
        h.endsWith('.alibabacloud.com')
      )
    } catch {
      return false
    }
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, navUrl) => {
    if (!isAllowedQoderAuthNav(navUrl)) {
      event.preventDefault()
      console.warn('[qoder-auth] 拦截未授权导航目标:', navUrl)
    }
  })

  const revealForManual = (reason: string): boolean => {
    if (silentOnly) {
      console.log('[qoder-auth] 后台静默授权需人工交互，已安全退让:', reason)
      return false
    }
    if (win.isDestroyed()) return false
    if (!revealed) {
      revealed = true
      deadline = Math.max(deadline, Date.now() + INTERACTIVE_TIMEOUT_MS)
      console.log('[qoder-auth] 切换为可见窗口等待用户完成:', reason)
      win.show()
      win.focus()
    }
    return true
  }

  try {
    await win.loadURL(QODER_INTEGRATIONS_URL)

    let emailSubmitted = false
    let ssoClicked = false
    let signInEnteredAt = 0
    let integrationsEnteredAt = 0
    let lastMeCheckAt = 0
    let apiCreateAttempted = false
    let manualModalOpened = false
    let capturedToken = ''

    while (Date.now() < deadline) {
      if (closedByUser || win.isDestroyed()) {
        return { ok: false, canceled: true, error: '已取消交大 Qoder 授权' }
      }

      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
      if (closedByUser || win.isDestroyed()) {
        return { ok: false, canceled: true, error: '已取消交大 Qoder 授权' }
      }

      const currentUrl = win.webContents.getURL()
      let parsedCurrent: URL | null = null
      try {
        parsedCurrent = new URL(currentUrl)
      } catch {
        parsedCurrent = null
      }
      const currentHost = parsedCurrent?.hostname.toLowerCase() || ''
      const currentPath = parsedCurrent?.pathname.toLowerCase() || ''

      // 1. 若落到 jAccount 登录/扫码或安全验证页：非静默模式弹窗由用户完成，静默模式直接退让
      if (
        (currentHost === 'jaccount.sjtu.edu.cn' && currentPath.startsWith('/jaccount/jalogin')) ||
        currentPath.includes('/qrcode') ||
        currentHost.endsWith('.aliyun.com') ||
        currentPath.includes('captcha')
      ) {
        if (!revealForManual('jAccount 登录或安全验证')) {
          return { ok: false, manualRequired: true, error: '需登录或安全验证，请在设置页点击「授权交大账号」' }
        }
        continue
      }

      // 2. Qoder 登录页：精确校验主机与路径，避免宽松子串匹配（P2-18）
      if (
        parsedCurrent?.protocol === 'https:' &&
        currentHost === QODER_SIGNIN_HOST &&
        currentPath.startsWith('/users/sign-in')
      ) {
        if (!signInEnteredAt) {
          signInEnteredAt = Date.now()
          continue // 首次进入先自然停留一个周期再操作
        }

        if (!revealed && Date.now() - signInEnteredAt > 18_000) {
          if (!revealForManual('登录页停留超时')) {
            return { ok: false, manualRequired: true, error: '静默登录超时，请在设置页点击「授权交大账号」' }
          }
        }

        if (!revealed) {
          const step = await runSignInAutomationStep(win, email, emailSubmitted, ssoClicked)
          if (step.state === 'captcha') {
            if (!revealForManual('检测到安全验证弹窗')) {
              return { ok: false, manualRequired: true, error: '遇到安全验证，请在设置页点击「授权交大账号」' }
            }
          } else if (step.state === 'clicked_submit') {
            emailSubmitted = true
          } else if (step.state === 'clicked_sso') {
            ssoClicked = true
          }
        }
        continue
      }

      // 3. 已进入 /account/integrations：优先监听弹窗凭证，否则温和执行单条同名替换创建
      if (currentUrl.startsWith(QODER_INTEGRATIONS_URL)) {
        if (!integrationsEnteredAt) {
          integrationsEnteredAt = Date.now()
          continue
        }

        const visibleToken = await scanVisiblePatInModal(win)
        if (visibleToken && isValidQoderPat(visibleToken)) {
          capturedToken = visibleToken
          break
        }

        if (!apiCreateAttempted && Date.now() - lastMeCheckAt >= 2000) {
          lastMeCheckAt = Date.now()
          const isLoggedIn = await checkQoderMeAuthenticated(win)
          if (!isLoggedIn) continue

          apiCreateAttempted = true
          const created = await createPatViaAuthenticatedApi(win)
          if (created.ok && created.token && isValidQoderPat(created.token)) {
            capturedToken = created.token
            break
          }

          if (!revealForManual(created.error || '自动创建凭证受阻')) {
            return { ok: false, manualRequired: true, error: created.error || '自动创建凭证受阻' }
          }
          if (!manualModalOpened && !win.isDestroyed()) {
            manualModalOpened = true
            await win.loadURL(`${QODER_INTEGRATIONS_URL}?openModal=create-token`).catch(() => undefined)
          }
        }
      }
    }

    if (!capturedToken) {
      return {
        ok: false,
        manualRequired: true,
        error: '授权超时，请点击「授权交大账号」重试'
      }
    }

    const applied = await applyQoderPat(capturedToken)
    if (!applied.ok) {
      return {
        ok: false,
        error: applied.error || '已完成交大账号授权，但启动本地服务失败'
      }
    }

    const modelsRes = await fetchQoderModels()
    const [status, quota] = await Promise.all([getQoderServiceStatus(), fetchQoderQuota()])

    return {
      ok: true,
      message: quota.orgName ? `已关联 ${quota.orgName}，本地服务已启动` : '已完成交大 Qoder 授权并启动服务',
      status,
      quota,
      models: modelsRes.models
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (!win.isDestroyed()) {
      win.destroy()
    }
  }
}

async function runSignInAutomationStep(
  win: BrowserWindow,
  email: string,
  emailSubmitted: boolean,
  ssoClicked: boolean
): Promise<SignInStepOutcome> {
  try {
    const script = `(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const captchaEl = document.querySelector('#baxia-dialog-content, .baxia-dialog, .nc_wrapper, #aliyunCaptcha-window-popup, [id*="aliyunCaptcha"]');
      if (isVisible(captchaEl)) return { state: 'captcha' };

      const root = document.querySelector('[data-auth-form="true"]') || document.body;
      const buttons = Array.from(root.querySelectorAll('button'));

      const ssoBtn = buttons.find(b => isVisible(b) && !b.disabled && (b.textContent || '').includes('继续登录 SSO'));
      if (ssoBtn) {
        if (!${JSON.stringify(ssoClicked)}) {
          await wait(700);
          ssoBtn.click();
          return { state: 'clicked_sso' };
        }
        return { state: 'waiting' };
      }

      const emailInput = document.querySelector('#signin-cn-email_email') || document.querySelector('form#signin-cn-email input[name="email"]');
      if (!emailInput || !isVisible(emailInput)) {
        const tabs = Array.from(root.querySelectorAll('div, button, span')).filter(
          el => isVisible(el) && el.children.length === 0 && (el.textContent || '').trim() === '企业登录'
        );
        if (tabs[0]) {
          tabs[0].click();
          return { state: 'switched_tab' };
        }
        return { state: 'waiting' };
      }

      if (emailInput.disabled) {
        return { state: 'waiting' };
      }

      if (!${JSON.stringify(emailSubmitted)}) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(emailInput, ${JSON.stringify(email)});
        else emailInput.value = ${JSON.stringify(email)};
        emailInput.dispatchEvent(new Event('input', { bubbles: true }));
        emailInput.dispatchEvent(new Event('change', { bubbles: true }));

        await wait(800);

        const submitBtn = root.querySelector('button[type="submit"]') || buttons.find(
          b => isVisible(b) && (b.textContent || '').replace(/\\s+/g, '') === '登录'
        );
        if (submitBtn && !submitBtn.disabled) {
          submitBtn.click();
          return { state: 'clicked_submit' };
        }
      }

      return { state: 'waiting' };
    })()`
    return (await win.webContents.executeJavaScript(script, true)) as SignInStepOutcome
  } catch {
    return { state: 'unknown' }
  }
}

async function checkQoderMeAuthenticated(win: BrowserWindow): Promise<boolean> {
  try {
    const ok = await win.webContents.executeJavaScript(
      `(async () => {
        try {
          const r = await fetch('/api/v1/me', { credentials: 'include' });
          return r.status === 200;
        } catch {
          return false;
        }
      })()`,
      true
    )
    return Boolean(ok)
  } catch {
    return false
  }
}

async function createPatViaAuthenticatedApi(win: BrowserWindow): Promise<CreatePatOutcome> {
  const expiresAt = computeQoderPatExpiresAt()
  const deviceTokenName = buildStableDeviceTokenName()

  try {
    const created = (await win.webContents.executeJavaScript(
      `(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        try {
          const csrf = typeof window.csrfToken === 'string' ? window.csrfToken : '';
          const headers = {
            'Content-Type': 'application/json',
            'x-requested-with': 'XMLHttpRequest'
          };
          if (csrf) headers['X-CSRF-TOKEN'] = csrf;

          // 1. 只读查询现有令牌；匹配本设备基础名及历史轮换后缀（如 -2），严格先新建校验成功后再清理旧令牌
          const oldTokenIds = [];
          const listResp = await fetch('/api/v1/me/personal-access-tokens?page=1&page_size=50', {
            method: 'GET',
            credentials: 'include',
            headers: { 'x-requested-with': 'XMLHttpRequest' }
          });
          if (listResp.ok) {
            const listData = await listResp.json().catch(() => null);
            const items = Array.isArray(listData?.personal_tokens) ? listData.personal_tokens : [];
            const targetLower = ${JSON.stringify(deviceTokenName.toLowerCase())};
            for (const i of items) {
              const nm = typeof i?.name === 'string' ? i.name.trim().toLowerCase() : '';
              if (i?.token_id && (nm === targetLower || nm.startsWith(targetLower + '-'))) {
                oldTokenIds.push({ id: String(i.token_id), name: nm });
              }
            }
          }

          const hasExactBase = oldTokenIds.some(t => t.name === ${JSON.stringify(deviceTokenName.toLowerCase())});

          const postCreate = async (name) => {
            const resp = await fetch('/api/v1/me/personal-access-tokens', {
              method: 'POST',
              credentials: 'include',
              headers,
              body: JSON.stringify({
                name,
                expires_at: ${JSON.stringify(expiresAt)}
              })
            });
            const data = await resp.json().catch(() => null);
            return { status: resp.status, data };
          };

          const deleteOldTokensIfPresent = async (newTokenId) => {
            for (const old of oldTokenIds) {
              if (newTokenId && old.id === String(newTokenId)) continue;
              await fetch('/api/v1/me/personal-access-tokens/' + encodeURIComponent(old.id), {
                method: 'DELETE',
                credentials: 'include',
                headers
              }).catch(() => undefined);
            }
          };

          const altTaken = oldTokenIds.some(t => t.name === ${JSON.stringify(`${deviceTokenName}-2`.toLowerCase())});
          const preferredName = !hasExactBase
            ? ${JSON.stringify(deviceTokenName)}
            : !altTaken
              ? ${JSON.stringify(`${deviceTokenName}-2`)}
              : ${JSON.stringify(deviceTokenName)} + '-' + Date.now().toString(36).slice(-4);
          let res = await postCreate(preferredName);
          if ((res.status === 201 || res.status === 200) && res.data && typeof res.data.token === 'string') {
            await deleteOldTokensIfPresent(res.data.token_id);
            return { ok: true, token: res.data.token };
          }

          // 若同名均已被占用，温和退让一次一次性后缀（仍先创建成功后删旧）
          const code = String(res.data?.code || res.data?.error || '');
          if (code.includes('TokenNameAlreadyExists')) {
            await wait(800);
            const fallbackName = ${JSON.stringify(deviceTokenName)} + '-' + Date.now().toString(36).slice(-4);
            res = await postCreate(fallbackName);
            if ((res.status === 201 || res.status === 200) && res.data && typeof res.data.token === 'string') {
              await deleteOldTokensIfPresent(res.data.token_id);
              return { ok: true, token: res.data.token };
            }
          }

          const errMsg = (res.data && (res.data.message || res.data.error || res.data.code)) || ('HTTP ' + res.status);
          return { ok: false, needManual: true, error: String(errMsg) };
        } catch (e) {
          return { ok: false, needManual: true, error: String(e) };
        }
      })()`,
      true
    )) as CreatePatOutcome

    return created
  } catch (err) {
    return {
      ok: false,
      needManual: true,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function scanVisiblePatInModal(win: BrowserWindow): Promise<string> {
  try {
    const found = (await win.webContents.executeJavaScript(
      `(() => {
        const dialog = document.querySelector('[role="dialog"], .ant-modal-content');
        if (!dialog) return '';
        const tokenEl = dialog.querySelector('[class*="tokenText"]');
        const raw = (tokenEl && tokenEl.textContent) || dialog.textContent || '';
        const m = raw.match(${PAT_REGEX.toString()});
        return m ? m[1] : '';
      })()`,
      true
    )) as string
    return typeof found === 'string' ? found.trim() : ''
  } catch {
    return ''
  }
}
