/**
 * 校内远端加速节点 · SSH 一键部署与托管启动模块
 *
 * 设计原则：
 * 1. 零第三方依赖：优先通过原生 OpenSSH 管道将单文件 private-worker-daemon.mjs 部署至远端 ~/.sjtu-downloader/
 * 2. 最小权限与凭据隔离：远端仅监听回环 127.0.0.1，32 位高熵密钥经 stdin 写入 0600 权限文件，不暴露于进程命令行
 * 3. 防命令注入：严格复用 isValidSshHost 与整数端口范围校验；不向本地 shell 拼接用户输入
 * 4. 优雅降级：远端缺少 Node.js 18+ 时自动返回可一键复制的 Docker 启动命令
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PrivateWorkerTunnelConfig, SshDeployWorkerResult } from '../shared/types'
import { formatSshError, isValidSshHost, startSshTunnel } from './ssh-tunnel'
import { testPrivateWorker } from './private-worker'
import { saveWorkerAuthToken } from './credentials'

export interface SshExecResult {
  code: number | null
  stdout: string
  stderr: string
}

export type SshExecFn = (
  host: string,
  remoteCommand: string,
  options?: { stdin?: string; timeoutMs?: number }
) => Promise<SshExecResult>

/** 构造远端 Docker 一键部署兜底命令（仅监听回环端口，防公网暴露） */
export function buildDockerFallbackCommand(remotePort = 6880, token = '<YOUR_32_CHAR_TOKEN>'): string {
  const safePort = Number.isInteger(remotePort) && remotePort >= 1 && remotePort <= 65535 ? remotePort : 6880
  return `docker run -d --name sjtu-worker --restart unless-stopped -p 127.0.0.1:${safePort}:6880 -e HOST=0.0.0.0 -e WORKER_TOKEN=${token} -v ~/sjtu-downloads:/data/downloads -e WORKER_DOWNLOAD_ROOT=/data/downloads sjtu-downloader-worker:latest`
}

/** 解析并校验 Node.js 主版本号（要求 >= 18，支持原生 fetch 与 AbortSignal） */
export function parseNodeMajorVersion(versionOutput: string): number | null {
  const match = /v?(\d+)\.\d+\.\d+/.exec((versionOutput || '').trim())
  if (!match) return null
  const major = Number(match[1])
  return Number.isFinite(major) ? major : null
}

/** 生成 32 位高熵十六进制访问密钥 */
export function generateWorkerToken(): string {
  return randomBytes(16).toString('hex')
}

/** 定位内置的 private-worker-daemon.mjs 脚本（兼容开发环境与 Electron 打包环境） */
export function resolveWorkerDaemonScriptPath(): string | null {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'worker', 'private-worker-daemon.mjs') : '',
    join(process.cwd(), 'scripts', 'private-worker-daemon.mjs')
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** 通过原生 OpenSSH 执行单条远端命令（支持 stdin 管道写入，杜绝密钥与脚本出现在本地/远端参数列表中） */
export function execSshCommand(
  host: string,
  remoteCommand: string,
  options?: { stdin?: string; timeoutMs?: number }
): Promise<SshExecResult> {
  return new Promise(resolve => {
    const timeoutMs = options?.timeoutMs ?? 15_000
    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (res: SshExecResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(res)
    }

    const child = spawn(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=accept-new',
        host,
        remoteCommand
      ],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    )

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      finish({ code: -1, stdout, stderr: stderr || 'SSH 命令执行超时' })
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString()
      if (stdout.length > 16_000) stdout = stdout.slice(-16_000)
    })

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString()
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000)
    })

    child.once('error', err => {
      const msg =
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? '系统未找到 ssh 命令，请确保已安装 OpenSSH 客户端'
          : err.message
      finish({ code: -1, stdout, stderr: msg })
    })

    child.once('exit', code => {
      finish({ code, stdout, stderr })
    })

    if (options?.stdin !== undefined) {
      child.stdin?.write(options.stdin)
    }
    child.stdin?.end()
  })
}

export interface DeployWorkerDeps {
  execSsh?: SshExecFn
  readScript?: () => string | null
  startTunnel?: typeof startSshTunnel
  testWorker?: typeof testPrivateWorker
  saveToken?: (token: string) => Promise<void>
}

/**
 * 通过 SSH 在用户的校内主机上一键部署/升级并启动私有加速节点，随后自动建立 SSH 本地端口转发并测通。
 */
