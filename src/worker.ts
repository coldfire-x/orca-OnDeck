import type { OrcaWorkerApi } from 'orca/worker'

export default function activate(orca: OrcaWorkerApi): void {
  orca.commands.register('ondeck.open', async () => undefined)

  orca.panels.handle('copy', async () => ({ ok: false }))
}
