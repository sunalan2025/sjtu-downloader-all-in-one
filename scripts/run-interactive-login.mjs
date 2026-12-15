// 启动交互式登录与连通性探测脚本：使用项目内置 esbuild 编译 TS 后在 Electron 主进程中运行
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const entryFile = path.join(__dirname, 'interactive-login.ts')
const bundledFile = path.join(tmpdir(), `sjtu-interactive-login-${process.pid}.cjs`)

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const electronBin = require('electron')

const cleanupBundle = () => {
  try {
    rmSync(bundledFile, { force: true })
  } catch {
    // 忽略临时编译产物清理失败
  }
}

try {
  await esbuild.build({
    entryPoints: [entryFile],
    outfile: bundledFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    absWorkingDir: projectRoot
  })
} catch (err) {
  cleanupBundle()
  console.error('[auth:probe] 编译 interactive-login.ts 失败:', err)
  process.exit(1)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electronBin, [bundledFile, ...process.argv.slice(2)], {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
  windowsHide: false
})

child.on('exit', code => {
  cleanupBundle()
  process.exit(code ?? 0)
})
child.on('error', err => {
  cleanupBundle()
  console.error('[auth:probe] 启动 Electron 失败:', err)
  process.exit(1)
})
