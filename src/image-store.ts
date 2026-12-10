// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { Buffer as NodeBufferCtor } from 'node:buffer'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { createHash as nodeCreateHash, randomBytes as nodeRandomBytes } from 'node:crypto'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
import {
  IMAGE_GC_GRACE_MS,
  IMAGE_READ_CHUNK_BYTES,
  IMAGE_UPLOAD_TIMEOUT_MS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_TOTAL_BYTES,
  MAX_THUMB_BYTES,
  isValidImageId,
  type DraftImage,
  type ImageMime
} from './model'
import type {
  ImageReadErrorReason,
  ImageWriteErrorReason,
  ThumbWriteErrorReason
} from './protocol'

declare const process: {
  readonly env: Record<string, string | undefined>
}

interface NodeBufferLike extends Uint8Array {
  toString(encoding?: 'base64' | 'utf8' | 'hex'): string
  subarray(start?: number, end?: number): NodeBufferLike
}

interface NodeBufferStatic {
  from(data: string, encoding: 'base64' | 'utf8' | 'hex'): NodeBufferLike
  from(data: Uint8Array): NodeBufferLike
  concat(list: readonly Uint8Array[]): NodeBufferLike
  alloc(size: number): NodeBufferLike
}

interface NodeHash {
  update(data: Uint8Array): NodeHash
  digest(encoding: 'hex'): string
}

interface NodeFileStat {
  size: number
  mtimeMs: number
  isFile(): boolean
}

interface NodeFileHandle {
  stat(): Promise<NodeFileStat>
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number; buffer: Uint8Array }>
  close(): Promise<void>
}

interface NodeFsPromises {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<NodeFileStat>
  readFile(path: string): Promise<NodeBufferLike>
  writeFile(path: string, data: Uint8Array): Promise<void>
  rename(oldPath: string, newPath: string): Promise<void>
  unlink(path: string): Promise<void>
  open(path: string, flags: string): Promise<NodeFileHandle>
}

interface NodePath {
  readonly sep: string
  basename(p: string): string
  join(...paths: string[]): string
  resolve(...paths: string[]): string
}

const Buf = NodeBufferCtor as unknown as NodeBufferStatic
const createHash = nodeCreateHash as unknown as (algorithm: string) => NodeHash
const defaultRandomBytes = nodeRandomBytes as unknown as (size: number) => NodeBufferLike
const fsPromises = nodeFsPromises as unknown as NodeFsPromises
const path = nodePath as unknown as NodePath

export type ImageExt = 'png' | 'jpg' | 'gif' | 'webp'
export type ImageStoreTimerHandle = unknown

export const IMAGE_EXTENSIONS: readonly ImageExt[] = ['png', 'jpg', 'gif', 'webp'] as const

const MIME_TO_EXT: Readonly<Record<ImageMime, ImageExt>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}

const EXT_TO_MIME: Readonly<Record<ImageExt, ImageMime>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp'
}

const BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/
const GC_IMAGE_FILE_REGEX = /^([0-9a-f]{32})\.(?:png|jpg|gif|webp|thumb\.jpg)(?:\.tmp)?$/
const MAX_UPLOAD_ID_LENGTH = 128

export interface ImageWriteInput {
  uploadId: string
  seq: number
  dataB64: string
  last: boolean
  mime?: string
  w?: number
  h?: number
}

export type ImageWriteOutput =
  | { ok: true; image?: DraftImage }
  | { ok: false; reason: ImageWriteErrorReason; bytes?: number }

export type ImageSaveResult =
  | { ok: true; image: DraftImage }
  | { ok: false; reason: ImageWriteErrorReason; bytes?: number }

export interface ImageReadInput {
  id: string
  kind: 'thumb' | 'full'
  offset: number
}

export type ImageReadOutput =
  | { ok: true; dataB64: string; done: boolean; mime: ImageMime }
  | { ok: false; reason: ImageReadErrorReason }

