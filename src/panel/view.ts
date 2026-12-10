import { formatRelativeTime, getMessages, type Messages } from '../i18n'
import {
  MAX_DRAFT_LENGTH,
  canPark,
  countCopied,
  countParked,
  formatImageSize,
  getDraftPreviewLabel,
  getFirstLinePreview,
  type DeletedDraftItem,
  type DraftImage,
  type DraftItem
} from '../model'
import {
  computeThumbLayout,
  getCopyButtonStateForItem,
  renderCardNoticeText,
  renderNoticeText,
  type CardNoticeState,
  type CopyButtonState,
  type EditSaveErrorReason,
  type IncomingImageFile,
  type PanelController,
  type PanelState
} from './controller'

const SVG_NS = 'http://www.w3.org/2000/svg'
const MAX_EDITOR_HEIGHT_PX = 300
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp)$/i

type IconKind = 'park' | 'copy' | 'trash' | 'chevron' | 'save'

function createSvgIcon(kind: IconKind): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const addPath = (d: string) => {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }

  if (kind === 'park') {
    addPath('M12 5v14')
    addPath('m19 12-7 7-7-7')
  } else if (kind === 'copy') {
    const rect = document.createElementNS(SVG_NS, 'rect')
    rect.setAttribute('x', '9')
    rect.setAttribute('y', '9')
    rect.setAttribute('width', '12')
    rect.setAttribute('height', '12')
    rect.setAttribute('rx', '2')
    svg.appendChild(rect)
    addPath('M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1')
  } else if (kind === 'trash') {
    addPath('M3 6h18')
    addPath('M8 6V4h8v2')
    addPath('M19 6l-1 14H6L5 6')
  } else if (kind === 'chevron') {
    addPath('m9 18 6-6-6-6')
  } else if (kind === 'save') {
    addPath('M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4')
    addPath('m7 10 5 5 5-5')
    addPath('M12 15V3')
  }

  return svg
}

function isSafeImageSrc(url: string | null | undefined): url is string {
  return typeof url === 'string' && (url.startsWith('data:') || url.startsWith('blob:'))
}

function isImageFileCandidate(file: File): boolean {
  if (typeof file.type === 'string' && file.type.startsWith('image/')) {
    return true
  }
  return typeof file.name === 'string' && IMAGE_EXT_RE.test(file.name)
}

function extractImageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const result: File[] = []
  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const file = dt.files[i]
      if (file && isImageFileCandidate(file)) {
        result.push(file)
      }
    }
  }
  if (result.length === 0 && dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i]
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          result.push(file)
        }
      }
    }
  }
  return result
}

const SAFE_ERROR_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/

function extractSafeErrorCode(err: unknown, fallback = 'file_read_error'): string {
  if (typeof err === 'object' && err !== null) {
    const rec = err as { code?: unknown; name?: unknown }
    if (rec.code !== undefined && rec.code !== null) {
      const code = String(rec.code)
      if (SAFE_ERROR_CODE_REGEX.test(code)) return code
    }
    if (typeof rec.name === 'string' && SAFE_ERROR_CODE_REGEX.test(rec.name)) {
      return rec.name
    }
  }
  return fallback
}

async function readIncomingImageFile(file: File): Promise<IncomingImageFile> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let w = 1
  let h = 1
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      try {
        if (bitmap.width > 0 && bitmap.height > 0) {
          w = bitmap.width
          h = bitmap.height
        }
      } finally {
        bitmap.close()
      }
    } catch {
      // Worker still sniffs magic bytes and parses PNG/GIF headers or rejects bad_image.
    }
  }
  return {
    bytes,
    mime: file.type || 'application/octet-stream',
    w,
    h
  }
}

function hasDraggedFiles(dt: DataTransfer | null): boolean {
  if (!dt) return false
  if (dt.files && dt.files.length > 0) return true
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === 'Files') return true
    }
  }
  return false
}

function autoSizeTextarea(textarea: HTMLTextAreaElement, maxHeight = MAX_EDITOR_HEIGHT_PX): void {
  textarea.style.height = 'auto'
  const nextHeight = Math.min(textarea.scrollHeight, maxHeight)
  if (nextHeight > 0) {
    textarea.style.height = `${nextHeight}px`
  }
}

function getClickTextOffset(container: HTMLElement, clientX: number, clientY: number): number | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null
  }
  try {
    let targetNode: Node | null = null
    let targetOffset = 0

    if (typeof doc.caretRangeFromPoint === 'function') {
      const range = doc.caretRangeFromPoint(clientX, clientY)
      if (range) {
        targetNode = range.startContainer
        targetOffset = range.startOffset
      }
    } else if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(clientX, clientY)
      if (pos) {
        targetNode = pos.offsetNode
        targetOffset = pos.offset
      }
    }

    if (!targetNode || !container.contains(targetNode)) {
      return null
    }
    const prefixRange = document.createRange()
    prefixRange.selectNodeContents(container)
    prefixRange.setEnd(targetNode, targetOffset)
    return prefixRange.toString().length
  } catch {
    return null
  }
}

function getDeletedPreviewText(del: DeletedDraftItem, locale: string, msg: Messages): string {
  const imageCount = del.images?.length ?? 0
  const firstLine = getFirstLinePreview(del.text)
  if (imageCount === 0) {
    return firstLine
  }
  if (firstLine.length === 0) {
    return getDraftPreviewLabel(del, locale)
  }
  return `${firstLine} ${msg.imageBadge(imageCount)}`
}

function createButton(options: {
  label?: string
  shortLabel?: string
  icon?: IconKind
  className: string
  title?: string
  ariaLabel?: string
  testId?: string
  onClick: (event: MouseEvent) => void
}): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = options.className
  if (options.title) btn.title = options.title
  if (options.ariaLabel) btn.setAttribute('aria-label', options.ariaLabel)
  if (options.testId) btn.dataset.testid = options.testId
  if (options.icon) {
    btn.appendChild(createSvgIcon(options.icon))
  }
  if (options.label !== undefined) {
    const span = document.createElement('span')
    span.className = 'btn-label'
    span.textContent = options.label
    btn.appendChild(span)
  }
  if (options.shortLabel !== undefined) {
    const shortSpan = document.createElement('span')
    shortSpan.className = 'btn-short-label'
    shortSpan.textContent = options.shortLabel
    shortSpan.hidden = options.shortLabel.length === 0
    btn.appendChild(shortSpan)
  }
  btn.addEventListener('click', options.onClick)
  return btn
}

