import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@hackdevcode/dsh-brand'
import { refuseUtf16Rewrite, type FsInfo, type FsTarget, type FsTargetKey, type FsVersion } from '@hackdevcode/dsh-fs'

const target: FsTarget = { targetKey: brandString<FsTargetKey>('a.txt'), displayPath: 'a.txt' }
const info = (size: number): FsInfo => ({ version: brandString<FsVersion>('v1'), type: 'file', size })

describe('refuseUtf16Rewrite', () => {
  it.each([[[0xFF, 0xFE, 0x61, 0x00]], [[0xFE, 0xFF, 0x00, 0x61]]])('refuses text that was decoded from %j', async (bytes) => {
    const readBytes = vi.fn().mockResolvedValue(Uint8Array.from(bytes))
    await expect(refuseUtf16Rewrite({ readBytes }, target, info(4), 'a', 'patch'))
      .rejects.toMatchObject({ name: 'FsError', code: 'FS_NOT_TEXT', message: 'cannot patch "a.txt": UTF-16 text; convert it to UTF-8 first' })
  })

  it('accepts UTF-8 text of the same size, and reads no bytes for any other size', async () => {
    const readBytes = vi.fn().mockResolvedValue(Uint8Array.of(0xEF, 0xBB, 0xBF, 0x61))
    await refuseUtf16Rewrite({ readBytes }, target, info(4), 'a', 'edit')
    expect(readBytes).toHaveBeenCalledTimes(1)
    await refuseUtf16Rewrite({ readBytes }, target, info(3), 'abc', 'edit')
    expect(readBytes).toHaveBeenCalledTimes(1)
  })
})
