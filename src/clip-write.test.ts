// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { Buffer as NodeBufferCtor } from 'node:buffer'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { execFile as nodeExecFile } from 'node:child_process'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeOs from 'node:os'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
import { assert, describe, test } from 'orca/testing'
import {
  CLIP_WRITE_SCRIPT,
  OSASCRIPT_MAX_BUFFER_BYTES,
  OSASCRIPT_PATH,
  OSASCRIPT_TIMEOUT_MS,
  extractClipWriteReason,
  resolveDefaultScriptsDir
} from './worker'

declare const process: {
  readonly platform: string
  readonly pid: number
  readonly env: Record<string, string | undefined>
}

interface NodeBufferLike extends Uint8Array {
  toString(encoding?: 'base64' | 'utf8' | 'hex'): string
}

interface NodeBufferStatic {
  from(data: string, encoding: 'base64' | 'utf8' | 'hex'): NodeBufferLike
}

interface NodeFsPromises {
  mkdtemp(prefix: string): Promise<string>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  writeFile(path: string, data: Uint8Array | string): Promise<void>
}

interface NodeOs {
  tmpdir(): string
}

interface NodePath {
  join(...paths: string[]): string
}

interface ExecResult {
  code: number | string | null
  stdout: string
  stderr: string
}

type RawExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    timeout?: number
    maxBuffer?: number
    encoding?: string
    env?: Record<string, string | undefined>
  },
  callback: (
    error: { code?: number | string | null } | null,
    stdout?: string,
    stderr?: string
  ) => void
) => void

const Buf = NodeBufferCtor as unknown as NodeBufferStatic
const fs = nodeFsPromises as unknown as NodeFsPromises
const os = nodeOs as unknown as NodeOs
const path = nodePath as unknown as NodePath
const rawExecFile = nodeExecFile as unknown as RawExecFileFn

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

// Valid minimal 1x1 fixtures for all 4 supported image formats.
const IMAGE_FIXTURES: ReadonlyArray<{ ext: string; label: string; bytes: NodeBufferLike }> = [
  {
    ext: 'png',
    label: 'PNG',
    bytes: Buf.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
      'base64'
    )
  },
  {
    ext: 'jpg',
    label: 'JPEG',
    bytes: Buf.from(
      '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwD4vooor+Uz/fw//9k=',
      'base64'
    )
  },
  {
    ext: 'gif',
    label: 'GIF',
    bytes: Buf.from(
      'R0lGODlhAQABAPAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==',
      'base64'
    )
  },
  {
    ext: 'webp',
    label: 'WebP',
    bytes: Buf.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64')
  }
]

const CLIP_WRITE_SCRIPT_PATH = path.join(resolveDefaultScriptsDir(), CLIP_WRITE_SCRIPT)
let pasteboardCounter = 0

function makePrivatePasteboardName(): string {
  pasteboardCounter += 1
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, '0')
  return `com.ondeck.test.${process.pid}.${pasteboardCounter}.${rand}`
}

function runOsascript(
  args: readonly string[],
  env?: Record<string, string | undefined>
): Promise<ExecResult> {
  return new Promise<ExecResult>((resolve) => {
    rawExecFile(
      OSASCRIPT_PATH,
      args,
      {
        timeout: OSASCRIPT_TIMEOUT_MS,
        maxBuffer: OSASCRIPT_MAX_BUFFER_BYTES,
        encoding: 'utf8',
        ...(env ? { env } : {})
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (error.code ?? 1) : 0,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : ''
        })
      }
    )
  })
}

interface PasteboardSnapshot {
  pngLen: number
  pngMagicHex: string
  tiffLen: number
  hasPlainText: boolean
  plainText: string | null
}

async function seedPrivatePasteboardText(pbName: string, text: string): Promise<void> {
  const script = [
    'ObjC.import("AppKit");',
    `var pb = $.NSPasteboard.pasteboardWithName(${JSON.stringify(pbName)});`,
    'pb.clearContents;',
    `var ok = pb.setStringForType(${JSON.stringify(text)}, "public.utf8-plain-text");`,
    'JSON.stringify({ ok: !!ok });'
  ].join('\n')
  const res = await runOsascript(['-l', 'JavaScript', '-e', script])
  assert.equal(res.code, 0, `seed pasteboard failed: ${res.stderr}`)
}

