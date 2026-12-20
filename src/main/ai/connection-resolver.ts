import type { AiProviderPreset } from '../../shared/types'
import { getAiApiKeyForEndpoint } from '../credentials'
import { validateAiEndpointUrl } from './summarizer'
import {
  fetchQoderModels,
  pickPreferredLiveModel,
  resolveQoderRuntimeConnection
} from './qoder-service'

export interface ResolvedAiRuntimeConfig {
  ok: boolean
  endpointUrl?: string
  apiKey?: string
  model?: string
  error?: string
}

/**
 * 统一解析当前 AI 运行配置（交大 Qoder 服务 或 自定义兼容接口），避免多处重复鉴权逻辑
 */
export async function resolveAiRuntimeConfig(opts?: {
  provider?: AiProviderPreset
  endpointUrl?: string
  model?: string
}): Promise<ResolvedAiRuntimeConfig> {
  const provider: AiProviderPreset = opts?.provider === 'custom' ? 'custom' : 'qoder'
  let resolvedEndpoint = String(opts?.endpointUrl || '').trim()
  let resolvedKey = ''
  let resolvedModel = String(opts?.model || '').trim()

  if (provider === 'qoder') {
    const conn = await resolveQoderRuntimeConnection()
    if (!conn.ok || !conn.endpointUrl) {
      return {
        ok: false,
        error: conn.error || '尚未开启交大 AI 服务，请前往「设置 → AI 服务」完成授权'
      }
    }
    resolvedEndpoint = conn.endpointUrl
    resolvedKey = conn.apiKey || ''
    if (!resolvedModel) {
      const live = await fetchQoderModels()
      resolvedModel = pickPreferredLiveModel(live.models)
    }
    if (!resolvedModel) {
      return {
        ok: false,
        error: '暂未获取到可用模型，请前往「设置 → AI 服务」刷新模型列表'
      }
    }
    return { ok: true, endpointUrl: resolvedEndpoint, apiKey: resolvedKey, model: resolvedModel }
  }

  if (!resolvedEndpoint) {
    return { ok: false, error: '尚未配置 AI 接口，请前往「设置 → AI 服务」完成配置' }
  }
  const endpointCheck = validateAiEndpointUrl(resolvedEndpoint)
  if (!endpointCheck.ok) {
    return { ok: false, error: endpointCheck.error }
  }
  const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
  if (stored.originMismatch) {
    return { ok: false, error: '接口地址已切换，请重新保存新地址对应的调用密钥' }
  }
  resolvedKey = stored.apiKey || ''
  if (!resolvedModel) {
    return { ok: false, error: '请先在「设置 → AI 服务」填写或选择默认模型' }
  }
  return { ok: true, endpointUrl: resolvedEndpoint, apiKey: resolvedKey, model: resolvedModel }
}
