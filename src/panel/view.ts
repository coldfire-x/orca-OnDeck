import { formatRelativeTime, getMessages, type Messages } from '../i18n'
import {
  MAX_DRAFT_LENGTH,
  canPark,
  countCopied,
  countParked,
  getDraftPreviewLabel,
  getFirstLinePreview,
  type DeletedDraftItem,
  type DraftItem
} from '../model'
import {
  renderNoticeText,
  type EditSaveErrorReason,
  type PanelController,
  type PanelState
} from './controller'

const SVG_NS = 'http://www.w3.org/2000/svg'
const MAX_EDITOR_HEIGHT_PX = 300

type IconKind = 'park' | 'copy' | 'trash' | 'chevron'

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
  }

  return svg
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
  btn.addEventListener('click', options.onClick)
  return btn
}

interface EditCardRefs {
  root: HTMLElement
  textarea: HTMLTextAreaElement
  statusEl: HTMLSpanElement
  errorWrap: HTMLDivElement
  errorTextEl: HTMLSpanElement
  retryBtn: HTMLButtonElement
  copyBtn: HTMLButtonElement
  doneBtn: HTMLButtonElement
  thumbsSlot: HTMLDivElement
}

export interface PanelView {
  update(state: PanelState): void
  dispose(): void
}

export function createPanelView(root: HTMLElement, controller: PanelController): PanelView {
  let latestState = controller.getState()
  let pendingCursor: { id: string; offset: number | null } | null = null
  let activeEditCard: { id: string; refs: EditCardRefs } | null = null

  root.replaceChildren()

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

  const composerThumbsSlot = document.createElement('div')
  composerThumbsSlot.className = 'thumbs-slot'
  composerThumbsSlot.dataset.slot = 'composer-thumbs'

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

  composerBox.append(composerTextarea, composerThumbsSlot, composerFoot, composerErrorWrap)

  // 2. Dynamic body container & reserved W5 viewer overlay slot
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

  function createEditCard(item: DraftItem, msg: Messages): EditCardRefs {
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

    const thumbsSlot = document.createElement('div')
    thumbsSlot.className = 'thumbs-slot'
    thumbsSlot.dataset.slot = 'card-thumbs'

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

    const copyBtn = createButton({
      label: msg.copyButton,
      icon: 'copy',
      className: 'btn btn-copy',
      title: msg.copyButton,
      testId: `copy-button-${item.id}`,
      onClick: () => {
        void controller.copyDraft(item.id)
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
    card.append(textarea, thumbsSlot, errorWrap, foot)

    return {
      root: card,
      textarea,
      statusEl,
      errorWrap,
      errorTextEl,
      retryBtn,
      copyBtn,
      doneBtn,
      thumbsSlot
    }
  }

  function updateEditCard(
    refs: EditCardRefs,
    item: DraftItem,
    editSaveState: PanelState['editSaveState'],
    errorReason: EditSaveErrorReason | null,
    msg: Messages
  ): void {
    refs.root.classList.toggle('is-error', editSaveState === 'error')
    refs.textarea.placeholder = msg.editPlaceholderV5
    refs.textarea.setAttribute('aria-label', msg.draftContentLabel)
    if (refs.textarea.value !== item.text) {
      refs.textarea.value = item.text
    }

    let statusText = ''
    if (editSaveState === 'saving') {
      statusText = msg.saving
    } else if (editSaveState === 'saved') {
      statusText = msg.saved
    } else if (editSaveState === 'error') {
      statusText = msg.unsaved
    }
    refs.statusEl.textContent = statusText
    refs.statusEl.classList.toggle('is-saved', editSaveState === 'saved')
    refs.statusEl.classList.toggle('is-error', editSaveState === 'error')

    const showError = editSaveState === 'error'
    refs.errorWrap.hidden = !showError
    if (showError) {
      refs.errorTextEl.textContent =
        errorReason === 'budgetFull' ? msg.budgetFullEditNotice : msg.saveFailedText
      const retryLabel = refs.retryBtn.querySelector('.btn-label')
      if (retryLabel) retryLabel.textContent = msg.retrySaveButton
    }

    const copyLabel = refs.copyBtn.querySelector('.btn-label')
    if (copyLabel) copyLabel.textContent = msg.copyButton
    refs.copyBtn.title = msg.copyButton

    const doneLabel = refs.doneBtn.querySelector('.btn-label')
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

    const body = document.createElement('div')
    body.className = 'card-body'
    body.tabIndex = 0
    body.setAttribute('role', 'button')
    body.setAttribute('aria-label', msg.clickToEdit)
    body.title = msg.clickToEdit
    body.dataset.testid = `draft-body-${item.id}`
    body.dataset.cardAction = 'true'

    if (item.text.length > 0) {
      body.textContent = item.text
    } else if ((item.images?.length ?? 0) > 0) {
      body.classList.add('card-body-muted')
      body.textContent = getDraftPreviewLabel(item, state.locale)
    }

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

    const thumbsSlot = document.createElement('div')
    thumbsSlot.className = 'thumbs-slot'
    thumbsSlot.dataset.slot = 'card-thumbs'

    const foot = document.createElement('div')
    foot.className = 'card-foot'

    const metaGroup = document.createElement('div')
    metaGroup.className = 'card-foot-meta grow'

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

    const copyBtn = createButton({
      label: msg.copyButton,
      icon: 'copy',
      className: 'btn btn-copy',
      title: msg.copyButton,
      testId: `copy-button-${item.id}`,
      onClick: () => {
        void controller.copyDraft(item.id)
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
    card.append(body, thumbsSlot, foot)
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

    // 1. Top notice banner
    if (state.notice !== null) {
      const noticeEl = document.createElement('div')
      noticeEl.className =
        state.notice.tone === 'danger' ? 'callout is-danger' : 'callout'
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
    let justEnteredEdit: EditCardRefs | null = null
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
              activeEditCard.refs,
              item,
              state.editSaveState,
              state.editSaveErrorReason,
              msg
            )
            desiredNodes.push(activeEditCard.refs.root)
          } else {
            const refs = createEditCard(item, msg)
            updateEditCard(refs, item, state.editSaveState, state.editSaveErrorReason, msg)
            activeEditCard = { id: item.id, refs }
            justEnteredEdit = refs
            desiredNodes.push(refs.root)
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

    // 4. Recently Deleted collapsible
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
      autoSizeTextarea(activeEditCard.refs.textarea)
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
      return
    }
    if (state.loadState === 'loadError') {
      activeEditCard = null
      renderLoadError(msg)
      return
    }
    renderReady(state, msg)
  }

  update(latestState)

  return {
    update,
    dispose(): void {
      document.removeEventListener('click', onDocumentClick)
      activeEditCard = null
    }
  }
}