async function inspectPrivatePasteboard(pbName: string): Promise<PasteboardSnapshot> {
  const script = [
    'ObjC.import("AppKit");',
    'ObjC.import("Foundation");',
    'function isNil(o) { return !o || (typeof o.isNil === "function" && o.isNil()); }',
    `var pb = $.NSPasteboard.pasteboardWithName(${JSON.stringify(pbName)});`,
    'var png = pb.dataForType("public.png");',
    'var tiff = pb.dataForType("public.tiff");',
    'var txt = pb.stringForType("public.utf8-plain-text");',
    'var pngB64 = !isNil(png) ? ObjC.unwrap(png.base64EncodedStringWithOptions(0)) : "";',
    'var plain = !isNil(txt) ? ObjC.unwrap(txt) : null;',
    'JSON.stringify({',
    '  pngLen: !isNil(png) ? Number(png.length) : 0,',
    '  pngB64: pngB64,',
    '  tiffLen: !isNil(tiff) ? Number(tiff.length) : 0,',
    '  hasPlainText: plain !== null,',
    '  plainText: plain',
    '});'
  ].join('\n')
  const res = await runOsascript(['-l', 'JavaScript', '-e', script])
  assert.equal(res.code, 0, `inspect pasteboard failed: ${res.stderr}`)
  const parsed = JSON.parse(res.stdout.trim()) as {
    pngLen: number
    pngB64: string
    tiffLen: number
    hasPlainText: boolean
    plainText: string | null
  }
  const pngBytes = parsed.pngB64 ? Buf.from(parsed.pngB64, 'base64') : Buf.from('', 'utf8')
  const pngMagicHex = Array.from(pngBytes.subarray(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return {
    pngLen: parsed.pngLen,
    pngMagicHex,
    tiffLen: parsed.tiffLen,
    hasPlainText: parsed.hasPlainText,
    plainText: parsed.plainText
  }
}

async function releasePrivatePasteboard(pbName: string): Promise<void> {
  const script = [
    'ObjC.import("AppKit");',
    `var pb = $.NSPasteboard.pasteboardWithName(${JSON.stringify(pbName)});`,
    'if (pb && !(typeof pb.isNil === "function" && pb.isNil())) { pb.releaseGlobally; }'
  ].join('\n')
  await runOsascript(['-l', 'JavaScript', '-e', script])
}

async function withTempDirAndPrivatePasteboard(
  fn: (ctx: { tempDir: string; pbName: string }) => Promise<void>
): Promise<void> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'on-deck-clip-write-'))
  const pbName = makePrivatePasteboardName()
  try {
    await fn({ tempDir, pbName })
  } finally {
    try {
      await releasePrivatePasteboard(pbName)
    } catch {
      // Ignore cleanup errors for private test pasteboard.
    }
    await fs.rm(tempDir, { recursive: true, force: true })
  }
}

const EXPECTED_PNG_MAGIC_HEX = Array.from(PNG_MAGIC)
  .map((b) => b.toString(16).padStart(2, '0'))
  .join('')

