// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { Buffer as NodeBufferCtor } from 'node:buffer'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeOs from 'node:os'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
import { assert, describe, test } from 'orca/testing'
import {
  IMAGE_GC_GRACE_MS,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_UPLOAD_TIMEOUT_MS,
  IMAGE_WRITE_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_TOTAL_BYTES,
  MAX_THUMB_BYTES,
  isValidDraftImage,
  isValidImageId
} from './model'
import {
  computeSha256,
  createImageStore,
  getDefaultImagesDir,
  sniffImageMime
} from './image-store'

interface NodeBufferLike extends Uint8Array {
  toString(encoding?: 'base64' | 'utf8' | 'hex'): string
  subarray(start?: number, end?: number): NodeBufferLike
}

interface NodeBufferStatic {
  from(data: string, encoding: 'base64' | 'utf8' | 'hex'): NodeBufferLike
  from(data: readonly number[]): NodeBufferLike
  from(data: Uint8Array): NodeBufferLike
  concat(list: readonly Uint8Array[]): NodeBufferLike
  alloc(size: number, fill?: number): NodeBufferLike
}

interface NodeFsPromises {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  mkdtemp(prefix: string): Promise<string>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  readdir(path: string): Promise<string[]>
  readFile(path: string): Promise<NodeBufferLike>
  writeFile(path: string, data: Uint8Array): Promise<void>
  rename(oldPath: string, newPath: string): Promise<void>
  unlink(path: string): Promise<void>
  utimes(path: string, atime: Date | number, mtime: Date | number): Promise<void>
  truncate(path: string, len: number): Promise<void>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile(): boolean }>
}

const Buf = NodeBufferCtor as unknown as NodeBufferStatic
const fs = nodeFsPromises as unknown as NodeFsPromises
const os = nodeOs as unknown as { tmpdir(): string }
const path = nodePath as unknown as { join(...parts: string[]): string; basename(p: string): string }

class FakeClock {
  private currentTime: number
  private nextId = 1
  private timers = new Map<number, { fireAt: number; fn: () => void }>()

  constructor(initialTime = 1_700_000_000_000) {
    this.currentTime = initialTime
  }

  now = (): number => this.currentTime

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++
    this.timers.set(id, { fireAt: this.currentTime + Math.max(0, ms), fn })
    return id
  }

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  advance(ms: number): void {
    const target = this.currentTime + ms
    while (true) {
      let earliestId: number | null = null
      let earliestFireAt = Infinity
      for (const [id, entry] of this.timers.entries()) {
        if (entry.fireAt <= target && entry.fireAt < earliestFireAt) {
          earliestFireAt = entry.fireAt
          earliestId = id
        }
      }
      if (earliestId === null) {
        this.currentTime = target
        return
      }
      const entry = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.currentTime = entry.fireAt
      entry.fn()
    }
  }
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ondeck-img-store-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function makePngBuffer(size: number, width = 1280, height = 720, fillByte = 0x2a): NodeBufferLike {
  const actualSize = Math.max(24, size)
  const out = Buf.alloc(actualSize, fillByte)
  // PNG signature
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < sig.length; i += 1) {
    out[i] = sig[i]
  }
  // IHDR width & height at bytes 16..23
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return out
}

function makeJpegBuffer(size = 128): NodeBufferLike {
  const out = Buf.alloc(Math.max(16, size), 0x11)
  out[0] = 0xff
  out[1] = 0xd8
  out[2] = 0xff
  out[3] = 0xe0
  return out
}

function makeGifBuffer(version: '87a' | '89a' = '89a', size = 64): NodeBufferLike {
  const out = Buf.alloc(Math.max(16, size), 0x33)
  const hdr = Buf.from(`GIF${version}`, 'utf8')
  for (let i = 0; i < hdr.byteLength; i += 1) {
    out[i] = hdr[i]
  }
  return out
}

