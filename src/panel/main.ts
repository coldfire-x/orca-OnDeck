import type { OrcaFrameApi } from 'orca/frame'
import { createPanelController } from './controller'
import { createPanelView } from './view'

declare const orca: OrcaFrameApi

function bootstrap(): void {
  const root = document.getElementById('app')
  if (!root) return

  const controller = createPanelController({
    storage: orca.storage,
    plugin: orca.plugin,
    locale: orca.locale,
    files: orca.files
  })

  const view = createPanelView(root, controller)
  const unsubState = controller.subscribe((state) => {
    view.update(state)
  })

  // Orca already updates --orca-* tokens and html.light/html.dark before firing 'theme'.
  const themeSub = orca.on('theme', () => {
    // No-op: CSS variables & light/dark class react immediately without storage/request side effects.
  })

  let cleanedUp = false
  const cleanup = (): void => {
    if (cleanedUp) return
    cleanedUp = true
    unsubState()
    try {
      themeSub.dispose()
    } catch {
      // Ignore disposal errors on unload
    }
    view.dispose()
    controller.dispose()
  }

  window.addEventListener('pagehide', cleanup)
  window.addEventListener('beforeunload', cleanup)
}

bootstrap()
