import type {
  CopilotPreferencesPatch,
  CopilotRefreshTarget,
  McpAccessMode,
  PendingJumpTarget
} from '../../shared/types'
import {
  executeMcpToolCall,
  getMcpToolDefinitions,
  type AppToolRuntimeDeps
} from './app-tool-registry'

const MCP_PROTOCOL_VERSION = '2025-03-26'

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export interface McpHttpResult {
  status: number
  body: Record<string, unknown> | null
}

export interface McpUiCallbacks {
  onNavigate?: (target: PendingJumpTarget) => boolean | void
  onPreferencesUpdated?: (patch: CopilotPreferencesPatch) => void
  onRefreshTriggered?: (target: CopilotRefreshTarget) => boolean | void
}

let registeredMcpDeps: AppToolRuntimeDeps | null = null
let registeredMcpCallbacks: McpUiCallbacks | null = null

export function registerMcpToolRuntimeDeps(deps: AppToolRuntimeDeps): void {
  registeredMcpDeps = deps
}

export function getRegisteredMcpToolRuntimeDeps(): AppToolRuntimeDeps | null {
  return registeredMcpDeps
}

export function registerMcpUiCallbacks(callbacks: McpUiCallbacks): void {
  registeredMcpCallbacks = callbacks
}

export function getRegisteredMcpUiCallbacks(): McpUiCallbacks | null {
  return registeredMcpCallbacks
}

function rpcError(id: string | number | null, code: number, message: string): McpHttpResult {
  return {
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: { code, message }
    }
  }
}

/**
 * 标准 MCP Streamable HTTP (JSON-RPC 2.0) 处理器。
 * 安全边界：
 * 1. 仅在用户显式开启本机 MCP 开关后由 local-proxy.ts 放行（已完成 Bearer / x-api-key 及 Host/Origin 校验）；
 * 2. 默认为 readonly 仅查询模式（仅暴露 L0_READ 只读白名单）；当用户在设置中确认切换为 full 全功能模式时，
 *    开放 L0_READ + 非交互式 L0_NAV + L1_CONFIRM（无头安全落盘），但仍严守 L2 红线（不暴露密码/Cookie/粉碎删除/任意终端）。
 */
export async function handleMcpJsonRpcPayload(
  payload: JsonRpcRequest,
  deps: AppToolRuntimeDeps,
  serverVersion = '2.5.9',
  opts?: { mode?: McpAccessMode; callbacks?: McpUiCallbacks }
): Promise<McpHttpResult> {
  const id = payload.id !== undefined ? payload.id : null
  const method = typeof payload.method === 'string' ? payload.method.trim() : ''
  const mode: McpAccessMode = opts?.mode === 'full' ? 'full' : 'readonly'

  if (payload.jsonrpc !== '2.0' || !method) {
    return rpcError(id, -32600, 'Invalid JSON-RPC 2.0 request')
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return { status: 202, body: null }
  }

  if (method === 'ping') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: {} } }
  }

  if (method === 'initialize') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: true }
          },
          serverInfo: {
            name: 'sjtu-course-downloader-mcp',
            version: serverVersion
          },
          instructions:
            mode === 'full'
              ? '上海交通大学课程下载器本机全功能 MCP 工具接口：支持课程、日程、逐字稿、文档与云盘查询，以及下载入队、字幕与笔记导出、云盘与本地目录整理、待办与日记管理。文件删除仅移入回收站，密码与登录凭据永不暴露。'
              : '上海交通大学课程下载器本机只读 MCP 工具接口：当前处于「仅查询」模式，仅开放课程、日程、逐字稿与云盘目录查询；如需下载或写入，请用户在「设置 → AI 服务」切换为「全功能」模式。'
        }
      }
    }
  }

  if (method === 'tools/list') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          tools: getMcpToolDefinitions(mode)
        }
      }
    }
  }

  if (method === 'tools/call') {
    const params = payload.params && typeof payload.params === 'object' ? payload.params : {}
    const toolName = typeof params.name === 'string' ? params.name.trim() : ''
    const rawArgs = params.arguments
    const toolArgs: Record<string, unknown> =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {}

    if (!toolName) {
      return rpcError(id, -32602, 'Missing required parameter: name')
    }

    const t0 = Date.now()
    const res = await executeMcpToolCall(toolName, toolArgs, deps, {
      mode,
      ...opts?.callbacks
    })
    if (!res.ok) {
      console.warn(
        `[mcp] tools/call 拒绝或失败 mode=${mode} tool=${toolName} code=${res.code || 'ERR'} (${Date.now() - t0}ms)`
      )
      if (res.code === 'PERMISSION_DENIED') {
        return rpcError(id, -32601, res.error || 'Permission denied: read-only MCP endpoint')
      }
      if (res.code === 'NOT_FOUND') {
        return rpcError(id, -32601, res.error || `Unknown tool: ${toolName}`)
      }
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: res.error || '工具执行失败' }]
          }
        }
      }
    }

    console.log(
      `[mcp] tools/call 成功 mode=${mode} tool=${toolName} output=${(res.output || '').length}字 (${Date.now() - t0}ms)`
    )
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: res.output || '' }]
        }
      }
    }
  }

  return rpcError(id, -32601, `Method not found: ${method}`)
}
