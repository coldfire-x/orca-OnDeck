import type { JsonValue, PluginBridgeApi, StorageApi } from 'orca/host'

/**
 * Official Orca 1.4.301 HTML panel bridge limits (verified in app.asar):
 * 1. Panel -> Host shared-lane message cap: 65,536 bytes (64 KiB)
 * 2. Worker -> Panel plugin.request result cap: 1,048,576 bytes (1 MiB)
 * 3. Panel -> Host sliding-window rate limit: 120 messages / 10,000 ms
 * 4. files.saveAs uses a dedicated 64 MiB lane (exempt from the 64 KiB cap)
 */
export const ORCA_PANEL_MESSAGE_MAX_BYTES = 65_536
export const ORCA_PANEL_RESULT_MAX_BYTES = 1_048_576
export const ORCA_PANEL_RATE_LIMIT_MAX = 120
export const ORCA_PANEL_RATE_LIMIT_WINDOW_MS = 10_000
export const ORCA_PANEL_SAVE_AS_MAX_BYTES = 64 * 1024 * 1024
export const ORCA_SESSION_TOKEN_SAMPLE = 'x'.repeat(43)

const utf8Encoder = new TextEncoder()

export interface PanelBridgeError extends Error {
  code: string
  retryAfterMs?: number
}

export function makePanelBridgeError(
  code: string,
  message: string,
  retryAfterMs?: number
): PanelBridgeError {
  const err = new Error(message) as PanelBridgeError
  err.code = code
  if (retryAfterMs !== undefined) {
    err.retryAfterMs = retryAfterMs
  }
  return err
}

export function estimateUtf8JsonBytes(value: unknown): number {
  if (value === undefined) return 0
  if (value instanceof Uint8Array) return value.byteLength
  if (value instanceof ArrayBuffer) return value.byteLength
  const json = JSON.stringify(value)
  if (typeof json !== 'string') return 0
  return utf8Encoder.encode(json).byteLength
}

export function estimatePanelEnvelopeBytes(action: string, params: unknown): number {
  return estimateUtf8JsonBytes({
    sessionToken: ORCA_SESSION_TOKEN_SAMPLE,
    action,
    params
  })
}

export interface RecordedPanelMessage {
  readonly action: string
  readonly name?: string
  readonly key?: string
  readonly bytes: number
  readonly at: number
}

export interface RecordedPanelResult {
  readonly name: string
  readonly bytes: number
  readonly at: number
}

export interface StrictPanelBridgeStats {
  totalMessages: number
  maxMessageBytes: number
  maxResultBytes: number
  tooLargeHits: number
  tooLargeResultHits: number
  rateLimitHits: number
  readonly messages: RecordedPanelMessage[]
  readonly results: RecordedPanelResult[]
  maxMessagesInAnyWindow(windowMs?: number): number
  maxMessageBytesFor(filter: { action?: string; name?: string; key?: string }): number
  maxResultBytesFor(name: string): number
}

export interface StrictPanelBridgeOptions {
  storage: StorageApi
  plugin: PluginBridgeApi
  now: () => number
  maxMessageBytes?: number
  maxResultBytes?: number
  rateLimitMax?: number
  rateLimitWindowMs?: number
  /** Omit `retryAfterMs` on `rate_limited` errors (mirrors Orca main's admitPluginPanelCall). */
  omitRetryAfterMs?: boolean
}

export interface StrictPanelBridge {
  readonly storage: StorageApi
  readonly plugin: PluginBridgeApi
  readonly stats: StrictPanelBridgeStats
  setOmitRetryAfterMs(omit: boolean): void
}