export interface ThumbWriteInput {
  id: string
  dataB64: string
}

export interface ThumbWriteOutput {
  ok: boolean
  reason?: ThumbWriteErrorReason
}

export interface FoundImageFile {
  filePath: string
  mime: ImageMime
}

export interface GarbageCollectionResult {
  scanned: number
  deleted: number
}

export interface ImageStoreFsOps {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<NodeFileStat>
  readFile(path: string): Promise<NodeBufferLike>
  writeFile(path: string, data: Uint8Array): Promise<void>
  rename(oldPath: string, newPath: string): Promise<void>
  unlink(path: string): Promise<void>
  open(path: string, flags: string): Promise<NodeFileHandle>
}

export interface ImageStoreFsErrorInfo {
  op: 'imageWrite' | 'imageRead' | 'thumbWrite'
  code: string
}

export interface ImageStoreOptions {
  dir: string
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => ImageStoreTimerHandle
  clearTimeout?: (handle: ImageStoreTimerHandle) => void
  randomBytes?: (size: number) => Uint8Array
  generateId?: () => string
  maxImageBytes?: number
  maxTotalBytes?: number
  maxThumbBytes?: number
  chunkBytes?: number
  uploadTimeoutMs?: number
  gcGraceMs?: number
  unlinkFile?: (filePath: string) => Promise<void>
  fsOps?: Partial<ImageStoreFsOps>
  onError?: (info: ImageStoreFsErrorInfo) => void
}

export interface ImageStore {
  readonly dir: string
  saveImageBuffer(buf: Uint8Array, dims?: { w?: number; h?: number }): Promise<ImageSaveResult>
  findImageFile(id: string): Promise<FoundImageFile | null>
  handleImageWrite(input: ImageWriteInput): Promise<ImageWriteOutput>
  handleImageRead(input: ImageReadInput): Promise<ImageReadOutput>
  handleThumbWrite(input: ThumbWriteInput): Promise<ThumbWriteOutput>
  runGarbageCollection(referencedIds: ReadonlySet<string>): Promise<GarbageCollectionResult>
  dispose(): void
}

interface PendingUpload {
  chunks: Uint8Array[]
  totalBytes: number
  nextSeq: number
  w?: number
  h?: number
  timer: ImageStoreTimerHandle
}

/**
 * Returns the default image storage folder under macOS Application Support:
 * `<homeDir>/Library/Application Support/On Deck/images`.
 */
export function getDefaultImagesDir(homeDir: string = process.env.HOME || ''): string {
  return path.join(homeDir, 'Library', 'Application Support', 'On Deck', 'images')
}

export function mimeToExt(mime: ImageMime): ImageExt {
  return MIME_TO_EXT[mime]
}

export function extToMime(ext: ImageExt): ImageMime {
  return EXT_TO_MIME[ext]
}

/**
 * Sniffs exact magic bytes for PNG, JPEG, GIF87a/GIF89a, and WebP.
 * Returns `null` for any other payload (PDF, SVG, HTML, random bytes, truncated header).
 */
