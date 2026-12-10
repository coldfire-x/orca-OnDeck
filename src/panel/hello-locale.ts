import {
  PANEL_HELLO_TIMEOUT_MS,
  normalizeUiLocale,
  type UiLocaleCode
} from '../model'

export interface PanelLocaleResult {
  readonly locale: UiLocaleCode
  readonly fromHello: boolean
}

export interface HelloLocaleFrameApi {
  readonly locale: string
  on(event: 'theme', handler: (payload: { colorScheme: 'light' | 'dark' }) => unknown): {
    dispose(): void
  }
}

export interface EarlyHelloCapture {
  readonly themeSeen: boolean
  dispose?: () => void
}

export type HelloTimerHandle = ReturnType<typeof setTimeout> | number

export interface WaitForPanelLocaleOptions {
  readonly frame: Pick<HelloLocaleFrameApi, 'locale'> & Partial<Pick<HelloLocaleFrameApi, 'on'>>
  readonly earlyCapture?: EarlyHelloCapture
  /**
   * Browser `navigator.language` snapshot used ONLY as a safety-net signal to detect
   * whether `frame.locale` already differs from the pre-hello fallback when an early
   * `'theme'` event was missed. NEVER used as a fallback locale value.
   */
  readonly navigatorLanguage?: string
  readonly timeoutMs?: number
  readonly setTimeout?: (fn: () => void, ms: number) => HelloTimerHandle
  readonly clearTimeout?: (handle: HelloTimerHandle) => void
  readonly signal?: AbortSignal
}

/**
 * Waits for Orca's `hello` handshake before reading `orca.locale`.
 *
 * In Orca's `plugin-panel-shell.ts`, `orca.host.has(...)` is pre-populated before
 * `hello` arrives, while `orca.locale` returns `navigator.language` until `hello`
 * sets the host UI locale (line 173) and unconditionally emits `'theme'` (line 174).
 *
 * Resolution order:
 * 1. Early `'theme'` already captured by the synchronous inline script in `index.html`
 *    -> resolves immediately with `{ locale: normalizeUiLocale(frame.locale), fromHello: true }`.
 * 2. Safety net: `frame.locale` is non-empty AND already differs from `navigatorLanguage`
 *    -> `hello` has already populated `locale`; resolves immediately with `fromHello: true`.
 * 3. Waits up to `timeoutMs` (default 3,000 ms) for `frame.on('theme', ...)` -> reads
 *    `frame.locale` and resolves with `fromHello: true`.
 * 4. On timeout (or abort / missing `frame.on`) -> resolves `{ locale: 'en', fromHello: false }`
 *    without ever falling back to `navigator.language`.
 */
export function waitForPanelLocale(
  options: WaitForPanelLocaleOptions
): Promise<PanelLocaleResult> {
  const { frame, earlyCapture, signal } = options
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs >= 0
      ? options.timeoutMs
      : PANEL_HELLO_TIMEOUT_MS
  const scheduleTimer =
    options.setTimeout ?? ((fn: () => void, ms: number): HelloTimerHandle => globalThis.setTimeout(fn, ms))
  const cancelTimer =
    options.clearTimeout ??
    ((handle: HelloTimerHandle): void => {
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
    })

  const readFrameLocale = (): string => {
    try {
      return typeof frame.locale === 'string' ? frame.locale : ''
    } catch {
      return ''
    }
  }

  const disposeEarly = (): void => {
    try {
      earlyCapture?.dispose?.()
    } catch {
      // Ignore disposal errors
    }
  }

  if (signal?.aborted) {
    disposeEarly()
    return Promise.resolve({ locale: 'en', fromHello: false })
  }

  if (earlyCapture?.themeSeen) {
    disposeEarly()
    return Promise.resolve({
      locale: normalizeUiLocale(readFrameLocale()),
      fromHello: true
    })
  }

  const initialLocale = readFrameLocale().trim()
  const navLang =
    typeof options.navigatorLanguage === 'string' ? options.navigatorLanguage.trim() : null
  if (navLang !== null && initialLocale.length > 0 && initialLocale !== navLang) {
    disposeEarly()
    return Promise.resolve({
      locale: normalizeUiLocale(initialLocale),
      fromHello: true
    })
  }

  if (typeof frame.on !== 'function') {
    disposeEarly()
    return Promise.resolve({ locale: 'en', fromHello: false })
  }

  return new Promise<PanelLocaleResult>((resolve) => {
    let settled = false
    let timer: HelloTimerHandle | null = null
    let themeSub: { dispose(): void } | null = null

    const finish = (result: PanelLocaleResult): void => {
      if (settled) return
      settled = true
      if (timer !== null) {
        cancelTimer(timer)
        timer = null
      }
      if (themeSub !== null) {
        try {
          themeSub.dispose()
        } catch {
          // Ignore disposal errors
        }
        themeSub = null
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      disposeEarly()
      resolve(result)
    }

    const onAbort = (): void => {
      finish({ locale: 'en', fromHello: false })
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      themeSub = frame.on!('theme', () => {
        finish({
          locale: normalizeUiLocale(readFrameLocale()),
          fromHello: true
        })
      })
    } catch {
      finish({ locale: 'en', fromHello: false })
      return
    }

    if (earlyCapture?.themeSeen) {
      finish({
        locale: normalizeUiLocale(readFrameLocale()),
        fromHello: true
      })
      return
    }

    timer = scheduleTimer(() => {
      finish({ locale: 'en', fromHello: false })
    }, timeoutMs)
  })
}