export function createStrictPanelBridge(options: StrictPanelBridgeOptions): StrictPanelBridge {
  const maxMessageBytes = options.maxMessageBytes ?? ORCA_PANEL_MESSAGE_MAX_BYTES
  const maxResultBytes = options.maxResultBytes ?? ORCA_PANEL_RESULT_MAX_BYTES
  const rateLimitMax = options.rateLimitMax ?? ORCA_PANEL_RATE_LIMIT_MAX
  const rateLimitWindowMs = options.rateLimitWindowMs ?? ORCA_PANEL_RATE_LIMIT_WINDOW_MS
  let omitRetryAfterMs = options.omitRetryAfterMs ?? false

  const windowTimestamps: number[] = []
  const messages: RecordedPanelMessage[] = []
  const results: RecordedPanelResult[] = []

  const stats: StrictPanelBridgeStats = {
    totalMessages: 0,
    maxMessageBytes: 0,
    maxResultBytes: 0,
    tooLargeHits: 0,
    tooLargeResultHits: 0,
    rateLimitHits: 0,
    messages,
    results,
    maxMessagesInAnyWindow(windowMs: number = rateLimitWindowMs): number {
      let best = 0
      let left = 0
      for (let right = 0; right < messages.length; right += 1) {
        const rightAt = messages[right].at
        while (left <= right && rightAt - messages[left].at >= windowMs) {
          left += 1
        }
        const count = right - left + 1
        if (count > best) best = count
      }
      return best
    },
    maxMessageBytesFor(filter: { action?: string; name?: string; key?: string }): number {
      let best = 0
      for (const m of messages) {
        if (filter.action !== undefined && m.action !== filter.action) continue
        if (filter.name !== undefined && m.name !== filter.name) continue
        if (filter.key !== undefined && m.key !== filter.key) continue
        if (m.bytes > best) best = m.bytes
      }
      return best
    },
    maxResultBytesFor(name: string): number {
      let best = 0
      for (const r of results) {
        if (r.name === name && r.bytes > best) {
          best = r.bytes
        }
      }
      return best
    }
  }

  function admitOutbound(
    action: string,
    params: unknown,
    meta?: { name?: string; key?: string }
  ): void {
    const nowTs = options.now()
    const msgBytes = estimatePanelEnvelopeBytes(action, params)

    stats.totalMessages += 1
    if (msgBytes > stats.maxMessageBytes) {
      stats.maxMessageBytes = msgBytes
    }
    messages.push({
      action,
      name: meta?.name,
      key: meta?.key,
      bytes: msgBytes,
      at: nowTs
    })

    // 1. Panel -> Host 65,536 B message cap (checked before IPC/rate limit, matching guest preload).
    if (msgBytes > maxMessageBytes) {
      stats.tooLargeHits += 1
      throw makePanelBridgeError('too_large', 'panel message exceeds the size limit')
    }

    // 2. Panel -> Host sliding-window rate limit (120 messages / 10,000 ms).
    while (windowTimestamps.length > 0 && nowTs - windowTimestamps[0] >= rateLimitWindowMs) {
      windowTimestamps.shift()
    }
    if (windowTimestamps.length >= rateLimitMax) {
      stats.rateLimitHits += 1
      const retryAfterMs = Math.max(1, windowTimestamps[0] + rateLimitWindowMs - nowTs)
      throw makePanelBridgeError(
        'rate_limited',
        'panel message rate limit exceeded',
        omitRetryAfterMs ? undefined : retryAfterMs
      )
    }
    windowTimestamps.push(nowTs)
  }

  const strictStorage: StorageApi = {
    async get(key: string): Promise<JsonValue | null> {
      admitOutbound('storage.get', { key }, { key })
      return await options.storage.get(key)
    },
    async set(key: string, value: JsonValue): Promise<void> {
      admitOutbound('storage.set', { key, value }, { key })
      return await options.storage.set(key, value)
    },
    async delete(key: string): Promise<void> {
      admitOutbound('storage.delete', { key }, { key })
      return await options.storage.delete(key)
    },
    async keys(): Promise<string[]> {
      admitOutbound('storage.keys', {})
      return await options.storage.keys()
    },
    onDidChange(listener) {
      return options.storage.onDidChange(listener)
    }
  }

  const strictPlugin: PluginBridgeApi = {
    request: (async (name: string, input?: JsonValue) => {
      const params = input === undefined ? { name } : { name, input }
      admitOutbound('plugin.request', params, { name })
      const result = await (
        options.plugin.request as (method: string, payload?: JsonValue) => Promise<unknown>
      )(name, input)
      const resBytes = estimateUtf8JsonBytes(result)
      if (resBytes > stats.maxResultBytes) {
        stats.maxResultBytes = resBytes
      }
      results.push({ name, bytes: resBytes, at: options.now() })
      // 3. Worker -> Panel 1,048,576 B result cap.
      if (resBytes > maxResultBytes) {
        stats.tooLargeResultHits += 1
        throw makePanelBridgeError('too_large', 'panel result exceeds the size limit')
      }
      return result
    }) as PluginBridgeApi['request'],
    on: options.plugin.on.bind(options.plugin)
  }

  return {
    storage: strictStorage,
    plugin: strictPlugin,
    stats,
    setOmitRetryAfterMs(omit: boolean): void {
      omitRetryAfterMs = omit
    }
  }
}
