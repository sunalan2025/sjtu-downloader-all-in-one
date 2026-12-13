import net from 'node:net'

/**
 * Chromium / WHATWG Fetch 规范禁止 HTTP(S) 访问的受限端口（触发 ERR_UNSAFE_PORT）。
 * 其中 6000（X11）等端口虽然 Node.js 可以正常 listen，但 Electron BrowserWindow.loadURL 会拒绝加载并导致黑屏。
 * 参考：https://fetch.spec.whatwg.org/#port-blocking
 */
const CHROMIUM_UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6697, 10080
])

/**
 * 判断端口是否位于 Chromium 受限（ERR_UNSAFE_PORT）列表中。
 *
 * @param {number} port
 * @returns {boolean}
 */
export function isChromiumUnsafePort(port) {
  return CHROMIUM_UNSAFE_PORTS.has(port)
}

/**
 * 测试指定主机与端口是否能真正成功绑定。
 * 在 Windows 上，若遇到 EADDRINUSE 或由于 TUN/Hyper-V/权限引发的 EACCES，均视为不可用并返回 false。
 *
 * @param {number} port
 * @param {string} host
 * @returns {Promise<boolean>}
 */
export function testPortAvailability(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const server = net.createServer()
    server.unref()
    server.once('error', () => {
      resolve(false)
    })
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true))
    })
  })
}

/**
 * 寻找第一个既无进程占用、未被 Windows/TUN 保留禁用，又不在 Chromium ERR_UNSAFE_PORT 黑名单中的可用端口。
 *
 * Hyper-V/WSL 会保留大段「排除范围」（netsh interface ipv4 show excludedportrange），
 * 常见配置下 5141–5757 整段被排除——起始窗口 50 次探测可能全部 EACCES。
 * 故探测分三段：先扫 defaultPort 起的紧凑窗口（偏好常用端口），全失败后再跳到
 * 6173 起扫第二窗口（显式避开 Chromium 禁用的 6000 端口），若仍落空则再扫 15173 起的高位窗口。
 *
 * @param {number} defaultPort 起始探测端口，默认 5173
 * @param {string} host 绑定主机，默认 127.0.0.1
 * @param {number} maxTries 每段最大递增尝试次数，默认 50
 * @returns {Promise<number>}
 */
export async function getSafeAvailablePort(defaultPort = 5173, host = '127.0.0.1', maxTries = 50) {
  const ranges = [defaultPort, 6173, 15173]
  for (const startPort of ranges) {
    for (let port = startPort; port < startPort + maxTries; port++) {
      if (isChromiumUnsafePort(port)) continue
      if (await testPortAvailability(port, host)) return port
    }
  }
  return isChromiumUnsafePort(defaultPort) ? 6173 : defaultPort
}
