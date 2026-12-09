// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Copies draft text to the system clipboard via the worker. */
    copy: { input: { text: string }; output: { ok: boolean } }
  }
}