describe('On Deck v0.3.3 real osascript clip-write.js (Z-01 & Z-03)', () => {
  if (process.platform !== 'darwin') {
    test('non-darwin platform notice', () => {
      assert.ok(process.platform.length > 0)
    })
    return
  }

  test('Z-01: real osascript writes valid public.png (with PNG magic) & public.tiff with zero plain-text for all 4 formats (PNG, JPEG, GIF, WebP)', async () => {
    await withTempDirAndPrivatePasteboard(async ({ tempDir, pbName }) => {
      for (const fixture of IMAGE_FIXTURES) {
        const imgPath = path.join(tempDir, `sample.${fixture.ext}`)
        await fs.writeFile(imgPath, fixture.bytes)

        // Seed sentinel text beforehand to confirm successful write replaces prior contents cleanly
        await seedPrivatePasteboardText(pbName, `PRIOR_${fixture.label}`)

        const res = await runOsascript(
          ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH, imgPath],
          { ...process.env, ON_DECK_TEST_PASTEBOARD: pbName }
        )
        assert.equal(res.code, 0, `${fixture.label} failed: stderr=${res.stderr}`)
        assert.equal(res.stdout.trim(), '{"ok":true}', `${fixture.label} stdout mismatch`)

        const snap = await inspectPrivatePasteboard(pbName)
        assert.ok(snap.pngLen > 8, `${fixture.label}: expected non-empty public.png`)
        assert.equal(
          snap.pngMagicHex,
          EXPECTED_PNG_MAGIC_HEX,
          `${fixture.label}: public.png must start with PNG magic bytes`
        )
        assert.ok(snap.tiffLen > 0, `${fixture.label}: expected non-empty public.tiff`)
        assert.equal(
          snap.hasPlainText,
          false,
          `${fixture.label}: public.utf8-plain-text must not be present`
        )
      }
    })
  })

  test('Z-01: real osascript succeeds under Orca 1.4.301 stripped allowlisted worker env', async () => {
    await withTempDirAndPrivatePasteboard(async ({ tempDir, pbName }) => {
      const pngPath = path.join(tempDir, 'stripped-env.png')
      await fs.writeFile(pngPath, IMAGE_FIXTURES[0].bytes)

      const strippedEnv: Record<string, string | undefined> = {
        HOME: process.env.HOME ?? '/tmp',
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
        USER: process.env.USER ?? 'user',
        LANG: 'en_US.UTF-8',
        ON_DECK_TEST_PASTEBOARD: pbName
      }

      const res = await runOsascript(
        ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH, pngPath],
        strippedEnv
      )
      assert.equal(res.code, 0, `stripped env failed: stderr=${res.stderr}`)
      assert.equal(res.stdout.trim(), '{"ok":true}')

      const snap = await inspectPrivatePasteboard(pbName)
      assert.ok(snap.pngLen > 8)
      assert.equal(snap.pngMagicHex, EXPECTED_PNG_MAGIC_HEX)
      assert.ok(snap.tiffLen > 0)
      assert.equal(snap.hasPlainText, false)
    })
  })

  test('Z-03: failed clip-write.js (missing file, corrupt file, missing/extra argv) exits non-zero with allowlisted reason and NEVER clears prior clipboard contents', async () => {
    await withTempDirAndPrivatePasteboard(async ({ tempDir, pbName }) => {
      const sentinel = 'ON_DECK_Z03_SENTINEL_MUST_SURVIVE'
      const missingPath = path.join(tempDir, 'does-not-exist.png')
      const corruptPath = path.join(tempDir, 'corrupt.png')
      await fs.writeFile(corruptPath, 'definitely not valid image bytes')

      const envWithTestPb = { ...process.env, ON_DECK_TEST_PASTEBOARD: pbName }

      const failureCases: ReadonlyArray<{
        label: string
        args: readonly string[]
        expectedReason: string
      }> = [
        {
          label: 'missing file',
          args: ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH, missingPath],
          expectedReason: 'invalid_image'
        },
        {
          label: 'corrupt non-image file',
          args: ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH, corruptPath],
          expectedReason: 'invalid_image'
        },
        {
          label: 'missing argv',
          args: ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH],
          expectedReason: 'invalid_args'
        },
        {
          label: 'extra argv',
          args: ['-l', 'JavaScript', CLIP_WRITE_SCRIPT_PATH, corruptPath, 'extra'],
          expectedReason: 'invalid_args'
        }
      ]

      for (const tc of failureCases) {
        await seedPrivatePasteboardText(pbName, sentinel)
        const beforeSnap = await inspectPrivatePasteboard(pbName)
        assert.equal(beforeSnap.plainText, sentinel, `${tc.label}: sentinel setup failed`)

        const res = await runOsascript(tc.args, envWithTestPb)
        assert.notEqual(res.code, 0, `${tc.label}: expected non-zero exit code`)
        assert.equal(
          extractClipWriteReason(res.stderr),
          tc.expectedReason,
          `${tc.label}: unexpected reason from stderr=${res.stderr}`
        )

        const afterSnap = await inspectPrivatePasteboard(pbName)
        assert.equal(
          afterSnap.plainText,
          sentinel,
          `${tc.label}: failed copy MUST NOT clear existing clipboard contents`
        )
        assert.equal(afterSnap.pngLen, 0, `${tc.label}: failed copy must not write public.png`)
        assert.equal(afterSnap.tiffLen, 0, `${tc.label}: failed copy must not write public.tiff`)
      }
    })
  })
})
