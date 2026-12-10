// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Copies draft text to the system clipboard via the worker. */
    copy: { input: { text: string }; output: { ok: boolean } }
    /** Reports whether the On Deck panel is currently visible (mounted or responding to ping). */
    shown: { input: { visible: boolean }; output: { ok: boolean } }
  }

  interface PluginPanelEvents {
    /** Posted by worker after `ondeck.open` CLI succeeds so open panels report `shown`. */
    ping: Record<string, never>
  }
}