function updateCopyButton(btn: HTMLButtonElement, copyState: CopyButtonState): void {
  const labelEl = btn.querySelector('.btn-label') as HTMLSpanElement | null
  if (labelEl) {
    labelEl.textContent = copyState.label
  }
  const shortEl = btn.querySelector('.btn-short-label') as HTMLSpanElement | null
  if (shortEl) {
    shortEl.textContent = copyState.shortLabel
    shortEl.hidden = copyState.shortLabel.length === 0
  }
  btn.title = copyState.label
  btn.setAttribute('aria-label', copyState.label)
}

function buildCardNoticeCallout(
  notice: CardNoticeState,
  msg: Messages,
  onSaveAs: (imageId: string) => void,
  testIdPrefix: string
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'card-callout-wrap'

  const callout = document.createElement('div')
  callout.className =
    notice.tone === 'danger'
      ? 'callout is-danger'
      : notice.tone === 'warning'
        ? 'callout is-warning'
        : 'callout'
  callout.dataset.testid = `${testIdPrefix}-notice`
  callout.setAttribute('role', notice.tone === 'neutral' ? 'status' : 'alert')

  const textEl = document.createElement('div')
  textEl.className = 'callout-text'
  textEl.textContent = renderCardNoticeText(notice, msg)
  callout.appendChild(textEl)

  if (notice.kind === 'copyImageFailed') {
    const row = document.createElement('div')
    row.className = 'row row-wrap'
    const saveBtn = createButton({
      label: msg.saveAsButton,
      icon: 'save',
      className: 'btn btn-xs',
      testId: `${testIdPrefix}-save-as`,
      onClick: (event) => {
        event.stopPropagation()
        onSaveAs(notice.imageId)
      }
    })
    saveBtn.dataset.cardAction = 'true'
    row.appendChild(saveBtn)
    callout.appendChild(row)
  }

  wrap.appendChild(callout)
  return wrap
}

interface EditCardParts {
  root: HTMLElement
  textarea: HTMLTextAreaElement
  statusEl: HTMLSpanElement
  errorWrap: HTMLDivElement
  errorTextEl: HTMLSpanElement
  retryBtn: HTMLButtonElement
  copyBtn: HTMLButtonElement
  doneBtn: HTMLButtonElement
  thumbsSlot: HTMLDivElement
  noticeSlot: HTMLDivElement
}

export interface PanelView {
  update(state: PanelState): void
  dispose(): void
}

