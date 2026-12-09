import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('handles copy request and ondeck.open command without writing storage', async () => {
  const host = mockHost({ capabilities: ['storage:own'] })
  const worker = await mountWorker(main, { host })

  assert.deepEqual(await worker.request('copy', { text: 'hello' }), { ok: false })
  await worker.command('ondeck.open')

  const storageWrites = host.calls.filter(
    (call) => call.method === 'storage.set' || call.method === 'storage.delete'
  )
  assert.deepEqual(storageWrites, [])
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})