export function sniffImageMime(buf: Uint8Array): ImageMime | null {
  if (!(buf instanceof Uint8Array) || buf.byteLength < 3) {
    return null
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png'
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }

  // GIF: GIF87a or GIF89a
  if (
    buf.byteLength >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif'
  }

  // WebP: RIFF....WEBP
  if (
    buf.byteLength >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

/**
 * Computes lowercase 64-character hex SHA-256 digest via Node's `node:crypto`.
 */
export function computeSha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

function decodeBase64Strict(dataB64: unknown): NodeBufferLike | null {
  if (typeof dataB64 !== 'string') {
    return null
  }
  if (dataB64.length === 0) {
    return Buf.alloc(0)
  }
  if (dataB64.length % 4 !== 0 || !BASE64_REGEX.test(dataB64)) {
    return null
  }
  return Buf.from(dataB64, 'base64')
}

function bytesToHexLower(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function parseBasicDimsFromHeader(buf: Uint8Array, mime: ImageMime): { w: number; h: number } | null {
  // PNG IHDR chunk width/height at bytes 16..23 (big-endian uint32)
  if (mime === 'image/png' && buf.byteLength >= 24) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const w = view.getUint32(16, false)
    const h = view.getUint32(20, false)
    if (w > 0 && h > 0) {
      return { w, h }
    }
  }
  // GIF logical screen width/height at bytes 6..9 (little-endian uint16)
  if (mime === 'image/gif' && buf.byteLength >= 10) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const w = view.getUint16(6, true)
    const h = view.getUint16(8, true)
    if (w > 0 && h > 0) {
      return { w, h }
    }
  }
  return null
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT'
}

const SAFE_ERROR_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/

function extractSafeErrorCode(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const raw = (err as { code?: unknown }).code
    if (raw !== undefined && raw !== null) {
      const code = String(raw)
      if (SAFE_ERROR_CODE_REGEX.test(code)) {
        return code
      }
    }
  }
  return fallback
}

