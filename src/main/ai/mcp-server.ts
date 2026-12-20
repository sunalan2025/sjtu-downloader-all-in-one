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

let registeredMcpDeps: AppToolRuntimeDeps | null = null

export function registerMcpToolRuntimeDeps(deps: AppToolRuntimeDeps): void {
  registeredMcpDeps = deps
}

export function getRegisteredMcpToolRuntimeDeps(): AppToolRuntimeDeps | null {
  return registeredMcpDeps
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
 * 安全铁律：
 * 1. 仅在用户显式开启本机 MCP 开关后由 local-proxy.ts 放行（并已完成 Bearer / x-api-key 鉴权）；
 * 2. tools/list 与 tools/call 均严格锁定于 L0_READ 只读白名单，任何写操作或未注册工具硬性拦截。
 */
export async function handleMcpJsonRpcPayload(
  payload: JsonRpcRequest,
  deps: AppToolRuntimeDeps,
  serverVersion = '2.5.7'
): Promise<McpHttpResult> {
  const id = payload.id !== undefined ? payload.id : null
  const method = typeof payload.method === 'string' ? payload.method.trim() : ''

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
            tools: { listChanged: false }
          },
          serverInfo: {
            name: 'sjtu-course-downloader-mcp',
            version: serverVersion
          },
          instructions:
            '上海交通大学课程下载器本机只读 MCP 工具接口：仅开放课程、日程、逐字稿与云盘目录的只读查询，不支持下载、修改或删除操作。'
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
          tools: getMcpToolDefinitions()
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
    const res = await executeMcpToolCall(toolName, toolArgs, deps)
    if (!res.ok) {
      console.warn(`[mcp] tools/call 拒绝或失败 tool=${toolName} code=${res.code || 'ERR'} (${Date.now() - t0}ms)`)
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

    console.log(`[mcp] tools/call 成功 tool=${toolName} output=${(res.output || '').length}字 (${Date.now() - t0}ms)`)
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
