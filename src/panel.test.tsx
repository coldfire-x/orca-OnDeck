import { assert, describe, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { TestPanel } from 'orca/testing'
import * as panel from './panel'
import { AUTO_SAVE_DEBOUNCE_MS } from './panel'
import { getMessages } from './i18n'
import { MAX_DRAFT_LENGTH } from './model'

const NOW = Date.now()
const MIN = 60_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function assertClean(view: TestPanel, label = ''): void {
  const suffix = label ? ` (${label})` : ''
  assert.deepEqual(view.errors, [], `expected no errors${suffix}`)
  assert.deepEqual(view.warnings, [], `expected no warnings${suffix}`)
  assert.deepEqual(view.refusals, [], `expected no refusals${suffix}`)
}

function makeDraft(
  id: string,
  text: string,
  parkedAt: number,
  copiedAt?: number
): Record<string, JsonValue> {
  const item: Record<string, JsonValue> = {
    id,
    text,
    parkedAt,
    updatedAt: parkedAt
  }
  if (copiedAt !== undefined) {
    item.copiedAt = copiedAt
  }
  return item
}

function makeDraftsStorage(
  items: Record<string, JsonValue>[],
  deleted: Record<string, JsonValue>[] = []
): JsonValue {
  return {
    v: 1,
    items,
    deleted
  }
}

describe('On Deck panel (P-01 ~ P-22)', () => {
  test('P-01: loading state shows 2 skeletons, loading text, and disabled composer', async () => {
    // Verify loading state directly before storage read settles.
    const host = mockHost({
      capabilities: ['storage:own']
    })

    const view = await mount(panel, {
      host,
      locale: 'zh-CN',
      persisted: { plugin: { __checkPreview: { forceLoading: true } } }
    })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-01 loading')
    assert.equal(view.findAll({ type: 'Skeleton' }).length, 2)
    assert.ok(view.find({ text: msg.loadingText }), 'loading text should be visible')

    const composer = view.find({ testId: 'composer' })
    assert.ok(composer, 'composer should exist during loading')
    assert.equal(composer.disabled, true, 'composer must be disabled while loading')

    const parkBtn = view.find({ testId: 'park-button' })
    assert.ok(parkBtn)
    assert.equal(parkBtn.disabled, true, 'park button must be disabled while loading')

    await view.unmount()
  })

  test('P-02: storage read error shows danger Callout + Retry, disables composer, performs ZERO writes, and recovers on Retry', async () => {
    let shouldFail = true
    const host = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.keys': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { keys: [] }
        },
        'storage.get': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { value: null }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-02 load error')
    const errorCallout = view.find({ testId: 'load-error' })
    assert.ok(errorCallout, 'danger Callout should render on load error')
    assert.equal(errorCallout.props.tone, 'danger')
    assert.ok(errorCallout.text.includes(msg.loadFailedText))

    const composer = view.find({ testId: 'composer' })
    assert.ok(composer)
    assert.equal(composer.disabled, true, 'composer must be disabled on load error')

    // Security & safety invariant: ZERO storage writes on read error!
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('storage.delete'), [])

    // Retry succeeds on second attempt.
    shouldFail = false
    await view.press({ testId: 'retry-load' })
    await view.settled()

    assertClean(view, 'P-02 recovered')
    assert.equal(view.find({ testId: 'load-error' }), null)
    assert.equal(view.find({ testId: 'composer' })?.disabled, false)
    assert.ok(view.find({ testId: 'empty-state' }))
    assert.deepEqual(host.callsOf('storage.set'), [])

    await view.unmount()
  })

  test('P-03: corrupt storage backs up verbatim BEFORE resetting; failed backup leaves original key untouched', async () => {
    // Part A: Backup succeeds -> backup written strictly before drafts reset.
    const corruptRaw = { v: 9 } as unknown as JsonValue
    const hostOk = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: corruptRaw }
    })

    const viewOk = await mount(panel, { host: hostOk, locale: 'zh-CN' })
    assertClean(viewOk, 'P-03 backup ok')

    const setCalls = hostOk.callsOf('storage.set') as { key: string; value: unknown }[]
    assert.equal(setCalls.length, 2, 'should write backup first, then reset drafts')
    assert.match(setCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(setCalls[0].value, { v: 9 })
    assert.equal(setCalls[1].key, 'drafts')
    assert.deepEqual(setCalls[1].value, { v: 1, items: [], deleted: [] })

    const persisted = viewOk.persisted.storage
    assert.deepEqual(persisted[setCalls[0].key], { v: 9 })
    assert.deepEqual(persisted.drafts, { v: 1, items: [], deleted: [] })
    assert.ok(viewOk.find({ testId: 'empty-state' }))
    await viewOk.unmount()

    // Part B: Explicitly stored `null` (key present in storage.keys()) is also corrupt and backed up.
    const hostNull = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: null }
    })
    const viewNull = await mount(panel, { host: hostNull, locale: 'zh-CN' })
    assertClean(viewNull, 'P-03 explicit null')
    const nullSetCalls = hostNull.callsOf('storage.set') as { key: string; value: unknown }[]
    assert.equal(nullSetCalls.length, 2)
    assert.match(nullSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.equal(nullSetCalls[0].value, null)
    assert.equal(nullSetCalls[1].key, 'drafts')
    await viewNull.unmount()

    // Part C: Backup write fails -> drafts MUST NOT be overwritten!
    const hostFailBackup = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: corruptRaw },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key.startsWith('drafts.backup.')) {
            throw hostError('unavailable', 'Backup write failed')
          }
          return { ok: true }
        }
      }
    })
    const viewFail = await mount(panel, { host: hostFailBackup, locale: 'zh-CN' })
    assertClean(viewFail, 'P-03 backup failed')

    const failedSetCalls = hostFailBackup.callsOf('storage.set') as { key: string }[]
    assert.equal(failedSetCalls.length, 1, 'must NOT attempt to overwrite drafts after backup fails')
    assert.match(failedSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(hostFailBackup.data().storage.drafts, { v: 9 })
    assert.ok(viewFail.find({ testId: 'load-error' }), 'should show load error when backup fails')
    assert.equal(viewFail.find({ testId: 'composer' })?.disabled, true)

    await viewFail.unmount()

    // Part D: Corrupt compose value is also backed up to compose.backup.<ts> before reset.
    const hostCorruptCompose = mockHost({
      capabilities: ['storage:own'],
      storage: { compose: 'corrupt-compose-string' }
    })
    const viewCompose = await mount(panel, { host: hostCorruptCompose, locale: 'zh-CN' })
    assertClean(viewCompose, 'P-03 corrupt compose')
    const composeSetCalls = hostCorruptCompose.callsOf('storage.set') as {
      key: string
      value: unknown
    }[]
    assert.equal(composeSetCalls.length, 2)
    assert.match(composeSetCalls[0].key, /^compose\.backup\.\d+/)
    assert.equal(composeSetCalls[0].value, 'corrupt-compose-string')
    assert.equal(composeSetCalls[1].key, 'compose')
    assert.equal((composeSetCalls[1].value as { text: string }).text, '')
    await viewCompose.unmount()
  })

  test('P-04: empty fresh install shows composer + empty state, disabled Park, and creates no backup', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-04')
    assert.ok(view.find({ testId: 'composer' }))
    assert.equal(view.find({ testId: 'composer' })?.disabled, false)
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)
    assert.ok(view.find({ text: msg.emptyState }))
    assert.ok(view.find({ text: msg.composerHintEmpty }))
    assert.deepEqual(host.callsOf('storage.set'), [], 'empty install must not write or backup')
    assert.deepEqual(view.persisted.storage, {})

    await view.unmount()
  })

  test('P-05: typing in composer debounces save to compose, shows Saved, and enables Park', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await view.type({ testId: 'composer' }, '记得确认发布说明')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, false)
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saving)

    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    assertClean(view, 'P-05')
    const savedCompose = view.persisted.storage.compose as { v: number; text: string; updatedAt: number }
    assert.equal(savedCompose.v, 1)
    assert.equal(savedCompose.text, '记得确认发布说明')
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saved)
    assert.equal(view.find({ testId: 'park-button' })?.disabled, false)

    await view.unmount()
  })

  test('P-06: unparked composer text persists across unmount and remount', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '还没停放的半句话', updatedAt: NOW - 1000 }
      }
    })

    const first = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(first, 'P-06 first mount')
    assert.equal(first.valueOf({ testId: 'composer' }), '还没停放的半句话')
    await first.unmount()

    const second = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(second, 'P-06 second mount')
    assert.equal(second.valueOf({ testId: 'composer' }), '还没停放的半句话')
    assert.equal(second.find({ testId: 'park-button' })?.disabled, false)
    await second.unmount()
  })

  test('P-07: pressing Park trims trailing whitespace, prepends to drafts, clears compose and notice', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: 'x  ', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-old', '旧草稿', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true } }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    // Create a top notice first by copying the old draft so we verify Park clears the notice.
    await view.press({ testId: 'copy-button-d-old' })
    assert.ok(view.find({ testId: 'top-notice' }), 'notice should exist before park')

    await view.press({ testId: 'park-button' })
    await view.settled()

    assertClean(view, 'P-07')
    const savedDrafts = view.persisted.storage.drafts as { items: { text: string }[] }
    assert.equal(savedDrafts.items.length, 2)
    assert.equal(savedDrafts.items[0].text, 'x')
    assert.equal(savedDrafts.items[1].text, '旧草稿')

    const savedCompose = view.persisted.storage.compose as { text: string }
    assert.equal(savedCompose.text, '')
    assert.equal(view.valueOf({ testId: 'composer' }), '')
    assert.equal(view.find({ testId: 'top-notice' }), null, 'park must clear top notice')

    await view.unmount()
  })

  test('P-08: whitespace-only composer disables Park and does not write drafts', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.type({ testId: 'composer' }, '  \n')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)

    const writesBefore = host.callsOf('storage.set').filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(writesBefore.length, 0)
    assert.equal(view.persisted.storage.drafts, undefined)

    await view.unmount()
  })

  test('P-09: Copy sends verbatim text once, keeps draft at index 1 with Copied badge, notice, and count 3', async () => {
    const fullText = '第二条草稿很长用来验证前十四个字的截取逻辑\n带换行和 emoji 😀'
    const copyCalls: { text: string }[] = []

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', fullText, NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      },
      requests: {
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    await view.press({ testId: 'copy-button-d-2' })
    await view.settled()

    assertClean(view, 'P-09')
    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, fullText)

    const savedDrafts = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
    }
    assert.deepEqual(
      savedDrafts.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(savedDrafts.items[1].text, fullText)
    assert.equal(typeof savedDrafts.items[1].copiedAt, 'number')

    const badge = view.find({ testId: 'copied-badge-d-2' })
    assert.ok(badge)
    assert.equal(badge.text, '已复制 · 刚刚')

    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('第二条草稿很长用来验证前十四…'))
    assert.equal(view.find({ testId: 'parked-count' })?.text, '3')
    assert.ok(view.find({ testId: 'clear-copied-button' }))

    // Re-copying updates copiedAt and keeps text & index intact.
    const firstCopiedAt = savedDrafts.items[1].copiedAt!
    await sleep(5)
    await view.press({ testId: 'copy-button-d-2' })
    await view.settled()
    assertClean(view, 'P-09 repeat copy')
    assert.equal(copyCalls.length, 2)
    const savedAgain = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
    }
    assert.equal(savedAgain.items[1].id, 'd-2')
    assert.equal(savedAgain.items[1].text, fullText)
    assert.ok((savedAgain.items[1].copiedAt ?? 0) >= firstCopiedAt)

    await view.unmount()
  })

  test('P-10: Copy failed ({ ok: false } and rejected request) expands card with warning + manual copy / cancel', async () => {
    // Subcase A: worker returns { ok: false }, then user presses "I copied it".
    const hostFalse = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '需要手动复制的草稿内容', NOW - 5 * MIN)])
      },
      requests: {
        copy: { ok: false }
      }
    })

    const viewA = await mount(panel, { host: hostFalse, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await viewA.press({ testId: 'copy-button-d-1' })
    await viewA.settled()

    assertClean(viewA, 'P-10 { ok: false }')
    const fallbackTextarea = viewA.find({ testId: 'copy-fallback-textarea-d-1' })
    assert.ok(fallbackTextarea, 'fallback textarea should show full text')
    assert.equal(viewA.valueOf({ testId: 'copy-fallback-textarea-d-1' }), '需要手动复制的草稿内容')

    const warningCallout = viewA.find({ testId: 'copy-failed-callout-d-1' })
    assert.ok(warningCallout)
    assert.equal(warningCallout.props.tone, 'warning')
    assert.ok(warningCallout.text.includes(msg.copyFailedMessage))
    assert.equal(viewA.find({ testId: 'copy-button-d-1' }), null, 'normal copy button hidden in fallback')

    await viewA.press({ testId: 'manual-copy-done-d-1' })
    await viewA.settled()

    assertClean(viewA, 'P-10 manual copy done')
    assert.equal(viewA.find({ testId: 'copy-failed-callout-d-1' }), null)
    const savedA = viewA.persisted.storage.drafts as { items: { copiedAt?: number }[] }
    assert.equal(typeof savedA.items[0].copiedAt, 'number')
    assert.ok(viewA.find({ testId: 'copied-badge-d-1' }))
    await viewA.unmount()

    // Subcase B: request rejects, then user presses "Cancel".
    const hostReject = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '请求失败的草稿', NOW - 5 * MIN)])
      },
      requests: {
        copy: () => {
          throw hostError('timeout', 'Copy timed out')
        }
      }
    })

    const viewB = await mount(panel, { host: hostReject, locale: 'zh-CN' })
    await viewB.press({ testId: 'copy-button-d-1' })
    await viewB.settled()

    assertClean(viewB, 'P-10 rejected')
    assert.ok(viewB.find({ testId: 'copy-failed-callout-d-1' }))
    assert.equal(hostReject.callsOf('storage.set').length, 0)

    await viewB.press({ testId: 'cancel-manual-copy-d-1' })
    await viewB.settled()

    assertClean(viewB, 'P-10 cancel')
    assert.equal(viewB.find({ testId: 'copy-failed-callout-d-1' }), null)
    assert.equal(viewB.find({ testId: 'copied-badge-d-1' }), null)
    assert.equal(hostReject.callsOf('storage.set').length, 0)
    const savedB = hostReject.data().storage.drafts as {
      items: { text: string; copiedAt?: number }[]
    }
    assert.equal(savedB.items[0].text, '请求失败的草稿')
    assert.equal(savedB.items[0].copiedAt, undefined)
    await viewB.unmount()
  })

  test('P-11: Delete moves item atomically in 1 storage write, shows notice with Undo, and Undo restores index 1', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条草稿', NOW - 10 * MIN),
          makeDraft('d-2', '第二条要被删除的草稿用来检查前十四个字', NOW - 20 * MIN),
          makeDraft('d-3', '第三条草稿', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assert.equal(host.callsOf('storage.set').length, 0)

    await view.press({ testId: 'delete-button-d-2' })
    await view.settled()

    assertClean(view, 'P-11 after delete')
    // Must be EXACTLY ONE write for drafts updating items & deleted atomically!
    assert.equal(host.callsOf('storage.set').length, 1)

    const afterDelete = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string; deletedAt: number }[]
    }
    assert.deepEqual(
      afterDelete.items.map((i) => i.id),
      ['d-1', 'd-3']
    )
    assert.equal(afterDelete.deleted.length, 1)
    assert.equal(afterDelete.deleted[0].id, 'd-2')

    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('第二条要被删除的草稿用来检查…'))
    assert.ok(view.find({ testId: 'undo-button' }))

    await view.press({ testId: 'undo-button' })
    await view.settled()

    assertClean(view, 'P-11 after undo')
    const afterUndo = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(view.find({ testId: 'top-notice' }), null)

    await view.unmount()
  })

  test('P-12: Clear copied moves all copied items in 1 write, hides button, shows notice, and Undo restores all', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '已复制三', NOW - 30 * MIN, NOW - 3 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-12 mount')

    assert.equal(view.find({ testId: 'parked-count' })?.text, '3')
    const clearBtn = view.find({ testId: 'clear-copied-button' })
    assert.ok(clearBtn)
    assert.equal(clearBtn.text, '清除已复制（2）')

    await view.press({ testId: 'clear-copied-button' })
    await view.settled()

    assertClean(view, 'P-12 cleared')
    // Must be EXACTLY ONE write for drafts!
    assert.equal(host.callsOf('storage.set').length, 1)

    assert.equal(view.find({ testId: 'clear-copied-button' }), null)
    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('已清除 2 条已复制的草稿。'))

    const afterClear = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterClear.items.map((i) => i.id),
      ['d-2']
    )
    assert.deepEqual(
      afterClear.deleted.map((d) => d.id),
      ['d-1', 'd-3']
    )

    await view.press({ testId: 'undo-button' })
    await view.settled()

    assertClean(view, 'P-12 undo')
    const afterUndo = view.persisted.storage.drafts as {
      items: { id: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(afterUndo.items[0].copiedAt, NOW - 2 * MIN)
    assert.equal(afterUndo.items[1].copiedAt, undefined)
    assert.equal(afterUndo.items[2].copiedAt, NOW - 3 * MIN)
    assert.deepEqual(afterUndo.deleted, [])
    assert.ok(view.find({ testId: 'clear-copied-button' }))

    await view.unmount()
  })

  test('P-13: Clear copied button does not appear when no drafts are copied', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '未复制一', NOW - 10 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '未复制三', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-13')
    assert.equal(view.find({ testId: 'clear-copied-button' }), null)

    await view.unmount()
  })

  test('P-14: Recently deleted is collapsed by default, expands to show items/restore/footer, and handles 0 items', async () => {
    // Subcase A: 2 deleted items.
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage(
          [makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)],
          [
            {
              id: 'del-1',
              text: '删除草稿一\n第二行',
              parkedAt: NOW - 50 * MIN,
              deletedAt: NOW - 5 * MIN
            },
            {
              id: 'del-2',
              text: '删除草稿二',
              parkedAt: NOW - 60 * MIN,
              deletedAt: NOW - 15 * MIN
            }
          ]
        )
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-14 collapsed')
    assert.equal(view.find({ testId: 'recently-deleted-list' }), null, 'collapsed by default')

    await view.toggle({ testId: 'recently-deleted' })
    await view.settled()

    assertClean(view, 'P-14 expanded')
    assert.ok(view.find({ testId: 'recently-deleted-list' }))
    const delItem1 = view.find({ testId: 'deleted-item-del-1' })
    assert.ok(delItem1)
    assert.ok(String(delItem1.props.description).startsWith('删除于 '))
    assert.ok(view.find({ testId: 'restore-button-del-1' }))
    assert.ok(view.find({ testId: 'restore-button-del-2' }))
    assert.equal(view.find({ testId: 'recently-deleted-footer' })?.text, msg.recentlyDeletedFooter)

    await view.press({ testId: 'restore-button-del-2' })
    await view.settled()

    assertClean(view, 'P-14 restored')
    const afterRestore = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.equal(afterRestore.items[0].id, 'del-2')
    assert.equal(afterRestore.items[0].text, '删除草稿二')
    assert.equal(afterRestore.items[0].copiedAt, undefined)
    assert.equal(afterRestore.items[1].id, 'd-1')
    assert.deepEqual(
      afterRestore.deleted.map((d) => d.id),
      ['del-1']
    )
    await view.unmount()

    // Subcase B: 0 deleted items.
    const hostEmpty = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)], [])
      }
    })
    const viewEmpty = await mount(panel, { host: hostEmpty, locale: 'zh-CN' })
    await viewEmpty.toggle({ testId: 'recently-deleted' })
    await viewEmpty.settled()

    assertClean(viewEmpty, 'P-14 empty deleted')
    assert.equal(viewEmpty.find({ testId: 'recently-deleted-empty' })?.text, msg.recentlyDeletedEmpty)
    await viewEmpty.unmount()
  })

  test('P-15: Editing preserves order, saves, and opening another card auto-collapses the previous one', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', '第二条', NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })

    // Press 3rd draft body.
    await view.press({ testId: 'draft-body-d-3' })
    await view.settled()
    assertClean(view, 'P-15 edit d-3')
    assert.ok(view.find({ testId: 'edit-textarea-d-3' }))
    assert.equal(view.findAll({ type: 'Textarea' }).length, 2, 'composer + 1 edit textarea')

    // Type into 3rd draft and wait for auto-save.
    await view.type({ testId: 'edit-textarea-d-3' }, '已补充')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    const saved = view.persisted.storage.drafts as {
      items: { id: string; text: string; parkedAt: number }[]
    }
    assert.deepEqual(
      saved.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(saved.items[2].text, '第三条已补充')
    assert.equal(saved.items[2].parkedAt, NOW - 30 * MIN)

    // Press 1st draft body -> 3rd collapses automatically, only 1st is editing.
    await view.press({ testId: 'draft-body-d-1' })
    await view.settled()
    assertClean(view, 'P-15 switch to d-1')
    assert.equal(view.find({ testId: 'edit-textarea-d-3' }), null)
    assert.ok(view.find({ testId: 'edit-textarea-d-1' }))
    assert.equal(view.findAll({ type: 'Textarea' }).length, 2, 'only one edit box open at a time')

    await view.unmount()
  })

  test('P-16: Editing a copied draft clears copiedAt; editing to empty removes item without deleted or notice', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 10 * MIN, NOW - 2 * MIN)])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assert.ok(view.find({ testId: 'copied-badge-d-1' }))

    // Edit by adding 1 character, then collapse.
    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '!')
    await view.press({ testId: 'collapse-button-d-1' })
    await view.settled()

    assertClean(view, 'P-16 after edit')
    assert.equal(view.find({ testId: 'copied-badge-d-1' }), null)
    const afterEdit = view.persisted.storage.drafts as {
      items: { text: string; copiedAt?: number }[]
    }
    assert.equal(afterEdit.items[0].text, '原文!')
    assert.equal(afterEdit.items[0].copiedAt, undefined)

    // Edit to empty, then collapse -> removed directly, NOT in deleted, NO delete notice.
    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '   ', { replace: true })
    await view.press({ testId: 'collapse-button-d-1' })
    await view.settled()

    assertClean(view, 'P-16 after empty collapse')
    const afterEmpty = view.persisted.storage.drafts as {
      items: unknown[]
      deleted: unknown[]
    }
    assert.deepEqual(afterEmpty.items, [])
    assert.deepEqual(afterEmpty.deleted, [])
    assert.equal(view.find({ testId: 'top-notice' }), null)
    assert.ok(view.find({ testId: 'empty-state' }))

    await view.unmount()
  })

  test('P-17: Save failure keeps text, shows danger Callout + Retry save + Unsaved, and recovers on Retry save', async () => {
    let failWrites = true
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {},
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failWrites) {
            throw hostError('unavailable', 'Disk write error')
          }
          // Fall through to manual storage update by letting mockHost respond?
          // Note: results override intercepts storage.set, so we also verify params!
          savedWrites.push(params)
          return { ok: true }
        }
      }
    })
    const savedWrites: { key: string; value: JsonValue }[] = []

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await view.type({ testId: 'composer' }, '不能丢掉的草稿文字')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    assertClean(view, 'P-17 save failed')
    assert.equal(view.valueOf({ testId: 'composer' }), '不能丢掉的草稿文字')
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.unsaved)
    const errorCallout = view.find({ testId: 'composer-save-error' })
    assert.ok(errorCallout)
    assert.equal(errorCallout.props.tone, 'danger')
    assert.ok(errorCallout.text.includes(msg.saveFailedText))
    assert.ok(view.find({ testId: 'retry-composer-save' }))

    failWrites = false
    await view.press({ testId: 'retry-composer-save' })
    await view.settled()

    assertClean(view, 'P-17 recovered')
    assert.equal(view.find({ testId: 'composer-save-error' }), null)
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saved)
    assert.equal(savedWrites.length, 1)
    assert.equal(savedWrites[0].key, 'compose')
    assert.equal((savedWrites[0].value as { text: string }).text, '不能丢掉的草稿文字')

    await view.unmount()

    // Also verify card edit save failure + Retry save.
    let failEditWrite = true
    const editSavedWrites: { key: string; value: JsonValue }[] = []
    const editHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始内容', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failEditWrite) {
            throw hostError('unavailable', 'Disk write error')
          }
          editSavedWrites.push(params)
          return { ok: true }
        }
      }
    })
    const editView = await mount(panel, { host: editHost, locale: 'zh-CN' })
    await editView.press({ testId: 'draft-body-d-1' })
    await editView.type({ testId: 'edit-textarea-d-1' }, '补充')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await editView.settled()

    assertClean(editView, 'P-17 edit save failed')
    assert.equal(editView.valueOf({ testId: 'edit-textarea-d-1' }), '初始内容补充')
    assert.equal(editView.find({ testId: 'edit-status-d-1' })?.text, msg.unsaved)
    assert.ok(editView.find({ testId: 'edit-save-error-d-1' }))

    failEditWrite = false
    await editView.press({ testId: 'retry-edit-save-d-1' })
    await editView.settled()

    assertClean(editView, 'P-17 edit recovered')
    assert.equal(editView.find({ testId: 'edit-save-error-d-1' }), null)
    assert.equal(editView.find({ testId: 'edit-status-d-1' })?.text, msg.saved)
    assert.equal(editSavedWrites.length, 1)
    assert.equal(editSavedWrites[0].key, 'drafts')
    await editView.unmount()
  })

  test('P-18: Long draft (30 lines, 5,000 chars) + 15 more renders 3-line preview without full text in tree() and enforces maxLength=5000', async () => {
    const lines = Array.from({ length: 30 }, (_, idx) => `L${String(idx + 1).padStart(2, '0')}:${'中'.repeat(170)}`)
    const longText = lines.join('\n').slice(0, MAX_DRAFT_LENGTH)
    assert.equal(longText.length, MAX_DRAFT_LENGTH)

    const items = [
      makeDraft('d-long', longText, NOW - MIN),
      ...Array.from({ length: 15 }, (_, idx) =>
        makeDraft(`d-extra-${idx + 1}`, `第 ${idx + 1} 条普通草稿`, NOW - (idx + 2) * MIN)
      )
    ]

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: makeDraftsStorage(items) }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-18 preview')

    assert.equal(view.find({ testId: 'parked-count' })?.text, '16')
    assert.ok(view.find({ testId: 'expand-button-d-long' }), 'long draft must show Expand button')

    // Non-editing tree() MUST NOT contain full 5,000-char text or line 30!
    const serializedTree = JSON.stringify(view.tree())
    assert.equal(serializedTree.includes(longText), false, 'tree() must not render full long text')
    assert.equal(serializedTree.includes('L30:'), false, 'tree() must not include line 30 in preview')

    // Press Expand -> edit textarea has maxLength=5000 and blocks the 5,001st char.
    await view.press({ testId: 'expand-button-d-long' })
    await view.settled()
    assertClean(view, 'P-18 expanded')

    const editBox = view.find({ testId: 'edit-textarea-d-long' })
    assert.ok(editBox)
    assert.equal(editBox.props.maxLength, MAX_DRAFT_LENGTH)
    assert.equal(String(view.valueOf({ testId: 'edit-textarea-d-long' })).length, MAX_DRAFT_LENGTH)

    await view.type({ testId: 'edit-textarea-d-long' }, 'X')
    await view.settled()
    const afterExtraChar = String(view.valueOf({ testId: 'edit-textarea-d-long' }))
    assert.equal(afterExtraChar.length, MAX_DRAFT_LENGTH, '5,001st char must not enter')
    assert.equal(afterExtraChar.endsWith('X'), false)

    await view.unmount()
  })

  test('P-19: Theme change, visibility toggle, and rerender do not write storage or trigger copy', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '未停放文字', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-1', '已停放文字', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true } }
    })

    const view = await mount(panel, { host, locale: 'zh-CN', theme: 'light' })
    assertClean(view, 'P-19 mount')

    const callsBefore = host.calls.length
    await view.emit('theme', { colorScheme: 'dark' })
    await view.setVisible(false)
    await view.setVisible(true)
    await view.rerender()
    await view.settled()

    assertClean(view, 'P-19 after events')
    assert.equal(host.calls.length, callsBefore, 'no extra host calls on theme/visibility/rerender')
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('plugin.request'), [])

    await view.unmount()
  })

  test('P-20: Two windows sharing one host sync parked drafts and composer via storage.onDidChange', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始草稿', NOW - 10 * MIN)])
      }
    })

    // Part A: Live sync via storage.onDidChange while Window B stays mounted on the shared host.
    let remoteStorage!: OrcaWorkerApi['storage']
    const remotePeer = await mountWorker(
      {
        default: (orca) => {
          remoteStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const winB = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(winB, 'P-20 winB init')
    assert.equal(winB.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(winB.valueOf({ testId: 'composer' }), '')

    // Another window writes compose -> Window B refreshes composer live via storage.onDidChange.
    await remoteStorage.set('compose', {
      v: 1,
      text: '来自窗口 A 的新想法',
      updatedAt: NOW - 1000
    })
    await winB.settled()
    assertClean(winB, 'P-20 winB compose synced')
    assert.equal(winB.valueOf({ testId: 'composer' }), '来自窗口 A 的新想法')

    // Another window parks that draft -> Window B refreshes both parked drafts and cleared compose live.
    await remoteStorage.set(
      'drafts',
      makeDraftsStorage([
        makeDraft('d-from-a', '来自窗口 A 的新想法', NOW),
        makeDraft('d-1', '初始草稿', NOW - 10 * MIN)
      ])
    )
    await remoteStorage.set('compose', { v: 1, text: '', updatedAt: NOW })
    await winB.settled()

    assertClean(winB, 'P-20 winB drafts synced')
    assert.equal(winB.find({ testId: 'parked-count' })?.text, '2')
    assert.equal(winB.valueOf({ testId: 'composer' }), '')
    assert.ok(winB.find({ text: '来自窗口 A 的新想法' }))

    await winB.unmount()
    await remotePeer.deactivate()

    // Part B: Two sequential mounts on the same host (Window A parks, Window B loads shared storage).
    const winA = await mount(panel, { host, locale: 'zh-CN' })
    await winA.type({ testId: 'composer' }, '第二条跨窗口草稿')
    await winA.press({ testId: 'park-button' })
    await winA.settled()
    assertClean(winA, 'P-20 winA park')
    await winA.unmount()

    const winB2 = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(winB2, 'P-20 winB2 mount')
    assert.equal(winB2.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(winB2.valueOf({ testId: 'composer' }), '')
    assert.ok(winB2.find({ text: '第二条跨窗口草稿' }))
    await winB2.unmount()
  })

  test('P-21: Locales zh-CN and en render complete translated UI and summary() without missing keys', async () => {
    const storageSeed: Record<string, JsonValue> = {
      compose: { v: 1, text: 'hello', updatedAt: NOW - 1000 },
      drafts: makeDraftsStorage(
        [makeDraft('d-1', 'Sample draft', NOW - 5 * MIN, NOW - MIN)],
        [{ id: 'del-1', text: 'Old draft', parkedAt: NOW - 30 * MIN, deletedAt: NOW - 2 * MIN }]
      )
    }

    // zh-CN
    const zhHost = mockHost({
      capabilities: ['storage:own'],
      storage: storageSeed,
      requests: { copy: { ok: false } }
    })
    const zhView = await mount(panel, { host: zhHost, locale: 'zh-CN' })
    const zhMsg = getMessages('zh-CN')
    assertClean(zhView, 'P-21 zh-CN')
    assert.equal(zhView.find({ testId: 'park-button' })?.text, zhMsg.parkButton)
    assert.equal(zhView.find({ testId: 'clear-copied-button' })?.text, zhMsg.clearCopied(1))
    await zhView.press({ testId: 'copy-button-d-1' })
    await zhView.settled()
    const zhSummary = zhView.summary().join('\n')
    assert.ok(zhSummary.includes('没能自动复制'), `zh summary should be Chinese: ${zhSummary}`)
    await zhView.unmount()

    // en
    const enHost = mockHost({
      capabilities: ['storage:own'],
      storage: storageSeed,
      requests: { copy: { ok: false } }
    })
    const enView = await mount(panel, { host: enHost, locale: 'en' })
    const enMsg = getMessages('en')
    assertClean(enView, 'P-21 en')
    assert.equal(enView.find({ testId: 'park-button' })?.text, enMsg.parkButton)
    assert.equal(enView.find({ testId: 'clear-copied-button' })?.text, enMsg.clearCopied(1))
    await enView.press({ testId: 'copy-button-d-1' })
    await enView.settled()
    const enSummary = enView.summary().join('\n')
    assert.ok(enSummary.includes('Could not copy automatically'), `en summary should be English: ${enSummary}`)
    await enView.unmount()

    // Also check load error summary in both locales.
    for (const locale of ['zh-CN', 'en'] as const) {
      const errHost = mockHost({
        capabilities: ['storage:own'],
        results: {
          'storage.get': () => {
            throw hostError('unavailable', 'err')
          }
        }
      })
      const errView = await mount(panel, { host: errHost, locale })
      assertClean(errView, `P-21 error ${locale}`)
      const summaryText = errView.summary().join('\n')
      if (locale === 'zh-CN') {
        assert.ok(summaryText.includes('读不到草稿'))
      } else {
        assert.ok(summaryText.includes('Could not read drafts'))
      }
      await errView.unmount()
    }
  })

  test('P-22: Dark theme mounts normal state with zero errors, warnings, or refusals', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '深色主题测试', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条深色模式草稿', NOW - 5 * MIN, NOW - MIN),
          makeDraft('d-2', '第二条深色模式草稿', NOW - 15 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN', theme: 'dark' })
    assertClean(view, 'P-22 dark theme')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '2')

    await view.unmount()
  })

  test('R1-01: Editing another draft after delete immediately clears undo snapshot and notice so edit cannot be reverted', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-a', '草稿 A', NOW - 10 * MIN),
          makeDraft('d-b', '草稿 B 原文', NOW - 20 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'R1-01 mount')

    // Delete A -> delete notice & Undo button appear.
    await view.press({ testId: 'delete-button-d-a' })
    await view.settled()
    assert.ok(view.find({ testId: 'top-notice' }), 'delete notice should appear')
    assert.ok(view.find({ testId: 'undo-button' }), 'undo button should appear after delete')

    // Open B for editing -> Undo button & delete notice MUST disappear immediately.
    await view.press({ testId: 'draft-body-d-b' })
    await view.settled()
    assertClean(view, 'R1-01 startEdit B')
    assert.equal(view.find({ testId: 'undo-button' }), null, 'undo button must clear on startEdit')
    assert.equal(view.find({ testId: 'top-notice' }), null, 'delete notice must clear on startEdit')

    // Edit B and save (via collapse).
    await view.type({ testId: 'edit-textarea-d-b' }, '·已修改')
    await view.press({ testId: 'collapse-button-d-b' })
    await view.settled()

    assertClean(view, 'R1-01 after edit B')
    assert.equal(view.find({ testId: 'undo-button' }), null)
    assert.equal(view.find({ testId: 'top-notice' }), null)

    const saved = view.persisted.storage.drafts as {
      items: { id: string; text: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      saved.items.map((i) => ({ id: i.id, text: i.text })),
      [{ id: 'd-b', text: '草稿 B 原文·已修改' }]
    )
    assert.deepEqual(
      saved.deleted.map((d) => d.id),
      ['d-a']
    )

    await view.unmount()

    // Also verify Clear Copied -> open/edit remaining draft clears undo & notice immediately.
    const hostClear = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-c1', '已复制项', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-c2', '未复制项', NOW - 20 * MIN)
        ])
      }
    })
    const viewClear = await mount(panel, { host: hostClear, locale: 'zh-CN' })
    await viewClear.press({ testId: 'clear-copied-button' })
    await viewClear.settled()
    assert.ok(viewClear.find({ testId: 'undo-button' }))

    await viewClear.press({ testId: 'draft-body-d-c2' })
    await viewClear.settled()
    assertClean(viewClear, 'R1-01 clear then startEdit')
    assert.equal(viewClear.find({ testId: 'undo-button' }), null)
    assert.equal(viewClear.find({ testId: 'top-notice' }), null)
    await viewClear.unmount()
  })

  test('R1-02: Unmounting before composer autosave debounce fires flushes pending composer text once', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.type({ testId: 'composer' }, '未满一秒就卸载的顶部草稿')
    assert.equal(host.callsOf('storage.set').length, 0, 'debounce timer should not have fired yet')

    // Unmount BEFORE AUTO_SAVE_DEBOUNCE_MS elapses.
    await view.unmount()

    const composeWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWrites.length, 1, 'dispose must flush pending composer save exactly once')

    // Remount on the same host and verify text is persisted and shown.
    const remounted = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(remounted, 'R1-02 remount')
    assert.equal(remounted.valueOf({ testId: 'composer' }), '未满一秒就卸载的顶部草稿')
    assert.equal(remounted.find({ testId: 'park-button' })?.disabled, false)

    // Waiting past the original debounce window must NOT trigger any duplicate write.
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await remounted.settled()
    const composeWritesAfter = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWritesAfter.length, 1, 'cancelled timer must not cause duplicate write')

    await remounted.unmount()
  })

  test('R1-03: Unmounting before inline draft edit debounce fires flushes pending draft edit once', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '旧草稿内容', NOW - 5 * MIN)])
      }
    })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '·卸载前新字')
    assert.equal(host.callsOf('storage.set').length, 0, 'edit debounce timer should not have fired yet')

    // Unmount BEFORE AUTO_SAVE_DEBOUNCE_MS elapses.
    await view.unmount()

    const draftWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(draftWrites.length, 1, 'dispose must flush pending draft edit exactly once')

    // Remount on the same host and verify the edited text was persisted.
    const remounted = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(remounted, 'R1-03 remount')
    assert.ok(remounted.find({ text: '旧草稿内容·卸载前新字' }))

    await remounted.unmount()

    // Also verify a rejecting storage.set on unmount causes no unhandled rejection or panel error.
    const failHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk write error on close')
        }
      }
    })
    const failView = await mount(panel, { host: failHost, locale: 'zh-CN' })
    await failView.type({ testId: 'composer' }, '关闭时写入失败')
    await failView.unmount()
    assertClean(failView, 'R1-03 reject on unmount')
  })

  test('R1-04: Copy succeeds while marking copied fails to write shows danger notice naming action without composer Unsaved error', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const msg = getMessages(locale)
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          drafts: makeDraftsStorage([makeDraft('d-1', '需要复制的草稿', NOW - 5 * MIN)])
        },
        requests: { copy: { ok: true } },
        results: {
          'storage.set': (params: { key: string }) => {
            if (params.key === 'drafts') {
              throw hostError('unavailable', 'Drafts write failed')
            }
            return { ok: true }
          }
        }
      })

      const view = await mount(panel, { host, locale })
      await view.press({ testId: 'copy-button-d-1' })
      await view.settled()

      assertClean(view, `R1-04 ${locale}`)
      const notice = view.find({ testId: 'top-notice' })
      assert.ok(notice, 'danger notice should appear in notice area')
      assert.equal(notice.props.tone, 'danger')
      assert.ok(
        notice.text.includes(msg.actionLabels.copyMark),
        `notice should name copy-mark action (${locale}): ${notice.text}`
      )
      assert.equal(notice.text, msg.actionSaveFailed(msg.actionLabels.copyMark))

      // Top composer must NOT show Unsaved or save-failed Callout!
      assert.equal(view.find({ testId: 'composer-save-error' }), null)
      assert.notEqual(view.find({ testId: 'composer-status' })?.text, msg.unsaved)

      // No phantom Copied badge when write rejected.
      assert.equal(view.find({ testId: 'copied-badge-d-1' }), null)

      await view.unmount()
    }

    // Manual copy done ("I copied it") failing to write drafts also shows danger notice without composer error.
    const zhMsg = getMessages('zh-CN')
    const manualHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '手动复制的草稿', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: false } },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Manual copy mark write failed')
        }
      }
    })
    const manualView = await mount(panel, { host: manualHost, locale: 'zh-CN' })
    await manualView.press({ testId: 'copy-button-d-1' })
    await manualView.settled()
    await manualView.press({ testId: 'manual-copy-done-d-1' })
    await manualView.settled()

    assertClean(manualView, 'R1-04 manual copy fail')
    const manualNotice = manualView.find({ testId: 'top-notice' })
    assert.ok(manualNotice)
    assert.equal(manualNotice.props.tone, 'danger')
    assert.equal(manualNotice.text, zhMsg.actionSaveFailed(zhMsg.actionLabels.copyMark))
    assert.equal(manualView.find({ testId: 'composer-save-error' }), null)
    assert.equal(manualView.find({ testId: 'copied-badge-d-1' }), null)
    await manualView.unmount()
  })

  test('R1-05: Delete, Clear copied, Undo, and Restore write failures show danger notice naming action and preserve local state without composer error', async () => {
    const msg = getMessages('zh-CN')

    // 1. Delete fails to write
    const delHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '保留不丢', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      }
    })
    const delView = await mount(panel, { host: delHost, locale: 'zh-CN' })
    await delView.press({ testId: 'delete-button-d-1' })
    await delView.settled()
    assertClean(delView, 'R1-05 delete fail')
    const delNotice = delView.find({ testId: 'top-notice' })
    assert.ok(delNotice)
    assert.equal(delNotice.props.tone, 'danger')
    assert.equal(delNotice.text, msg.actionSaveFailed(msg.actionLabels.delete))
    assert.equal(delView.find({ testId: 'composer-save-error' }), null)
    assert.notEqual(delView.find({ testId: 'composer-status' })?.text, msg.unsaved)
    assert.equal(delView.find({ testId: 'parked-count' })?.text, '1', 'item must remain on write failure')
    await delView.unmount()

    // 2. Clear copied fails to write
    const clearHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '已复制项', NOW - 5 * MIN, NOW - MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      }
    })
    const clearView = await mount(panel, { host: clearHost, locale: 'zh-CN' })
    await clearView.press({ testId: 'clear-copied-button' })
    await clearView.settled()
    assertClean(clearView, 'R1-05 clear fail')
    const clearNotice = clearView.find({ testId: 'top-notice' })
    assert.ok(clearNotice)
    assert.equal(clearNotice.props.tone, 'danger')
    assert.equal(clearNotice.text, msg.actionSaveFailed(msg.actionLabels.clearCopied))
    assert.equal(clearView.find({ testId: 'composer-save-error' }), null)
    assert.equal(clearView.find({ testId: 'parked-count' })?.text, '1')
    await clearView.unmount()

    // 3. Undo fails to write (delete succeeds first, then undo write rejects)
    let failUndoWrite = false
    const undoHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '先删后撤', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          if (failUndoWrite) {
            throw hostError('unavailable', 'Undo write error')
          }
          return { ok: true }
        }
      }
    })
    const undoView = await mount(panel, { host: undoHost, locale: 'zh-CN' })
    await undoView.press({ testId: 'delete-button-d-1' })
    await undoView.settled()
    assert.ok(undoView.find({ testId: 'undo-button' }))

    failUndoWrite = true
    await undoView.press({ testId: 'undo-button' })
    await undoView.settled()
    assertClean(undoView, 'R1-05 undo fail')
    const undoNotice = undoView.find({ testId: 'top-notice' })
    assert.ok(undoNotice)
    assert.equal(undoNotice.props.tone, 'danger')
    assert.equal(undoNotice.text, msg.actionSaveFailed(msg.actionLabels.undo))
    assert.equal(undoView.find({ testId: 'composer-save-error' }), null)
    assert.equal(undoView.find({ testId: 'parked-count' })?.text, '0')
    await undoView.unmount()

    // 4. Restore fails to write
    const restoreHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage(
          [],
          [{ id: 'del-1', text: '待恢复项', parkedAt: NOW - 20 * MIN, deletedAt: NOW - 2 * MIN }]
        )
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Restore write error')
        }
      }
    })
    const restoreView = await mount(panel, { host: restoreHost, locale: 'zh-CN' })
    await restoreView.toggle({ testId: 'recently-deleted' })
    await restoreView.settled()
    await restoreView.press({ testId: 'restore-button-del-1' })
    await restoreView.settled()
    assertClean(restoreView, 'R1-05 restore fail')
    const restoreNotice = restoreView.find({ testId: 'top-notice' })
    assert.ok(restoreNotice)
    assert.equal(restoreNotice.props.tone, 'danger')
    assert.equal(restoreNotice.text, msg.actionSaveFailed(msg.actionLabels.restore))
    assert.equal(restoreView.find({ testId: 'composer-save-error' }), null)
    assert.equal(restoreView.find({ testId: 'parked-count' })?.text, '0')
    assert.ok(restoreView.find({ testId: 'deleted-item-del-1' }), 'deleted item must stay on write failure')
    await restoreView.unmount()
  })

  test('R1-06: Park succeeds on drafts write but fails clearing compose shows clear danger notice and recovers on Retry save', async () => {
    const msg = getMessages('zh-CN')
    let failComposeClear = true
    const writes: { key: string; value: JsonValue }[] = []

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '要停放的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key === 'compose' && failComposeClear) {
            throw hostError('unavailable', 'Compose clear failed')
          }
          writes.push(params)
          return { ok: true }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    await view.press({ testId: 'park-button' })
    await view.settled()

    assertClean(view, 'R1-06 park partial failure')
    // Draft IS parked in the list, composer is emptied so user cannot duplicate-park.
    assert.equal(view.find({ testId: 'parked-count' })?.text, '1')
    assert.ok(view.find({ text: '要停放的草稿' }))
    assert.equal(view.valueOf({ testId: 'composer' }), '')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)

    // Danger notice clarifies the draft is already parked and only clearing composer failed.
    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.equal(notice.props.tone, 'danger')
    assert.equal(notice.text, msg.parkClearComposeFailedNotice)

    // Composer Retry save is available to complete clearing compose.
    assert.ok(view.find({ testId: 'composer-save-error' }))
    assert.ok(view.find({ testId: 'retry-composer-save' }))

    failComposeClear = false
    await view.press({ testId: 'retry-composer-save' })
    await view.settled()

    assertClean(view, 'R1-06 retry recovered')
    assert.equal(view.find({ testId: 'composer-save-error' }), null)
    assert.equal(view.find({ testId: 'top-notice' }), null)
    const composeWrite = writes.find((w) => w.key === 'compose')
    assert.ok(composeWrite)
    assert.equal((composeWrite.value as { text: string }).text, '')

    await view.unmount()

    // Also verify when Park's first write (drafts) fails: danger notice names Park, composer text stays, no composer-save-error.
    const firstFailHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '首次写入失败的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Drafts write failed')
        }
      }
    })
    const firstFailView = await mount(panel, { host: firstFailHost, locale: 'zh-CN' })
    await firstFailView.press({ testId: 'park-button' })
    await firstFailView.settled()
    assertClean(firstFailView, 'R1-06 park first write fail')
    const firstFailNotice = firstFailView.find({ testId: 'top-notice' })
    assert.ok(firstFailNotice)
    assert.equal(firstFailNotice.props.tone, 'danger')
    assert.equal(firstFailNotice.text, msg.actionSaveFailed(msg.actionLabels.park))
    assert.equal(firstFailView.valueOf({ testId: 'composer' }), '首次写入失败的草稿')
    assert.equal(firstFailView.find({ testId: 'composer-save-error' }), null)
    assert.equal(firstFailView.find({ testId: 'parked-count' })?.text, '0')
    await firstFailView.unmount()
  })
})