function makeWebpBuffer(size = 64): NodeBufferLike {
  const out = Buf.alloc(Math.max(16, size), 0x44)
  const riff = Buf.from('RIFF', 'utf8')
  const webp = Buf.from('WEBP', 'utf8')
  for (let i = 0; i < 4; i += 1) {
    out[i] = riff[i]
    out[8 + i] = webp[i]
  }
  return out
}

describe('On Deck image store (W3-07, W3-08, W3-13, S3-03)', () => {
  test('getDefaultImagesDir builds macOS Application Support path and createImageStore rejects empty dir', () => {
    assert.equal(
      getDefaultImagesDir('/Users/tester'),
      '/Users/tester/Library/Application Support/On Deck/images'
    )
    assert.throws(() => createImageStore({ dir: '' }), /invalid_images_dir/)
    assert.throws(() => createImageStore({ dir: '   ' }), /invalid_images_dir/)
  })

  test('sniffImageMime accepts PNG/JPEG/GIF/WebP magic bytes and rejects PDF/SVG/HTML/WAV/random/truncated', () => {
    assert.equal(sniffImageMime(makePngBuffer(32)), 'image/png')
    assert.equal(sniffImageMime(makeJpegBuffer(32)), 'image/jpeg')
    assert.equal(sniffImageMime(makeGifBuffer('87a', 32)), 'image/gif')
    assert.equal(sniffImageMime(makeGifBuffer('89a', 32)), 'image/gif')
    assert.equal(sniffImageMime(makeWebpBuffer(32)), 'image/webp')

    assert.equal(sniffImageMime(Buf.from('%PDF-1.7\n1 0 obj', 'utf8')), null)
    assert.equal(sniffImageMime(Buf.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')), null)
    assert.equal(sniffImageMime(Buf.from('<!DOCTYPE html><html></html>', 'utf8')), null)
    assert.equal(sniffImageMime(Buf.from('RIFF1234WAVEfmt ', 'utf8')), null)
    assert.equal(sniffImageMime(Buf.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a])), null)
    assert.equal(sniffImageMime(Buf.alloc(0)), null)
    assert.equal(sniffImageMime(Buf.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08])), null)
  })

  test('computeSha256 computes exact lowercase 64-char hex digest via node:crypto', () => {
    assert.equal(
      computeSha256(Buf.alloc(0)),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
    assert.equal(
      computeSha256(Buf.from('abc', 'utf8')),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  test('W3-07: chunked imageWrite stitches 3 chunks (2.5 MB PNG), writes atomically (.tmp -> rename), computes sha256', async () => {
    await withTempDir(async (dir) => {
      const ops: string[] = []
      const store = createImageStore({
        dir,
        fsOps: {
          writeFile: async (p, data) => {
            ops.push(`write:${path.basename(p)}`)
            await fs.writeFile(p, data)
          },
          rename: async (oldP, newP) => {
            ops.push(`rename:${path.basename(oldP)}->${path.basename(newP)}`)
            await fs.rename(oldP, newP)
          }
        }
      })

      try {
        const totalBytes = Math.floor(2.5 * IMAGE_WRITE_CHUNK_BYTES)
        const png = makePngBuffer(totalBytes, 1920, 1080, 0x5c)
        // Make each chunk distinct so ordering bugs are guaranteed to fail byte comparison.
        png[IMAGE_WRITE_CHUNK_BYTES] = 0xaa
        png[IMAGE_WRITE_CHUNK_BYTES * 2] = 0xbb
        const expectedSha = computeSha256(png)

        const c0 = png.subarray(0, IMAGE_WRITE_CHUNK_BYTES)
        const c1 = png.subarray(IMAGE_WRITE_CHUNK_BYTES, IMAGE_WRITE_CHUNK_BYTES * 2)
        const c2 = png.subarray(IMAGE_WRITE_CHUNK_BYTES * 2)

        const r0 = await store.handleImageWrite({
          uploadId: 'up-25mb',
          seq: 0,
          dataB64: c0.toString('base64'),
          last: false,
          mime: 'image/png',
          w: 1920,
          h: 1080
        })
        assert.deepEqual(r0, { ok: true })
        assert.deepEqual(await fs.readdir(dir), [])

        const r1 = await store.handleImageWrite({
          uploadId: 'up-25mb',
          seq: 1,
          dataB64: c1.toString('base64'),
          last: false
        })
        assert.deepEqual(r1, { ok: true })
        assert.deepEqual(await fs.readdir(dir), [])

        const r2 = await store.handleImageWrite({
          uploadId: 'up-25mb',
          seq: 2,
          dataB64: c2.toString('base64'),
          last: true
        })
        assert.equal(r2.ok, true)
        if (!r2.ok || !r2.image) assert.fail('expected image metadata on final chunk')
        assert.equal(isValidDraftImage(r2.image), true)
        assert.equal(r2.image.mime, 'image/png')
        assert.equal(r2.image.bytes, totalBytes)
        assert.equal(r2.image.w, 1920)
        assert.equal(r2.image.h, 1080)
        assert.equal(r2.image.sha256, expectedSha)

        // Verify atomic write order: <id>.png.tmp written BEFORE rename to <id>.png
        const id = r2.image.id
        assert.deepEqual(ops, [`write:${id}.png.tmp`, `rename:${id}.png.tmp->${id}.png`])

        // Verify exact bytes on disk and zero leftover .tmp files
        const files = await fs.readdir(dir)
        assert.deepEqual(files, [`${id}.png`])
        const onDisk = await fs.readFile(path.join(dir, `${id}.png`))
        assert.equal(onDisk.byteLength, totalBytes)
        assert.equal(computeSha256(onDisk), expectedSha)
      } finally {
        store.dispose()
      }
    })
  })

  test('W3-07: rejects bad magic (PDF/SVG/HTML/random), >10 MB (single & cumulative), >300 MB folder full, and trusts sniffed mime over client hint', async () => {
    await withTempDir(async (dir) => {
      const store = createImageStore({ dir })
      try {
        // 1) Client claims image/png, but bytes are JPEG -> stored as image/jpeg (.jpg)
        const jpg = makeJpegBuffer(256)
        const jpgRes = await store.handleImageWrite({
          uploadId: 'up-jpg',
          seq: 0,
          dataB64: jpg.toString('base64'),
          last: true,
          mime: 'image/png',
          w: 400,
          h: 300
        })
        assert.equal(jpgRes.ok, true)
        if (!jpgRes.ok || !jpgRes.image) assert.fail('expected jpg image')
        assert.equal(jpgRes.image.mime, 'image/jpeg')
        const foundJpg = await store.findImageFile(jpgRes.image.id)
        assert.ok(foundJpg && foundJpg.filePath.endsWith(`${jpgRes.image.id}.jpg`))

        // 2) Bad magic bytes -> bad_image, zero extra files
        for (const [label, payload] of [
          ['pdf', Buf.from('%PDF-1.7\nhello', 'utf8')],
          ['svg', Buf.from('<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8')],
          ['html', Buf.from('<!doctype html><script>alert(1)</script>', 'utf8')],
          ['random', Buf.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])]
        ] as const) {
          const res = await store.handleImageWrite({
            uploadId: `bad-${label}`,
            seq: 0,
            dataB64: payload.toString('base64'),
            last: true,
            mime: 'image/png',
            w: 100,
            h: 100
          })
          assert.deepEqual(res, { ok: false, reason: 'bad_image' }, `case=${label}`)
        }

        // 3) 10 MB + 1 byte rejected immediately during chunking
        const fiveMb = makePngBuffer(5 * 1024 * 1024)
        const fiveMbPlus1 = Buf.alloc(5 * 1024 * 1024 + 1, 0x07)
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'too-big-multi',
            seq: 0,
            dataB64: fiveMb.toString('base64'),
            last: false,
            w: 1000,
            h: 1000
          }),
          { ok: true }
        )
        const overRes = await store.handleImageWrite({
          uploadId: 'too-big-multi',
          seq: 1,
          dataB64: fiveMbPlus1.toString('base64'),
          last: false
        })
        assert.deepEqual(overRes, {
          ok: false,
          reason: 'too_big',
          bytes: MAX_IMAGE_BYTES + 1
        })
        // Upload must have been discarded after rejection
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'too-big-multi',
            seq: 2,
            dataB64: Buf.alloc(4).toString('base64'),
            last: true
          }),
          { ok: false, reason: 'invalid_upload' }
        )

        // Single-chunk >10 MB also rejected
        const singleOver = await store.saveImageBuffer(makePngBuffer(MAX_IMAGE_BYTES + 1), {
          w: 100,
          h: 100
        })
        assert.deepEqual(singleOver, {
          ok: false,
          reason: 'too_big',
          bytes: MAX_IMAGE_BYTES + 1
        })

        // 4) Folder at 299 MB (sparse file via truncate) + 2 MB upload -> full, zero new files!
        const fillerPath = path.join(dir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png')
        await fs.writeFile(fillerPath, Buf.alloc(0))
        await fs.truncate(fillerPath, MAX_IMAGES_TOTAL_BYTES - 1024 * 1024) // 299 MB

        const filesBeforeFull = (await fs.readdir(dir)).sort()
        const twoMbPng = makePngBuffer(2 * 1024 * 1024)
        const fullRes = await store.saveImageBuffer(twoMbPng, { w: 800, h: 600 })
        assert.deepEqual(fullRes, {
          ok: false,
          reason: 'full',
          bytes: 2 * 1024 * 1024
        })
        assert.deepEqual((await fs.readdir(dir)).sort(), filesBeforeFull)
      } finally {
        store.dispose()
      }
    })
  })

  test('W3-07: upload expires cleanly after 60s with zero files left; invalid seq/base64 rejected; dispose clears timers', async () => {
    await withTempDir(async (dir) => {
      const clock = new FakeClock()
      const store = createImageStore({
        dir,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
      })

      try {
        const part0 = makePngBuffer(1024)
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'expiring-up',
            seq: 0,
            dataB64: part0.toString('base64'),
            last: false,
            w: 64,
            h: 64
          }),
          { ok: true }
        )
        assert.equal(clock.pendingCount(), 1)

        // Advance 59.999s -> still active
        clock.advance(IMAGE_UPLOAD_TIMEOUT_MS - 1)
        assert.equal(clock.pendingCount(), 1)

        // Advance final 1ms -> expires and is discarded cleanly with zero files on disk
        clock.advance(1)
        assert.equal(clock.pendingCount(), 0)
        assert.deepEqual(await fs.readdir(dir), [])

        const lateChunk = await store.handleImageWrite({
          uploadId: 'expiring-up',
          seq: 1,
          dataB64: Buf.alloc(16).toString('base64'),
          last: true
        })
        assert.deepEqual(lateChunk, { ok: false, reason: 'invalid_upload' })

        // Out-of-order seq and invalid base64
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'seq-check',
            seq: 0,
            dataB64: part0.toString('base64'),
            last: false
          }),
          { ok: true }
        )
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'seq-check',
            seq: 2,
            dataB64: Buf.alloc(8).toString('base64'),
            last: true
          }),
          { ok: false, reason: 'invalid_upload' }
        )
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'bad-b64',
            seq: 0,
            dataB64: 'not!valid!base64***',
            last: true
          }),
          { ok: false, reason: 'invalid_upload' }
        )

        // Verify dispose clears remaining timers
        assert.deepEqual(
          await store.handleImageWrite({
            uploadId: 'pending-at-dispose',
            seq: 0,
            dataB64: part0.toString('base64'),
            last: false
          }),
          { ok: true }
        )
        assert.equal(clock.pendingCount(), 1)
        store.dispose()
        assert.equal(clock.pendingCount(), 0)
        assert.deepEqual(await fs.readdir(dir), [])
      } finally {
        store.dispose()
      }
    })
  })

  test('W3-13 & S3-03: path traversal & invalid IDs rejected before disk access; chunked imageRead (512 KiB) and thumbWrite (44 KiB ok / >44 KiB rejected)', async () => {
    await withTempDir(async (dir) => {
      const store = createImageStore({ dir })
      try {
        const badIds = [
          '../x',
          '../../etc/passwd',
          'a/b',
          '0123456789abcdef0123456789abcde', // 31 hex
          '0123456789abcdef0123456789abcdef0', // 33 hex
          '0123456789ABCDEF0123456789abcdef', // uppercase
          'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', // non-hex
          ''
        ]
        for (const badId of badIds) {
          assert.equal(await store.findImageFile(badId), null, `findImageFile(${badId})`)
          assert.deepEqual(
            await store.handleImageRead({ id: badId, kind: 'full', offset: 0 }),
            { ok: false, reason: 'invalid_id' },
            `imageRead full(${badId})`
          )
          assert.deepEqual(
            await store.handleImageRead({ id: badId, kind: 'thumb', offset: 0 }),
            { ok: false, reason: 'invalid_id' },
            `imageRead thumb(${badId})`
          )
          assert.deepEqual(
            await store.handleThumbWrite({
              id: badId,
              dataB64: Buf.alloc(16, 1).toString('base64')
            }),
            { ok: false, reason: 'invalid_id' },
            `thumbWrite(${badId})`
          )
        }

        // Valid 32-hex ID that does not exist -> missing
        const missingId = '0123456789abcdef0123456789abcdef'
        assert.deepEqual(
          await store.handleImageRead({ id: missingId, kind: 'full', offset: 0 }),
          { ok: false, reason: 'missing' }
        )
        assert.deepEqual(
          await store.handleImageRead({ id: missingId, kind: 'thumb', offset: 0 }),
          { ok: false, reason: 'missing' }
        )
        assert.deepEqual(
          await store.handleThumbWrite({
            id: missingId,
            dataB64: Buf.alloc(16, 1).toString('base64')
          }),
          { ok: false, reason: 'missing' }
        )

        // Save 2.5 MB PNG and read back in 512 KiB chunks (IMAGE_READ_CHUNK_BYTES) until done
        const totalSize = Math.floor(2.5 * 1024 * 1024)
        const original = makePngBuffer(totalSize, 800, 600, 0x7e)
        original[IMAGE_READ_CHUNK_BYTES] = 0x12
        original[IMAGE_READ_CHUNK_BYTES * 2] = 0x34
        const saved = await store.saveImageBuffer(original, { w: 800, h: 600 })
        assert.equal(saved.ok, true)
        if (!saved.ok) assert.fail('expected saved image')
        const id = saved.image.id
        assert.equal(isValidImageId(id), true)

        const chunks: Uint8Array[] = []
        let offset = 0
        let reads = 0
        while (true) {
          const readRes = await store.handleImageRead({ id, kind: 'full', offset })
          assert.equal(readRes.ok, true)
          if (!readRes.ok) assert.fail('expected chunk read ok')
          assert.equal(readRes.mime, 'image/png')
          const decoded = Buf.from(readRes.dataB64, 'base64')
          assert.ok(decoded.byteLength <= IMAGE_READ_CHUNK_BYTES)
          chunks.push(decoded)
          offset += decoded.byteLength
          reads += 1
          if (readRes.done) break
          assert.ok(reads < 10, 'read loop must terminate')
        }
        assert.equal(reads, 5)
        const reconstructed = Buf.concat(chunks)
        assert.equal(reconstructed.byteLength, totalSize)
        assert.equal(computeSha256(reconstructed), saved.image.sha256)

        // Missing thumb before thumbWrite
        assert.deepEqual(
          await store.handleImageRead({ id, kind: 'thumb', offset: 0 }),
          { ok: false, reason: 'missing' }
        )

        // 44 KiB + 1 byte thumb rejected with too_big
        const bigThumb = Buf.alloc(MAX_THUMB_BYTES + 1, 0xaa)
        assert.deepEqual(
          await store.handleThumbWrite({ id, dataB64: bigThumb.toString('base64') }),
          { ok: false, reason: 'too_big' }
        )
        assert.deepEqual(
          await store.handleImageRead({ id, kind: 'thumb', offset: 0 }),
          { ok: false, reason: 'missing' }
        )

        // 40 KiB thumb succeeds and reads back identically
        const okThumb = makeJpegBuffer(40 * 1024)
        assert.deepEqual(
          await store.handleThumbWrite({ id, dataB64: okThumb.toString('base64') }),
          { ok: true }
        )
        const thumbRead = await store.handleImageRead({ id, kind: 'thumb', offset: 0 })
        assert.equal(thumbRead.ok, true)
        if (!thumbRead.ok) assert.fail('expected thumb read ok')
        assert.equal(thumbRead.done, true)
        assert.equal(thumbRead.mime, 'image/jpeg')
        assert.equal(
          computeSha256(Buf.from(thumbRead.dataB64, 'base64')),
          computeSha256(okThumb)
        )

        // Exact 44 KiB (MAX_THUMB_BYTES) also succeeds
        const exactThumb = makeJpegBuffer(MAX_THUMB_BYTES)
        assert.deepEqual(
          await store.handleThumbWrite({ id, dataB64: exactThumb.toString('base64') }),
          { ok: true }
        )
      } finally {
        store.dispose()
      }
    })
  })

  test('U3-07 & W3-08: GC respects 10-min grace period, preserves referenced & unrelated files, removes stale unreferenced/.tmp files, and tolerates unlink failures', async () => {
    await withTempDir(async (parentDir) => {
      const clock = new FakeClock(1_700_000_000_000)

      // 1) Non-existent folder -> silent no-op without creating directory
      const nonExistent = path.join(parentDir, 'does-not-exist')
      const emptyStore = createImageStore({ dir: nonExistent, now: clock.now })
      const emptyRes = await emptyStore.runGarbageCollection(new Set())
      assert.deepEqual(emptyRes, { scanned: 0, deleted: 0 })
      assert.deepEqual(await fs.readdir(parentDir), [])

      // 2) Grace period, reference checks, .tmp cleanup, and unlink error resilience
      const imagesDir = path.join(parentDir, 'images')
      const refId = '11111111111111111111111111111111'
      const staleUnrefId = '22222222222222222222222222222222'
      const freshUnrefId = '33333333333333333333333333333333'
      const failOnceId = '44444444444444444444444444444444'

      const elevenMinAgo = new Date(clock.now() - 11 * 60 * 1000)
      const fiveMinAgo = new Date(clock.now() - 5 * 60 * 1000)

      // Create directory and seed files
      const seedStore = createImageStore({ dir: imagesDir, now: clock.now })
      await seedStore.saveImageBuffer(makePngBuffer(64), { w: 10, h: 10 })
      // Clean initial seeded file so we control exact names
      for (const f of await fs.readdir(imagesDir)) {
        await fs.unlink(path.join(imagesDir, f))
      }

      const writeAged = async (name: string, mtime: Date): Promise<void> => {
        const p = path.join(imagesDir, name)
        await fs.writeFile(p, Buf.from('data', 'utf8'))
        await fs.utimes(p, mtime, mtime)
      }

      await writeAged(`${refId}.png`, elevenMinAgo)
      await writeAged(`${refId}.thumb.jpg`, elevenMinAgo)
      await writeAged(`${refId}.png.tmp`, elevenMinAgo) // stale .tmp even for referenced id -> deleted
      await writeAged(`${staleUnrefId}.jpg`, elevenMinAgo)
      await writeAged(`${staleUnrefId}.thumb.jpg`, elevenMinAgo)
      await writeAged(`${freshUnrefId}.webp`, fiveMinAgo) // within 10 min grace -> kept
      await writeAged(`${freshUnrefId}.webp.tmp`, fiveMinAgo) // within 10 min grace -> kept
      await writeAged(`${failOnceId}.gif`, elevenMinAgo) // unlink throws on pass 1, succeeds on pass 2
      await writeAged('unrelated-note.txt', elevenMinAgo) // unrelated file -> never touched

      let failFirstUnlink = true
      const gcStore = createImageStore({
        dir: imagesDir,
        now: clock.now,
        unlinkFile: async (filePath) => {
          if (failFirstUnlink && path.basename(filePath) === `${failOnceId}.gif`) {
            failFirstUnlink = false
            const err = new Error('EACCES') as Error & { code: string }
            err.code = 'EACCES'
            throw err
          }
          await fs.unlink(filePath)
        }
      })

      const pass1 = await gcStore.runGarbageCollection(new Set([refId]))
      assert.equal(pass1.deleted, 3) // refId.png.tmp, staleUnrefId.jpg, staleUnrefId.thumb.jpg
      assert.deepEqual(
        (await fs.readdir(imagesDir)).sort(),
        [
          `${refId}.png`,
          `${refId}.thumb.jpg`,
          `${freshUnrefId}.webp`,
          `${freshUnrefId}.webp.tmp`,
          `${failOnceId}.gif`,
          'unrelated-note.txt'
        ].sort()
      )

      // Pass 2 (after advancing 5 min so fresh files reach exact 10-min grace boundary):
      // failOnceId.gif succeeds on retry AND freshUnrefId.* now hit IMAGE_GC_GRACE_MS and are deleted!
      clock.advance(IMAGE_GC_GRACE_MS - 5 * 60 * 1000)
      const pass2 = await gcStore.runGarbageCollection(new Set([refId]))
      assert.equal(pass2.deleted, 3) // failOnceId.gif, freshUnrefId.webp, freshUnrefId.webp.tmp
      assert.deepEqual(
        (await fs.readdir(imagesDir)).sort(),
        [`${refId}.png`, `${refId}.thumb.jpg`, 'unrelated-note.txt'].sort()
      )
    })
  })

  test('X2: writeFileAtomic / mkdir / readFile failures surface safe error codes via onError without leaking paths', async () => {
    await withTempDir(async (dir) => {
      const errors: Array<{ op: string; code: string }> = []
      let failMkdir = true
      let failThumbWrite = false

      const store = createImageStore({
        dir,
        onError: (info) => errors.push(info),
        fsOps: {
          mkdir: async (p, opts) => {
            if (failMkdir) {
              const err = new Error(`EACCES: permission denied, mkdir '${p}'`) as Error & {
                code: string
              }
              err.code = 'EACCES'
              throw err
            }
            return await fs.mkdir(p, opts)
          },
          writeFile: async (p, data) => {
            if (failThumbWrite && p.includes('.thumb.jpg')) {
              const err = new Error(`ENOSPC: no space left on device, write '${p}'`) as Error & {
                code: string
              }
              err.code = 'ENOSPC'
              throw err
            }
            await fs.writeFile(p, data)
          }
        }
      })

      try {
        const png = makePngBuffer(256, 32, 32, 0x33)
        const res1 = await store.saveImageBuffer(png, { w: 32, h: 32 })
        assert.deepEqual(res1, { ok: false, reason: 'write_failed' })
        assert.deepEqual(errors, [{ op: 'imageWrite', code: 'EACCES' }])

        failMkdir = false
        failThumbWrite = true
        const res2 = await store.saveImageBuffer(png, { w: 32, h: 32 })
        assert.equal(res2.ok, true)
        if (!res2.ok) assert.fail('expected save ok')

        const thumbRes = await store.handleThumbWrite({
          id: res2.image.id,
          dataB64: makeJpegBuffer(1024).toString('base64')
        })
        assert.deepEqual(thumbRes, { ok: false, reason: 'write_failed' })
        assert.deepEqual(errors, [
          { op: 'imageWrite', code: 'EACCES' },
          { op: 'thumbWrite', code: 'ENOSPC' }
        ])

        for (const e of errors) {
          assert.equal(e.code.includes(dir), false)
        }
      } finally {
        store.dispose()
      }
    })
  })
})