export function createPanelView(root: HTMLElement, controller: PanelController): PanelView {
  let latestState = controller.getState()
  let pendingCursor: { id: string; offset: number | null } | null = null
  let activeEditCard: { id: string; parts: EditCardParts } | null = null

  root.replaceChildren()

  const attachDropZone = (
    element: HTMLElement,
    onImageFiles: (files: File[]) => void
  ): void => {
    let dragDepth = 0
    element.addEventListener('dragenter', (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return
      event.preventDefault()
      dragDepth += 1
      element.classList.add('is-drop-target')
    })
    element.addEventListener('dragover', (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return
      event.preventDefault()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy'
      }
      element.classList.add('is-drop-target')
    })
    element.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) {
        element.classList.remove('is-drop-target')
      }
    })
    element.addEventListener('drop', (event) => {
      event.preventDefault()
      dragDepth = 0
      element.classList.remove('is-drop-target')
      const imageFiles = extractImageFiles(event.dataTransfer)
      if (imageFiles.length > 0) {
        onImageFiles(imageFiles)
      }
    })
  }

  const handleIncomingFiles = (target: 'composer' | string, files: File[]): void => {
    if (files.length === 0) return
    void Promise.all(files.map(readIncomingImageFile)).then(
      (incoming) => {
        if (target === 'composer') {
          void controller.addImagesToComposer(incoming)
        } else {
          void controller.addImagesToDraft(target, incoming)
        }
      },
      (err: unknown) => {
        const code = extractSafeErrorCode(err, 'file_read_error')
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(`on-deck incoming image read failed: code=${code}`)
        }
        controller.reportImageFileReadError(target)
      }
    )
  }

  const renderThumbsIntoSlot = (
    slot: HTMLElement,
    options: {
      target: 'composer' | string
      text: string
      images: readonly DraftImage[]
      mode: 'view' | 'edit'
      uploadingCount: number
      state: PanelState
      msg: Messages
    }
  ): void => {
    const { target, text, images, mode, uploadingCount, state, msg } = options
    if (images.length === 0 && uploadingCount === 0) {
      slot.replaceChildren()
      return
    }

    const layoutInfo =
      uploadingCount > 0 && mode === 'view'
        ? {
            layout: 'grid' as const,
            visible: images.slice(0, 3),
            overflowCount: Math.max(0, images.length - 3)
          }
        : computeThumbLayout({ text, images }, mode)

    const container = document.createElement('div')
    container.className = layoutInfo.layout === 'solo' ? 'thumbs-solo' : 'thumbs-grid'
    container.dataset.testid = `thumbs-${target}`
    container.dataset.layout = layoutInfo.layout

    for (let i = 0; i < layoutInfo.visible.length; i += 1) {
      const img = layoutInfo.visible[i]
      const asset = state.imageAssets[img.id]
      if (asset === undefined) {
        void controller.loadThumb(img.id)
      }

      const tile = document.createElement('div')
      tile.className =
        layoutInfo.layout === 'solo' ? 'thumb-tile is-solo' : 'thumb-tile'
      tile.tabIndex = 0
      tile.setAttribute('role', 'button')
      tile.title = `${img.w}×${img.h} · ${formatImageSize(img.bytes)}`
      tile.setAttribute('aria-label', `${msg.imageCounter(i + 1, images.length)} (${tile.title})`)
      tile.dataset.testid = `thumb-${target}-${img.id}`
      tile.dataset.cardAction = 'true'

      const openThisImage = (event: Event) => {
        event.stopPropagation()
        void controller.openViewer(target, i)
      }
      tile.addEventListener('click', openThisImage)
      tile.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openThisImage(event)
        }
      })

      if (asset?.status === 'missing') {
        tile.classList.add('is-missing')
        const missingLabel = document.createElement('span')
        missingLabel.className = 'thumb-missing-text'
        missingLabel.dataset.testid = `thumb-missing-${img.id}`
        missingLabel.textContent = msg.missingImage
        tile.appendChild(missingLabel)
      } else if (asset?.status === 'ready' && isSafeImageSrc(asset.thumbUrl)) {
        const imgEl = document.createElement('img')
        imgEl.src = asset.thumbUrl
        imgEl.alt = msg.imageCounter(i + 1, images.length)
        imgEl.draggable = false
        tile.appendChild(imgEl)
      } else {
        const sk = document.createElement('div')
        sk.className = 'thumb-skeleton skeleton'
        sk.setAttribute('aria-hidden', 'true')
        tile.appendChild(sk)
      }

      if (mode === 'edit') {
        const removeBtn = document.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'thumb-remove'
        removeBtn.textContent = '✕'
        removeBtn.title = msg.removeImageLabel
        removeBtn.setAttribute('aria-label', msg.removeImageLabel)
        removeBtn.dataset.testid = `remove-image-${img.id}`
        removeBtn.dataset.cardAction = 'true'
        removeBtn.addEventListener('click', (event) => {
          event.stopPropagation()
          if (target === 'composer') {
            void controller.removeComposerImage(img.id)
          } else {
            void controller.removeDraftImage(target, img.id)
          }
        })
        tile.appendChild(removeBtn)
      }

      container.appendChild(tile)
    }

    if (layoutInfo.overflowCount > 0) {
      const moreTile = document.createElement('button')
      moreTile.type = 'button'
      moreTile.className = 'thumb-tile thumb-more'
      moreTile.dataset.testid = `thumb-more-${target}`
      moreTile.dataset.cardAction = 'true'
      moreTile.textContent = `+${layoutInfo.overflowCount}`
      moreTile.title = msg.imageCounter(layoutInfo.visible.length + 1, images.length)
      moreTile.addEventListener('click', (event) => {
        event.stopPropagation()
        void controller.openViewer(target, layoutInfo.visible.length)
      })
      container.appendChild(moreTile)
    }

    for (let u = 0; u < uploadingCount; u += 1) {
      const placeholder = document.createElement('div')
      placeholder.className = 'thumb-tile thumb-uploading skeleton'
      placeholder.dataset.testid = `upload-placeholder-${target}`
      placeholder.setAttribute('aria-hidden', 'true')
      container.appendChild(placeholder)
    }

    slot.replaceChildren(container)
  }

  // 1. Persistent top composer (never recreated during typing to preserve focus & IME)
  const composerBox = document.createElement('section')
  composerBox.className = 'composer-box'
  composerBox.dataset.testid = 'composer-box'

  const composerTextarea = document.createElement('textarea')
  composerTextarea.className = 'plain-textarea composer-input'
  composerTextarea.rows = 3
  composerTextarea.maxLength = MAX_DRAFT_LENGTH
  composerTextarea.dataset.testid = 'composer'

  composerTextarea.addEventListener('input', () => {
    autoSizeTextarea(composerTextarea)
    controller.onComposerChange(composerTextarea.value)
  })
  composerTextarea.addEventListener('focus', () => {
    composerBox.classList.add('is-focused')
  })
  composerTextarea.addEventListener('blur', () => {
    composerBox.classList.remove('is-focused')
  })
  composerTextarea.addEventListener('paste', (event) => {
    const imageFiles = extractImageFiles(event.clipboardData)
    if (imageFiles.length > 0) {
      event.preventDefault()
      handleIncomingFiles('composer', imageFiles)
    }
  })
  attachDropZone(composerBox, (imageFiles) => {
    handleIncomingFiles('composer', imageFiles)
  })

  const composerThumbsSlot = document.createElement('div')
  composerThumbsSlot.className = 'thumbs-slot'
  composerThumbsSlot.dataset.slot = 'composer-thumbs'

  const composerNoticeSlot = document.createElement('div')
  composerNoticeSlot.className = 'notice-slot'

  const composerFoot = document.createElement('div')
  composerFoot.className = 'composer-foot'

  const composerStatusEl = document.createElement('span')
  composerStatusEl.className = 'status-text grow'
  composerStatusEl.dataset.testid = 'composer-status'

  const parkBtn = createButton({
    label: '',
    icon: 'park',
    className: 'btn btn-solid',
    testId: 'park-button',
    onClick: () => {
      void controller.park()
    }
  })
  const parkLabelSpan = parkBtn.querySelector('.btn-label') as HTMLSpanElement

  composerFoot.append(composerStatusEl, parkBtn)

  const composerErrorWrap = document.createElement('div')
  composerErrorWrap.className = 'card-callout-wrap'
  composerErrorWrap.hidden = true

  const composerErrorCallout = document.createElement('div')
  composerErrorCallout.className = 'callout is-danger'
  composerErrorCallout.dataset.testid = 'composer-save-error'
  composerErrorCallout.setAttribute('role', 'alert')

  const composerErrorRow = document.createElement('div')
  composerErrorRow.className = 'callout-row'
  const composerErrorText = document.createElement('span')
  composerErrorText.className = 'callout-text'
  const retryComposerBtn = createButton({
    label: '',
    className: 'btn btn-xs',
    testId: 'retry-composer-save',
    onClick: () => {
      void controller.retryComposerSave()
    }
  })
  const retryComposerLabel = retryComposerBtn.querySelector('.btn-label') as HTMLSpanElement
  composerErrorRow.append(composerErrorText, retryComposerBtn)
  composerErrorCallout.appendChild(composerErrorRow)
  composerErrorWrap.appendChild(composerErrorCallout)

  composerBox.append(
    composerTextarea,
    composerThumbsSlot,
    composerNoticeSlot,
    composerFoot,
    composerErrorWrap
  )

  // 2. Dynamic body container & Lightbox viewer overlay slot
  const bodyEl = document.createElement('div')
  bodyEl.className = 'panel-body'

  // Persistent ready-mode slots so the active edit <textarea> is NEVER detached during typing/IME!
  const readyContainer = document.createElement('div')
  readyContainer.className = 'panel-body'
  const noticeSlot = document.createElement('div')
  const parkedHeaderSlot = document.createElement('div')
  const parkedListSlot = document.createElement('div')
  const parkedListEl = document.createElement('div')
  parkedListEl.className = 'parked-list'
  parkedListEl.dataset.testid = 'parked-list'
  const separatorEl = document.createElement('div')
  separatorEl.className = 'separator'
  const deletedSlot = document.createElement('div')
  readyContainer.append(noticeSlot, parkedHeaderSlot, parkedListSlot, separatorEl, deletedSlot)

  const viewerSlot = document.createElement('div')
  viewerSlot.className = 'viewer-slot'
  viewerSlot.dataset.slot = 'viewer'

  root.append(composerBox, bodyEl, viewerSlot)

  // Outside click collapses active edit card (21 V5 §1, H-03)
  const onDocumentClick = (event: MouseEvent): void => {
    if (latestState.viewer !== null) return
    const editingId = latestState.editingId
    if (editingId === null) return
    const target = event.target as HTMLElement | null
    if (!target) return
    const insideActiveCard = target.closest(`[data-card-id="${CSS.escape(editingId)}"]`)
    if (insideActiveCard) return
    // Clicking another card's body or action buttons handles flushing via its own handler.
    if (target.closest('[data-card-action="true"]')) return
    void controller.collapseEdit()
  }
  document.addEventListener('click', onDocumentClick)

  // Keyboard navigation in lightbox viewer (Esc closes, Left/Right navigates)
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (latestState.viewer === null) return
    if (event.key === 'Escape') {
      event.preventDefault()
      controller.closeViewer()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      void controller.viewerPrev()
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      void controller.viewerNext()
    }
  }
  document.addEventListener('keydown', onDocumentKeyDown)

  function createEditCard(item: DraftItem, state: PanelState, msg: Messages): EditCardParts {
    const card = document.createElement('article')
    card.className = 'card is-editing'
    card.dataset.cardId = item.id
    card.dataset.mode = 'edit'
    card.dataset.testid = `draft-card-${item.id}`

    const textarea = document.createElement('textarea')
    textarea.className = 'plain-textarea card-editor'
    textarea.maxLength = MAX_DRAFT_LENGTH
    textarea.value = item.text
    textarea.placeholder = msg.editPlaceholderV5
    textarea.setAttribute('aria-label', msg.draftContentLabel)
    textarea.dataset.testid = `edit-textarea-${item.id}`

    textarea.addEventListener('input', () => {
      autoSizeTextarea(textarea)
      controller.onEditChange(item.id, textarea.value)
    })
    textarea.addEventListener('paste', (event) => {
      const imageFiles = extractImageFiles(event.clipboardData)
      if (imageFiles.length > 0) {
        event.preventDefault()
        handleIncomingFiles(item.id, imageFiles)
      }
    })
    attachDropZone(card, (imageFiles) => {
      handleIncomingFiles(item.id, imageFiles)
    })

    const thumbsSlot = document.createElement('div')
    thumbsSlot.className = 'thumbs-slot'
    thumbsSlot.dataset.slot = 'card-thumbs'

    const noticeSlotEl = document.createElement('div')
    noticeSlotEl.className = 'notice-slot'

    const errorWrap = document.createElement('div')
    errorWrap.className = 'card-callout-wrap'
    errorWrap.hidden = true

    const errorCallout = document.createElement('div')
    errorCallout.className = 'callout is-danger'
    errorCallout.dataset.testid = `edit-save-error-${item.id}`
    errorCallout.setAttribute('role', 'alert')

    const errorRow = document.createElement('div')
    errorRow.className = 'callout-row'
    const errorTextEl = document.createElement('span')
    errorTextEl.className = 'callout-text'
    const retryBtn = createButton({
      label: msg.retrySaveButton,
      className: 'btn btn-xs',
      testId: `retry-edit-save-${item.id}`,
      onClick: () => {
        void controller.retryEditSave()
      }
    })
    errorRow.append(errorTextEl, retryBtn)
    errorCallout.appendChild(errorRow)
    errorWrap.appendChild(errorCallout)

    const foot = document.createElement('div')
    foot.className = 'card-foot'

    const statusEl = document.createElement('span')
    statusEl.className = 'status-text grow'
    statusEl.dataset.testid = `edit-status-${item.id}`

    const actions = document.createElement('div')
    actions.className = 'card-foot-actions'

    const copyState = getCopyButtonStateForItem(item, state.copyStepByDraftId[item.id] ?? 0, msg)
    const copyBtn = createButton({
      label: copyState.label,
      shortLabel: copyState.shortLabel,
      icon: 'copy',
      className: 'btn btn-copy',
      title: copyState.label,
      testId: `copy-button-${item.id}`,
      onClick: () => {
        void controller.copyNextStep(item.id)
      }
    })
    copyBtn.dataset.cardAction = 'true'

    const doneBtn = createButton({
      label: msg.doneButton,
      className: 'btn btn-solid',
      testId: `done-button-${item.id}`,
      onClick: () => {
        void controller.collapseEdit()
      }
    })
    doneBtn.dataset.cardAction = 'true'

    actions.append(copyBtn, doneBtn)
    foot.append(statusEl, actions)
    card.append(textarea, thumbsSlot, noticeSlotEl, errorWrap, foot)

    return {
      root: card,
      textarea,
      statusEl,
      errorWrap,
      errorTextEl,
      retryBtn,
      copyBtn,
      doneBtn,
      thumbsSlot,
      noticeSlot: noticeSlotEl
    }
  }

  function updateEditCard(
    parts: EditCardParts,
    item: DraftItem,
    state: PanelState,
    editSaveState: PanelState['editSaveState'],
    errorReason: EditSaveErrorReason | null,
    msg: Messages
  ): void {
    parts.root.classList.toggle('is-error', editSaveState === 'error')
    parts.textarea.placeholder = msg.editPlaceholderV5
    parts.textarea.setAttribute('aria-label', msg.draftContentLabel)
    if (parts.textarea.value !== item.text) {
      parts.textarea.value = item.text
    }

    renderThumbsIntoSlot(parts.thumbsSlot, {
      target: item.id,
      text: item.text,
      images: item.images ?? [],
      mode: 'edit',
      uploadingCount: state.draftUploadingCount[item.id] ?? 0,
      state,
      msg
    })

    const cardNotice = state.cardNotices[item.id]
    if (cardNotice) {
      parts.noticeSlot.replaceChildren(
        buildCardNoticeCallout(
          cardNotice,
          msg,
          (imageId) => {
            void controller.saveAsImage(imageId)
          },
          `card-${item.id}`
        )
      )
    } else {
      parts.noticeSlot.replaceChildren()
    }

    let statusText = ''
    if (editSaveState === 'saving') {
      statusText = msg.saving
    } else if (editSaveState === 'saved') {
      statusText = msg.saved
    } else if (editSaveState === 'error') {
      statusText = msg.unsaved
    }
    parts.statusEl.textContent = statusText
    parts.statusEl.classList.toggle('is-saved', editSaveState === 'saved')
    parts.statusEl.classList.toggle('is-error', editSaveState === 'error')

    const showError = editSaveState === 'error'
    parts.errorWrap.hidden = !showError
    if (showError) {
      parts.errorTextEl.textContent =
        errorReason === 'budgetFull' ? msg.budgetFullEditNotice : msg.saveFailedText
      const retryLabel = parts.retryBtn.querySelector('.btn-label')
      if (retryLabel) retryLabel.textContent = msg.retrySaveButton
    }

    const copyState = getCopyButtonStateForItem(item, state.copyStepByDraftId[item.id] ?? 0, msg)
    updateCopyButton(parts.copyBtn, copyState)

    const doneLabel = parts.doneBtn.querySelector('.btn-label')
    if (doneLabel) doneLabel.textContent = msg.doneButton
  }

  function buildCopyFailedCard(item: DraftItem, msg: Messages): HTMLElement {
    const card = document.createElement('article')
    card.className = 'card'
    card.dataset.cardId = item.id
    card.dataset.mode = 'copyFailed'
    card.dataset.testid = `draft-card-${item.id}`

    const textarea = document.createElement('textarea')
    textarea.className = 'plain-textarea copy-fallback-textarea'
    textarea.rows = 4
    textarea.maxLength = MAX_DRAFT_LENGTH
    textarea.readOnly = true
    textarea.value = item.text
    textarea.setAttribute('aria-label', msg.draftContentLabel)
    textarea.dataset.testid = `copy-fallback-textarea-${item.id}`

    const calloutWrap = document.createElement('div')
    calloutWrap.className = 'card-callout-wrap'

    const callout = document.createElement('div')
    callout.className = 'callout is-warning'
    callout.dataset.testid = `copy-failed-callout-${item.id}`
    callout.setAttribute('role', 'alert')

    const textEl = document.createElement('div')
    textEl.className = 'callout-text'
    textEl.textContent = msg.copyFailedMessage

    const btnRow = document.createElement('div')
    btnRow.className = 'row row-wrap'

    const confirmBtn = createButton({
      label: msg.manualCopyDone,
      className: 'btn btn-solid',
      testId: `manual-copy-done-${item.id}`,
      onClick: () => {
        void controller.confirmManualCopy(item.id)
      }
    })
    confirmBtn.dataset.cardAction = 'true'

    const cancelBtn = createButton({
      label: msg.cancelButton,
      className: 'btn btn-ghost',
      testId: `cancel-manual-copy-${item.id}`,
      onClick: () => {
        controller.cancelManualCopy()
      }
    })
    cancelBtn.dataset.cardAction = 'true'

    btnRow.append(confirmBtn, cancelBtn)
    callout.append(textEl, btnRow)
    calloutWrap.appendChild(callout)
    card.append(textarea, calloutWrap)
    return card
  }

  function buildViewCard(item: DraftItem, state: PanelState, msg: Messages): HTMLElement {
    const card = document.createElement('article')
    card.className = item.copiedAt !== undefined ? 'card is-copied' : 'card'
    card.dataset.cardId = item.id
    card.dataset.mode = 'view'
    card.dataset.testid = `draft-card-${item.id}`

    const hasText = item.text.trim().length > 0
    const images = item.images ?? []

    if (hasText || images.length === 0) {
      const body = document.createElement('div')
      body.className = 'card-body'
      body.tabIndex = 0
      body.setAttribute('role', 'button')
      body.setAttribute('aria-label', msg.clickToEdit)
      body.title = msg.clickToEdit
      body.dataset.testid = `draft-body-${item.id}`
      body.dataset.cardAction = 'true'
      body.textContent = item.text

      body.addEventListener('click', (event) => {
        const offset = getClickTextOffset(body, event.clientX, event.clientY)
        pendingCursor = { id: item.id, offset }
        void controller.startEdit(item.id)
      })
      body.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          pendingCursor = { id: item.id, offset: null }
          void controller.startEdit(item.id)
        }
      })
      card.appendChild(body)
    }

    const thumbsSlot = document.createElement('div')
    thumbsSlot.className = 'thumbs-slot'
    thumbsSlot.dataset.slot = 'card-thumbs'
    renderThumbsIntoSlot(thumbsSlot, {
      target: item.id,
      text: item.text,
      images,
      mode: 'view',
      uploadingCount: state.draftUploadingCount[item.id] ?? 0,
      state,
      msg
    })
    card.appendChild(thumbsSlot)

    const cardNotice = state.cardNotices[item.id]
    if (cardNotice) {
      card.appendChild(
        buildCardNoticeCallout(
          cardNotice,
          msg,
          (imageId) => {
            void controller.saveAsImage(imageId)
          },
          `card-${item.id}`
        )
      )
    }

    const foot = document.createElement('div')
    foot.className = 'card-foot'

    const metaGroup = document.createElement('div')
    metaGroup.className = 'card-foot-meta grow'
    if (!hasText && images.length > 0) {
      // Allow clicking meta area on image-only cards to enter edit mode (add text / remove image).
      metaGroup.classList.add('is-clickable-edit')
      metaGroup.tabIndex = 0
      metaGroup.setAttribute('role', 'button')
      metaGroup.title = msg.clickToEdit
      metaGroup.setAttribute('aria-label', msg.clickToEdit)
      metaGroup.dataset.cardAction = 'true'
      metaGroup.addEventListener('click', () => {
        pendingCursor = { id: item.id, offset: 0 }
        void controller.startEdit(item.id)
      })
      metaGroup.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          pendingCursor = { id: item.id, offset: 0 }
          void controller.startEdit(item.id)
        }
      })
    }

    const timeEl = document.createElement('span')
    timeEl.className = 'meta-text'
    timeEl.textContent = formatRelativeTime(item.parkedAt, state.now, state.locale)
    metaGroup.appendChild(timeEl)

    if (item.copiedAt !== undefined) {
      const badge = document.createElement('span')
      badge.className = 'badge is-success'
      badge.dataset.testid = `copied-badge-${item.id}`
      badge.textContent = msg.copiedBadge(formatRelativeTime(item.copiedAt, state.now, state.locale))
      metaGroup.appendChild(badge)
    }

    const actions = document.createElement('div')
    actions.className = 'card-foot-actions'

    const copyState = getCopyButtonStateForItem(item, state.copyStepByDraftId[item.id] ?? 0, msg)
    const copyBtn = createButton({
      label: copyState.label,
      shortLabel: copyState.shortLabel,
      icon: 'copy',
      className: 'btn btn-copy',
      title: copyState.label,
      ariaLabel: copyState.label,
      testId: `copy-button-${item.id}`,
      onClick: () => {
        void controller.copyNextStep(item.id)
      }
    })
    copyBtn.dataset.cardAction = 'true'

    const deleteBtn = createButton({
      icon: 'trash',
      className: 'icon-btn',
      title: msg.deleteLabel,
      ariaLabel: msg.deleteLabel,
      testId: `delete-button-${item.id}`,
      onClick: () => {
        void controller.deleteItem(item.id)
      }
    })
    deleteBtn.dataset.cardAction = 'true'

    actions.append(copyBtn, deleteBtn)
    foot.append(metaGroup, actions)
    card.appendChild(foot)
    return card
  }

  function updateComposer(state: PanelState, msg: Messages): void {
    const composerDisabled = state.loadState !== 'ready'
    composerTextarea.placeholder = msg.composerPlaceholderV5
    composerTextarea.setAttribute('aria-label', msg.composerLabel)
    composerTextarea.disabled = composerDisabled
    if (composerTextarea.value !== state.composerText) {
      composerTextarea.value = state.composerText
      autoSizeTextarea(composerTextarea)
    }

    renderThumbsIntoSlot(composerThumbsSlot, {
      target: 'composer',
      text: state.composerText,
      images: state.composerImages,
      mode: 'edit',
      uploadingCount: state.composerUploadingCount,
      state,
      msg
    })

    if (state.composerNotice !== null) {
      composerNoticeSlot.replaceChildren(
        buildCardNoticeCallout(
          state.composerNotice,
          msg,
          (imageId) => {
            void controller.saveAsImage(imageId)
          },
          'composer'
        )
      )
    } else {
      composerNoticeSlot.replaceChildren()
    }

    const hasContent = state.composerText.length > 0 || state.composerImages.length > 0
    let statusText: string
    if (state.composerSaveState === 'error') {
      statusText = msg.unsaved
    } else if (!hasContent) {
      statusText = msg.composerHintEmpty
    } else if (state.composerSaveState === 'saving') {
      statusText = msg.saving
    } else {
      statusText = msg.saved
    }

    composerStatusEl.textContent = statusText
    composerStatusEl.classList.toggle('is-error', state.composerSaveState === 'error')
    composerStatusEl.classList.toggle(
      'is-saved',
      state.composerSaveState === 'saved' && hasContent
    )
    composerBox.classList.toggle('is-error', state.composerSaveState === 'error')

    parkLabelSpan.textContent = msg.parkButton
    parkBtn.title = msg.parkButton
    parkBtn.disabled = composerDisabled || !canPark(state.composerText, state.composerImages)

    const showError = state.composerSaveState === 'error'
    composerErrorWrap.hidden = !showError
    if (showError) {
      composerErrorText.textContent = msg.saveFailedText
      retryComposerLabel.textContent = msg.retrySaveButton
    }
  }

  function renderViewer(state: PanelState, msg: Messages): void {
    const viewer = state.viewer
    if (viewer === null) {
      viewerSlot.replaceChildren()
      return
    }

    const images =
      viewer.target === 'composer'
        ? state.composerImages
        : (state.drafts.items.find((item) => item.id === viewer.target)?.images ?? [])
    const img = images[viewer.imageIndex]
    if (!img) {
      viewerSlot.replaceChildren()
      return
    }

    const overlay = document.createElement('div')
    overlay.className = 'viewer-overlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', msg.imageCounter(viewer.imageIndex + 1, images.length))
    overlay.dataset.testid = 'image-viewer'
    overlay.dataset.cardAction = 'true'

    // Top bar
    const topBar = document.createElement('div')
    topBar.className = 'viewer-bar'

    const counter = document.createElement('span')
    counter.className = 'viewer-counter'
    counter.dataset.testid = 'viewer-counter'
    counter.textContent = msg.imageCounter(viewer.imageIndex + 1, images.length)

    const meta = document.createElement('span')
    meta.className = 'meta-text'
    meta.dataset.testid = 'viewer-meta'
    meta.textContent = `${img.w}×${img.h} · ${formatImageSize(img.bytes)}`

    const spacerTop = document.createElement('span')
    spacerTop.className = 'grow'

    const closeBtn = createButton({
      label: msg.closeButton,
      className: 'btn btn-ghost',
      testId: 'viewer-close',
      onClick: () => {
        controller.closeViewer()
      }
    })
    topBar.append(counter, meta, spacerTop, closeBtn)

    // Center stage
    const stage = document.createElement('div')
    stage.className = 'viewer-stage'

    if (viewer.loading) {
      const sk = document.createElement('div')
      sk.className = 'viewer-loading skeleton'
      sk.dataset.testid = 'viewer-loading'
      stage.appendChild(sk)
    } else if (viewer.missing || !isSafeImageSrc(viewer.fullUrl)) {
      const missingEl = document.createElement('div')
      missingEl.className = 'viewer-missing'
      missingEl.dataset.testid = 'viewer-missing'
      missingEl.textContent = msg.missingImage
      stage.appendChild(missingEl)
    } else {
      const imgEl = document.createElement('img')
      imgEl.className = 'viewer-img'
      imgEl.src = viewer.fullUrl
      imgEl.alt = msg.imageCounter(viewer.imageIndex + 1, images.length)
      imgEl.dataset.testid = 'viewer-image'
      stage.appendChild(imgEl)
    }

    overlay.append(topBar, stage)

    // Optional inline viewer notice
    if (viewer.notice !== null) {
      overlay.appendChild(
        buildCardNoticeCallout(
          viewer.notice,
          msg,
          () => {
            void controller.saveViewerImage()
          },
          'viewer'
        )
      )
    }

    // Bottom action bar
    const bottomBar = document.createElement('div')
    bottomBar.className = 'viewer-bar'

    const copyImgBtn = createButton({
      label: msg.copyImageOnly,
      icon: 'copy',
      className: 'btn',
      testId: 'viewer-copy',
      onClick: () => {
        void controller.copyViewerImage()
      }
    })
    copyImgBtn.disabled = viewer.missing

    const saveImgBtn = createButton({
      label: msg.saveAsButton,
      icon: 'save',
      className: 'btn btn-ghost',
      testId: 'viewer-save',
      onClick: () => {
        void controller.saveViewerImage()
      }
    })
    saveImgBtn.disabled = viewer.missing

    const spacerBottom = document.createElement('span')
    spacerBottom.className = 'grow'

    bottomBar.append(copyImgBtn, saveImgBtn, spacerBottom)

    if (images.length > 1) {
      const prevBtn = createButton({
        label: msg.prevImage,
        className: 'btn btn-ghost',
        testId: 'viewer-prev',
        onClick: () => {
          void controller.viewerPrev()
        }
      })
      const nextBtn = createButton({
        label: msg.nextImage,
        className: 'btn btn-ghost',
        testId: 'viewer-next',
        onClick: () => {
          void controller.viewerNext()
        }
      })
      bottomBar.append(prevBtn, nextBtn)
    }

    overlay.appendChild(bottomBar)
    viewerSlot.replaceChildren(overlay)
  }

  function renderLoading(msg: Messages): void {
    const wrap = document.createElement('div')
    wrap.className = 'loading-state'
    wrap.dataset.testid = 'loading-state'

    const sk1 = document.createElement('div')
    sk1.className = 'skeleton skeleton-block'
    sk1.setAttribute('aria-hidden', 'true')

    const sk2 = document.createElement('div')
    sk2.className = 'skeleton skeleton-line'
    sk2.setAttribute('aria-hidden', 'true')

    const text = document.createElement('div')
    text.className = 'meta-text'
    text.dataset.testid = 'loading-text'
    text.textContent = msg.loadingText

    wrap.append(sk1, sk2, text)
    bodyEl.replaceChildren(wrap)
  }

  function renderLoadError(msg: Messages): void {
    const callout = document.createElement('div')
    callout.className = 'callout is-danger'
    callout.dataset.testid = 'load-error'
    callout.setAttribute('role', 'alert')

    const text = document.createElement('div')
    text.className = 'callout-text'
    text.textContent = msg.loadFailedText

    const row = document.createElement('div')
    row.className = 'row'
    const retryBtn = createButton({
      label: msg.retryButton,
      className: 'btn',
      testId: 'retry-load',
      onClick: () => {
        void controller.retryLoad()
      }
    })
    row.appendChild(retryBtn)

    callout.append(text, row)
    bodyEl.replaceChildren(callout)
  }

  function renderReady(state: PanelState, msg: Messages): void {
    if (bodyEl.firstElementChild !== readyContainer || bodyEl.childElementCount !== 1) {
      bodyEl.replaceChildren(readyContainer)
    }

    // 1. Top notice banner (avoid duplicating a copy notice already shown inside the card)
    const hideDuplicateCopiedBanner =
      state.notice !== null &&
      state.notice.kind === 'copied' &&
      state.notice.draftId !== undefined &&
      state.cardNotices[state.notice.draftId] !== undefined

    if (state.notice !== null && !hideDuplicateCopiedBanner) {
      const noticeEl = document.createElement('div')
      noticeEl.className = state.notice.tone === 'danger' ? 'callout is-danger' : 'callout'
      noticeEl.dataset.testid = 'top-notice'
      noticeEl.setAttribute('role', state.notice.tone === 'danger' ? 'alert' : 'status')

      const row = document.createElement('div')
      row.className = 'callout-row'

      const textEl = document.createElement('span')
      textEl.className = 'callout-text'
      textEl.textContent = renderNoticeText(state.notice, msg)
      row.appendChild(textEl)

      if (state.notice.canUndo && state.canUndo) {
        const undoBtn = createButton({
          label: msg.undoButton,
          className: 'btn btn-xs',
          testId: 'undo-button',
          onClick: () => {
            void controller.undo()
          }
        })
        undoBtn.dataset.cardAction = 'true'
        row.appendChild(undoBtn)
      }

      noticeEl.appendChild(row)
      noticeSlot.hidden = false
      noticeSlot.replaceChildren(noticeEl)
    } else {
      noticeSlot.hidden = true
      noticeSlot.replaceChildren()
    }

    // 2. Parked header
    const parkedCount = countParked(state.drafts)
    const copiedCount = countCopied(state.drafts)

    const header = document.createElement('div')
    header.className = 'section-header'
    header.dataset.testid = 'parked-header'

    const titleGroup = document.createElement('div')
    titleGroup.className = 'section-title-group'

    const heading = document.createElement('span')
    heading.className = 'section-title'
    heading.textContent = msg.parkedHeading

    const countBadge = document.createElement('span')
    countBadge.className = 'badge'
    countBadge.dataset.testid = 'parked-count'
    countBadge.textContent = String(parkedCount)

    titleGroup.append(heading, countBadge)
    header.appendChild(titleGroup)

    if (copiedCount >= 1) {
      const clearBtn = createButton({
        label: msg.clearCopied(copiedCount),
        className: 'btn btn-ghost btn-xs',
        title: msg.clearCopiedTooltip,
        testId: 'clear-copied-button',
        onClick: () => {
          void controller.clearCopied()
        }
      })
      clearBtn.dataset.cardAction = 'true'
      header.appendChild(clearBtn)
    }
    parkedHeaderSlot.replaceChildren(header)

    // 3. Parked drafts list or empty state (reconcile in place to preserve edit textarea focus & IME!)
    let justEnteredEdit: EditCardParts | null = null
    if (state.drafts.items.length === 0) {
      activeEditCard = null
      parkedListEl.replaceChildren()
      const empty = document.createElement('div')
      empty.className = 'empty-state'
      empty.dataset.testid = 'empty-state'
      empty.textContent = msg.emptyState
      parkedListSlot.replaceChildren(empty)
    } else {
      if (parkedListSlot.firstElementChild !== parkedListEl || parkedListSlot.childElementCount !== 1) {
        parkedListSlot.replaceChildren(parkedListEl)
      }

      let keptActiveEdit = false
      const desiredNodes: HTMLElement[] = []

      for (const item of state.drafts.items) {
        if (state.copyFailedId === item.id) {
          desiredNodes.push(buildCopyFailedCard(item, msg))
          continue
        }

        if (state.editingId === item.id) {
          keptActiveEdit = true
          if (activeEditCard && activeEditCard.id === item.id) {
            updateEditCard(
              activeEditCard.parts,
              item,
              state,
              state.editSaveState,
              state.editSaveErrorReason,
              msg
            )
            desiredNodes.push(activeEditCard.parts.root)
          } else {
            const parts = createEditCard(item, state, msg)
            updateEditCard(
              parts,
              item,
              state,
              state.editSaveState,
              state.editSaveErrorReason,
              msg
            )
            activeEditCard = { id: item.id, parts }
            justEnteredEdit = parts
            desiredNodes.push(parts.root)
          }
          continue
        }

        desiredNodes.push(buildViewCard(item, state, msg))
      }

      if (!keptActiveEdit) {
        activeEditCard = null
      }

      // Reconcile children in place without detaching an already-mounted active edit card!
      const desiredSet = new Set<Node>(desiredNodes)
      let cursor: ChildNode | null = parkedListEl.firstChild
      while (cursor !== null) {
        const next: ChildNode | null = cursor.nextSibling
        if (!desiredSet.has(cursor)) {
          parkedListEl.removeChild(cursor)
        }
        cursor = next
      }

      for (let i = 0; i < desiredNodes.length; i += 1) {
        const node = desiredNodes[i]
        const currentAtPos = parkedListEl.childNodes[i] ?? null
        if (currentAtPos !== node) {
          parkedListEl.insertBefore(node, currentAtPos)
        }
      }
    }

    // 4. Recently Deleted collapsible (text + image badge only, NO thumbnails per 21 V5 §6)
    const deletedSection = document.createElement('section')
    deletedSection.className = 'deleted-section'
    deletedSection.dataset.testid = 'recently-deleted'

    const toggleBtn = document.createElement('button')
    toggleBtn.type = 'button'
    toggleBtn.className = 'deleted-toggle'
    toggleBtn.setAttribute('aria-expanded', String(state.recentlyDeletedOpen))
    toggleBtn.dataset.testid = 'recently-deleted-toggle'
    toggleBtn.appendChild(createSvgIcon('chevron'))
    const toggleLabel = document.createElement('span')
    toggleLabel.textContent = `${msg.recentlyDeletedTitle} (${state.drafts.deleted.length})`
    toggleBtn.appendChild(toggleLabel)
    toggleBtn.addEventListener('click', () => {
      controller.setRecentlyDeletedOpen(!state.recentlyDeletedOpen)
    })
    deletedSection.appendChild(toggleBtn)

    if (state.recentlyDeletedOpen) {
      const deletedBody = document.createElement('div')
      deletedBody.className = 'deleted-body'

      if (state.drafts.deleted.length === 0) {
        const emptyDel = document.createElement('div')
        emptyDel.className = 'deleted-empty'
        emptyDel.dataset.testid = 'recently-deleted-empty'
        emptyDel.textContent = msg.recentlyDeletedEmpty
        deletedBody.appendChild(emptyDel)
      } else {
        const delList = document.createElement('div')
        delList.className = 'deleted-list'
        delList.dataset.testid = 'recently-deleted-list'

        for (const del of state.drafts.deleted) {
          const row = document.createElement('div')
          row.className = 'deleted-item'
          row.dataset.testid = `deleted-item-${del.id}`

          const info = document.createElement('div')
          info.className = 'deleted-item-info'

          const preview = document.createElement('div')
          preview.className = 'deleted-item-preview'
          preview.textContent = getDeletedPreviewText(del, state.locale, msg)

          const meta = document.createElement('div')
          meta.className = 'deleted-item-meta'
          meta.textContent = msg.deletedAt(formatRelativeTime(del.deletedAt, state.now, state.locale))

          info.append(preview, meta)

          const restoreBtn = createButton({
            label: msg.restoreButton,
            className: 'btn btn-xs',
            testId: `restore-button-${del.id}`,
            onClick: () => {
              void controller.restore(del.id)
            }
          })
          restoreBtn.dataset.cardAction = 'true'

          row.append(info, restoreBtn)
          delList.appendChild(row)
        }
        deletedBody.appendChild(delList)
      }

      const footer = document.createElement('div')
      footer.className = 'deleted-footer'
      footer.dataset.testid = 'recently-deleted-footer'
      footer.textContent = msg.recentlyDeletedFooterV5
      deletedBody.appendChild(footer)

      deletedSection.appendChild(deletedBody)
    }

    deletedSlot.replaceChildren(deletedSection)

    if (activeEditCard !== null) {
      autoSizeTextarea(activeEditCard.parts.textarea)
    }

    if (justEnteredEdit !== null) {
      const ta = justEnteredEdit.textarea
      autoSizeTextarea(ta)
      ta.focus()
      const offset =
        pendingCursor && pendingCursor.id === state.editingId && pendingCursor.offset !== null
          ? Math.max(0, Math.min(pendingCursor.offset, ta.value.length))
          : ta.value.length
      ta.setSelectionRange(offset, offset)
      pendingCursor = null
    }
  }

  const update = (state: PanelState): void => {
    latestState = state
    const msg = getMessages(state.locale)
    document.documentElement.lang = msg.locale === 'zh' ? 'zh-CN' : 'en'
    updateComposer(state, msg)

    if (state.loadState === 'loading') {
      activeEditCard = null
      renderLoading(msg)
      renderViewer(state, msg)
      return
    }
    if (state.loadState === 'loadError') {
      activeEditCard = null
      renderLoadError(msg)
      renderViewer(state, msg)
      return
    }
    renderReady(state, msg)
    renderViewer(state, msg)
  }

  update(latestState)

  return {
    update,
    dispose(): void {
      document.removeEventListener('click', onDocumentClick)
      document.removeEventListener('keydown', onDocumentKeyDown)
      activeEditCard = null
    }
  }
}