export async function deployRemoteWorkerViaSsh(
  config: PrivateWorkerTunnelConfig,
  deps?: DeployWorkerDeps
): Promise<SshDeployWorkerResult> {
  if (!config || typeof config !== 'object') {
    return { success: false, error: '无效的 SSH 部署参数' }
  }
  const host = typeof config.host === 'string' ? config.host.trim() : ''
  if (!isValidSshHost(host)) {
    return {
      success: false,
      error: 'SSH 主机名称格式无效（仅允许字母、数字、点、减号、下划线）'
    }
  }
  const remotePort = Number(config.remotePort ?? 6880)
  const localPort = Number(config.localPort ?? 6880)
  if (
    !Number.isInteger(remotePort) ||
    remotePort < 1 ||
    remotePort > 65535 ||
    !Number.isInteger(localPort) ||
    localPort < 1 ||
    localPort > 65535
  ) {
    return { success: false, error: '端口必须在 1 到 65535 之间' }
  }

  const runSsh = deps?.execSsh ?? execSshCommand
  const readScript =
    deps?.readScript ??
    (() => {
      const p = resolveWorkerDaemonScriptPath()
      return p ? readFileSync(p, 'utf8') : null
    })
  const openTunnel = deps?.startTunnel ?? startSshTunnel
  const probeWorker = deps?.testWorker ?? testPrivateWorker
  const persistToken = deps?.saveToken ?? saveWorkerAuthToken

  const daemonSource = readScript()
  if (!daemonSource) {
    return {
      success: false,
      error: '未找到内置节点脚本文件，请重新安装客户端或改用 Docker 部署'
    }
  }

  const authToken = generateWorkerToken()
  const fallbackDockerCommand = buildDockerFallbackCommand(remotePort, authToken)

  // 1. 探测远端 Node.js 环境
  const nodeCheck = await runSsh(host, 'node -v', { timeoutMs: 12_000 })
  if (nodeCheck.code !== 0) {
    const rawErr = (nodeCheck.stderr || nodeCheck.stdout || '').trim()
    const isMissingNode = /not found|No such file|command not found/i.test(rawErr)
    return {
      success: false,
      fallbackDockerCommand,
      error: isMissingNode
        ? '远端主机未安装 Node.js（需要 18+），请先安装 Node.js 或复制下方 Docker 命令启动'
        : formatSshError(rawErr, host)
    }
  }

  const remoteNodeVersion = nodeCheck.stdout.trim()
  const major = parseNodeMajorVersion(remoteNodeVersion)
  if (!major || major < 18) {
    return {
      success: false,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `远端主机 Node.js 版本过低（检测到 ${remoteNodeVersion || '未知'}，需要 v18 及以上），请升级 Node.js 或改用 Docker 命令启动`
    }
  }

  // 2. 通过 stdin 推送零依赖单文件守护脚本至 ~/.sjtu-downloader/worker.mjs
  const uploadScriptRes = await runSsh(
    host,
    'mkdir -p ~/.sjtu-downloader && chmod 700 ~/.sjtu-downloader && cat > ~/.sjtu-downloader/worker.mjs && chmod 600 ~/.sjtu-downloader/worker.mjs',
    { stdin: daemonSource, timeoutMs: 20_000 }
  )
  if (uploadScriptRes.code !== 0) {
    return {
      success: false,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `向远端写入节点脚本失败：${formatSshError(uploadScriptRes.stderr, host)}`
    }
  }

  // 3. 通过 stdin 写入 0600 权限环境文件（密钥不落命令行参数）
  const envContent = `HOST=127.0.0.1\nPORT=${remotePort}\nWORKER_TOKEN=${authToken}\n`
  const writeEnvRes = await runSsh(
    host,
    'umask 077 && cat > ~/.sjtu-downloader/worker.env',
    { stdin: envContent, timeoutMs: 10_000 }
  )
  if (writeEnvRes.code !== 0) {
    return {
      success: false,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `写入远端节点配置失败：${formatSshError(writeEnvRes.stderr, host)}`
    }
  }

  // 4. 优雅替换旧进程并在后台拉起回环监听守护进程
  const startCmd = [
    'if [ -f ~/.sjtu-downloader/worker.pid ]; then OLD_PID=$(cat ~/.sjtu-downloader/worker.pid); kill "$OLD_PID" 2>/dev/null || true; sleep 0.3; fi',
    'set -a && . ~/.sjtu-downloader/worker.env && set +a',
    'nohup node ~/.sjtu-downloader/worker.mjs > ~/.sjtu-downloader/worker.log 2>&1 < /dev/null &',
    'echo $! > ~/.sjtu-downloader/worker.pid',
    'sleep 0.5',
    'kill -0 $(cat ~/.sjtu-downloader/worker.pid)'
  ].join(' && ')

  const launchRes = await runSsh(host, startCmd, { timeoutMs: 15_000 })
  if (launchRes.code !== 0) {
    return {
      success: false,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `远端节点启动失败（端口 ${remotePort} 可能被占用）：${launchRes.stderr.trim() || '请检查 ~/.sjtu-downloader/worker.log'}`
    }
  }

  // 5. 自动建立 SSH 本地转发隧道并执行端到端 /health 握手验证
  const tunnelRes = await openTunnel({
    enabled: true,
    host,
    remotePort,
    localPort
  })
  if (!tunnelRes.success) {
    return {
      success: false,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `远端节点已拉起，但 SSH 端口转发失败：${tunnelRes.error || '未知错误'}`
    }
  }

  const endpointUrl = `http://127.0.0.1:${localPort}`
  const healthRes = await probeWorker(endpointUrl, authToken, 6000)
  if (!healthRes.success) {
    return {
      success: false,
      endpointUrl,
      remoteNodeVersion,
      fallbackDockerCommand,
      error: `SSH 隧道已建立，但健康检查未通过：${healthRes.error || '请稍后重试'}`
    }
  }

  await persistToken(authToken).catch(() => undefined)
  return {
    success: true,
    endpointUrl,
    authToken,
    remoteNodeVersion,
    latencyMs: healthRes.latencyMs,
    pid: tunnelRes.pid
  }
}