export function createImageStore(options: ImageStoreOptions): ImageStore {
  if (typeof options.dir !== 'string' || options.dir.trim().length === 0) {
    throw new Error('invalid_images_dir')
  }
  const resolvedDir = path.resolve(options.dir)
  const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`
  const fs: ImageStoreFsOps = {
    mkdir: options.fsOps?.mkdir ?? ((p, opts) => fsPromises.mkdir(p, opts)),
    readdir: options.fsOps?.readdir ?? ((p) => fsPromises.readdir(p)),
    stat: options.fsOps?.stat ?? ((p) => fsPromises.stat(p)),
    readFile: options.fsOps?.readFile ?? ((p) => fsPromises.readFile(p)),
    writeFile: options.fsOps?.writeFile ?? ((p, data) => fsPromises.writeFile(p, data)),
    rename: options.fsOps?.rename ?? ((oldP, newP) => fsPromises.rename(oldP, newP)),
    unlink: options.fsOps?.unlink ?? ((p) => fsPromises.unlink(p)),
    open: options.fsOps?.open ?? ((p, flags) => fsPromises.open(p, flags))
  }
  const now = options.now ?? (() => Date.now())
  const setTimer =
    options.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms))
  const clearTimer =
    options.clearTimeout ??
    ((handle: ImageStoreTimerHandle) => globalThis.clearTimeout(handle as number))
  const randomBytesFn = options.randomBytes ?? ((size: number) => defaultRandomBytes(size))
  const maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? MAX_IMAGES_TOTAL_BYTES
  const maxThumbBytes = options.maxThumbBytes ?? MAX_THUMB_BYTES
  const chunkBytes = options.chunkBytes ?? IMAGE_READ_CHUNK_BYTES
  const uploadTimeoutMs = options.uploadTimeoutMs ?? IMAGE_UPLOAD_TIMEOUT_MS
  const gcGraceMs = options.gcGraceMs ?? IMAGE_GC_GRACE_MS
  const unlinkFile = options.unlinkFile ?? fs.unlink
  const onError = options.onError

  const uploads = new Map<string, PendingUpload>()
  let writeChain: Promise<void> = Promise.resolve()

  function resolveSafePath(filename: string): string {
    if (
      filename.length === 0 ||
      filename.includes('/') ||
      filename.includes('\\') ||
      filename.includes('..') ||
      path.basename(filename) !== filename
    ) {
      throw new Error('invalid_filename')
    }
    const candidate = path.resolve(resolvedDir, filename)
    if (!candidate.startsWith(dirPrefix)) {
      throw new Error('path_outside_images_dir')
    }
    return candidate
  }

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = writeChain.then(task, task)
    writeChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function nextIdCandidate(): string {
    if (options.generateId) {
      const generated = options.generateId()
      if (!isValidImageId(generated)) {
        throw new Error('invalid_generated_id')
      }
      return generated
    }
    return bytesToHexLower(randomBytesFn(16))
  }

  async function measureFolderBytes(): Promise<number> {
    let entries: string[]
    try {
      entries = await fs.readdir(resolvedDir)
    } catch (err) {
      if (isEnoent(err)) {
        return 0
      }
      throw err
    }

    let total = 0
    for (const entry of entries) {
      let fullPath: string
      try {
        fullPath = resolveSafePath(entry)
      } catch {
        continue
      }
      try {
        const st = await fs.stat(fullPath)
        if (st.isFile()) {
          total += st.size
        }
      } catch {
        // Ignore files concurrently removed.
      }
    }
    return total
  }

  async function findImageFile(id: string): Promise<FoundImageFile | null> {
    if (!isValidImageId(id)) {
      return null
    }
    for (const ext of IMAGE_EXTENSIONS) {
      const filePath = resolveSafePath(`${id}.${ext}`)
      try {
        const st = await fs.stat(filePath)
        if (st.isFile()) {
          return { filePath, mime: extToMime(ext) }
        }
      } catch {
        // Try next extension.
      }
    }
    return null
  }

  async function writeFileAtomic(filename: string, data: Uint8Array): Promise<void> {
    const finalPath = resolveSafePath(filename)
    const tmpPath = resolveSafePath(`${filename}.tmp`)
    try {
      await fs.mkdir(resolvedDir, { recursive: true })
      await fs.writeFile(tmpPath, data)
      await fs.rename(tmpPath, finalPath)
    } catch (err) {
      try {
        await unlinkFile(tmpPath)
      } catch {
        // Best-effort cleanup of incomplete tmp file.
      }
      throw err
    }
  }

  async function saveImageBuffer(
    buf: Uint8Array,
    dims?: { w?: number; h?: number }
  ): Promise<ImageSaveResult> {
    if (!(buf instanceof Uint8Array)) {
      return { ok: false, reason: 'bad_image' }
    }
    if (buf.byteLength > maxImageBytes) {
      return { ok: false, reason: 'too_big', bytes: buf.byteLength }
    }

    const mime = sniffImageMime(buf)
    if (!mime) {
      return { ok: false, reason: 'bad_image' }
    }

    const headerDims = parseBasicDimsFromHeader(buf, mime)
    const w = isPositiveFinite(dims?.w) ? dims.w : (headerDims?.w ?? 1)
    const h = isPositiveFinite(dims?.h) ? dims.h : (headerDims?.h ?? 1)
    const sha256 = computeSha256(buf)

    return enqueueWrite(async (): Promise<ImageSaveResult> => {
      let currentTotal: number
      try {
        currentTotal = await measureFolderBytes()
      } catch (err) {
        onError?.({ op: 'imageWrite', code: extractSafeErrorCode(err, 'stat_failed') })
        return { ok: false, reason: 'write_failed' }
      }

      if (currentTotal + buf.byteLength > maxTotalBytes) {
        return { ok: false, reason: 'full', bytes: buf.byteLength }
      }

      let id = ''
      for (let attempt = 0; attempt < 8; attempt += 1) {
        let candidate: string
        try {
          candidate = nextIdCandidate()
        } catch (err) {
          onError?.({ op: 'imageWrite', code: extractSafeErrorCode(err, 'id_failed') })
          return { ok: false, reason: 'write_failed' }
        }
        const existing = await findImageFile(candidate)
        if (!existing) {
          id = candidate
          break
        }
      }
      if (!isValidImageId(id)) {
        return { ok: false, reason: 'write_failed' }
      }

      const ext = mimeToExt(mime)
      try {
        await writeFileAtomic(`${id}.${ext}`, buf)
      } catch (err) {
        onError?.({ op: 'imageWrite', code: extractSafeErrorCode(err, 'write_failed') })
        return { ok: false, reason: 'write_failed' }
      }

      return {
        ok: true,
        image: {
          id,
          mime,
          bytes: buf.byteLength,
          w,
          h,
          sha256
        }
      }
    })
  }

  function discardUpload(uploadId: string): void {
    const existing = uploads.get(uploadId)
    if (!existing) return
    clearTimer(existing.timer)
    uploads.delete(uploadId)
  }

  function scheduleUploadExpiry(uploadId: string): ImageStoreTimerHandle {
    return setTimer(() => {
      uploads.delete(uploadId)
    }, uploadTimeoutMs)
  }

  async function handleImageWrite(input: ImageWriteInput): Promise<ImageWriteOutput> {
    if (
      !input ||
      typeof input.uploadId !== 'string' ||
      input.uploadId.trim().length === 0 ||
      input.uploadId.length > MAX_UPLOAD_ID_LENGTH ||
      typeof input.seq !== 'number' ||
      !Number.isInteger(input.seq) ||
      input.seq < 0 ||
      typeof input.last !== 'boolean' ||
      typeof input.dataB64 !== 'string'
    ) {
      return { ok: false, reason: 'invalid_upload' }
    }

    const chunk = decodeBase64Strict(input.dataB64)
    if (chunk === null) {
      discardUpload(input.uploadId)
      return { ok: false, reason: 'invalid_upload' }
    }

    if (input.seq === 0) {
      if (uploads.has(input.uploadId)) {
        return { ok: false, reason: 'invalid_upload' }
      }
      if (chunk.byteLength > maxImageBytes) {
        return { ok: false, reason: 'too_big', bytes: chunk.byteLength }
      }
      if (input.last) {
        return saveImageBuffer(chunk, { w: input.w, h: input.h })
      }
      const timer = scheduleUploadExpiry(input.uploadId)
      uploads.set(input.uploadId, {
        chunks: [chunk],
        totalBytes: chunk.byteLength,
        nextSeq: 1,
        w: input.w,
        h: input.h,
        timer
      })
      return { ok: true }
    }

    const existing = uploads.get(input.uploadId)
    if (!existing) {
      return { ok: false, reason: 'invalid_upload' }
    }
    if (input.seq !== existing.nextSeq) {
      discardUpload(input.uploadId)
      return { ok: false, reason: 'invalid_upload' }
    }

    const nextTotal = existing.totalBytes + chunk.byteLength
    if (nextTotal > maxImageBytes) {
      discardUpload(input.uploadId)
      return { ok: false, reason: 'too_big', bytes: nextTotal }
    }

    existing.chunks.push(chunk)
    existing.totalBytes = nextTotal
    existing.nextSeq += 1
    if (input.w !== undefined) {
      existing.w = input.w
    }
    if (input.h !== undefined) {
      existing.h = input.h
    }

    if (!input.last) {
      clearTimer(existing.timer)
      existing.timer = scheduleUploadExpiry(input.uploadId)
      return { ok: true }
    }

    clearTimer(existing.timer)
    uploads.delete(input.uploadId)
    const fullBuffer = Buf.concat(existing.chunks)
    return saveImageBuffer(fullBuffer, { w: existing.w, h: existing.h })
  }

  async function readFileChunk(
    filePath: string,
    offset: number,
    mime: ImageMime
  ): Promise<ImageReadOutput> {
    let fh: NodeFileHandle | null = null
    try {
      fh = await fs.open(filePath, 'r')
      const st = await fh.stat()
      if (!st.isFile()) {
        return { ok: false, reason: 'missing' }
      }
      if (offset >= st.size) {
        return { ok: true, dataB64: '', done: true, mime }
      }
      const toRead = Math.min(chunkBytes, st.size - offset)
      const target = Buf.alloc(toRead)
      const { bytesRead } = await fh.read(target, 0, toRead, offset)
      const slice = bytesRead === toRead ? target : target.subarray(0, bytesRead)
      const done = offset + bytesRead >= st.size
      return {
        ok: true,
        dataB64: slice.toString('base64'),
        done,
        mime
      }
    } catch (err) {
      if (!isEnoent(err)) {
        onError?.({ op: 'imageRead', code: extractSafeErrorCode(err, 'read_failed') })
      }
      return { ok: false, reason: 'missing' }
    } finally {
      if (fh) {
        try {
          await fh.close()
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  async function handleImageRead(input: ImageReadInput): Promise<ImageReadOutput> {
    if (!input || !isValidImageId(input.id)) {
      return { ok: false, reason: 'invalid_id' }
    }
    if (
      (input.kind !== 'thumb' && input.kind !== 'full') ||
      typeof input.offset !== 'number' ||
      !Number.isInteger(input.offset) ||
      input.offset < 0
    ) {
      return { ok: false, reason: 'missing' }
    }

    if (input.kind === 'thumb') {
      const thumbPath = resolveSafePath(`${input.id}.thumb.jpg`)
      return readFileChunk(thumbPath, input.offset, 'image/jpeg')
    }

    const found = await findImageFile(input.id)
    if (!found) {
      return { ok: false, reason: 'missing' }
    }
    return readFileChunk(found.filePath, input.offset, found.mime)
  }

  async function handleThumbWrite(input: ThumbWriteInput): Promise<ThumbWriteOutput> {
    if (!input || !isValidImageId(input.id)) {
      return { ok: false, reason: 'invalid_id' }
    }
    const found = await findImageFile(input.id)
    if (!found) {
      return { ok: false, reason: 'missing' }
    }

    const buf = decodeBase64Strict(input.dataB64)
    if (buf === null || buf.byteLength === 0) {
      return { ok: false, reason: 'write_failed' }
    }
    if (buf.byteLength > maxThumbBytes) {
      return { ok: false, reason: 'too_big' }
    }

    try {
      await writeFileAtomic(`${input.id}.thumb.jpg`, buf)
      return { ok: true }
    } catch (err) {
      onError?.({ op: 'thumbWrite', code: extractSafeErrorCode(err, 'write_failed') })
      return { ok: false, reason: 'write_failed' }
    }
  }

  async function runGarbageCollection(
    referencedIds: ReadonlySet<string>
  ): Promise<GarbageCollectionResult> {
    let entries: string[]
    try {
      entries = await fs.readdir(resolvedDir)
    } catch {
      return { scanned: 0, deleted: 0 }
    }

    const currentNow = now()
    let scanned = 0
    let deleted = 0

    for (const entry of entries) {
      const isTmp = entry.endsWith('.tmp')
      const match = GC_IMAGE_FILE_REGEX.exec(entry)
      if (!isTmp && !match) {
        continue
      }

      let fullPath: string
      try {
        fullPath = resolveSafePath(entry)
      } catch {
        continue
      }

      let st: NodeFileStat
      try {
        st = await fs.stat(fullPath)
      } catch {
        continue
      }
      if (!st.isFile()) {
        continue
      }

      scanned += 1
      const ageMs = currentNow - st.mtimeMs
      if (ageMs < gcGraceMs) {
        continue
      }

      const imageId = match ? match[1] : null
      const shouldDelete = isTmp || (imageId !== null && !referencedIds.has(imageId))
      if (!shouldDelete) {
        continue
      }

      try {
        await unlinkFile(fullPath)
        deleted += 1
      } catch {
        // Never throw on individual unlink failure (W3-08); retry on next GC pass.
      }
    }

    return { scanned, deleted }
  }

  function dispose(): void {
    for (const entry of uploads.values()) {
      clearTimer(entry.timer)
    }
    uploads.clear()
  }

  return {
    dir: resolvedDir,
    saveImageBuffer,
    findImageFile,
    handleImageWrite,
    handleImageRead,
    handleThumbWrite,
    runGarbageCollection,
    dispose
  }
}
