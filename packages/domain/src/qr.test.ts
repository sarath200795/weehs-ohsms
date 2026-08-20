import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  QR_TOKEN_LENGTH,
  QR_TOKEN_PATTERN,
  generateQrToken,
  isQrToken,
  qrPathFor,
  qrTokenOf,
  qrUrlFor,
  tokenFromQrValue,
} from './qr'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('generateQrToken', () => {
  it('produces a token of the declared length from the declared alphabet', () => {
    const token = generateQrToken()
    expect(token).toHaveLength(QR_TOKEN_LENGTH)
    expect(token).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]+$/)
  })

  it('produces a token that is itself a valid token', () => {
    // The two halves of the scheme have to agree: a code this system prints must
    // be one that tokenFromQrValue will accept back off a label.
    expect(isQrToken(generateQrToken())).toBe(true)
  })

  it('omits the characters people transcribe wrongly', () => {
    // I/1, O/0 and U/V. Sampled rather than reasoned about, because the guarantee
    // is about the alphabet constant and a typo in it would not fail anywhere else.
    const sample = Array.from({ length: 200 }, () => generateQrToken()).join('')
    expect(sample).not.toMatch(/[ILOU]/)
  })

  it('draws from crypto.getRandomValues, never Math.random', () => {
    // The whole security property is that a token cannot be predicted from other
    // tokens. Math.random's state is recoverable from a handful of outputs, and
    // anyone can collect outputs by photographing labels on a wall.
    const crypto = vi.spyOn(globalThis.crypto, 'getRandomValues')
    const random = vi.spyOn(Math, 'random')

    generateQrToken()

    expect(crypto).toHaveBeenCalledTimes(1)
    expect(random).not.toHaveBeenCalled()
  })

  it('asks for one random byte per output character', () => {
    const crypto = vi.spyOn(globalThis.crypto, 'getRandomValues')
    generateQrToken()
    const requested = crypto.mock.calls[0]?.[0] as Uint8Array | undefined
    expect(requested?.length).toBe(QR_TOKEN_LENGTH)
  })

  it('maps bytes through the alphabet with a 5-bit mask, without bias', () => {
    // Byte 0 and byte 32 must land on the same symbol; byte 31 on the last one.
    const from = (fillWith: number) =>
      generateQrToken((bytes) => bytes.fill(fillWith))

    expect(from(0)).toBe('0'.repeat(QR_TOKEN_LENGTH))
    expect(from(32)).toBe('0'.repeat(QR_TOKEN_LENGTH))
    expect(from(31)).toBe('Z'.repeat(QR_TOKEN_LENGTH))
    expect(from(255)).toBe('Z'.repeat(QR_TOKEN_LENGTH))
  })

  it('does not repeat itself across a large batch', () => {
    const tokens = new Set(Array.from({ length: 5000 }, () => generateQrToken()))
    expect(tokens.size).toBe(5000)
  })
})

describe('qrPathFor', () => {
  it('addresses the scan route', () => {
    expect(qrPathFor('AB12CD34')).toBe('/qr/AB12CD34')
  })

  it('encodes a token that is not URL-safe rather than emitting a broken path', () => {
    // Adopted tokens are rejected by tokenFromQrValue before they reach here, but
    // a caller passing one straight through must not be able to forge a path.
    expect(qrPathFor('a/b')).toBe('/qr/a%2Fb')
  })
})

describe('qrUrlFor', () => {
  it('joins an origin to the scan path', () => {
    expect(qrUrlFor('https://weehs.example.com', 'AB12CD34')).toBe(
      'https://weehs.example.com/qr/AB12CD34',
    )
  })

  it('does not double the slash when the origin already ends in one', () => {
    expect(qrUrlFor('https://weehs.example.com/', 'AB12CD34')).toBe(
      'https://weehs.example.com/qr/AB12CD34',
    )
  })

  it('round-trips through tokenFromQrValue', () => {
    // The property that makes an adopted label and a printed one interchangeable.
    const token = generateQrToken()
    expect(tokenFromQrValue(qrUrlFor('https://weehs.example.com', token))).toBe(token)
  })
})

describe('tokenFromQrValue', () => {
  it('accepts a bare token', () => {
    expect(tokenFromQrValue('AB12CD34')).toBe('AB12CD34')
  })

  it('trims surrounding whitespace from a pasted value', () => {
    expect(tokenFromQrValue('  AB12CD34\n')).toBe('AB12CD34')
  })

  it('takes the last path segment of a full URL', () => {
    expect(tokenFromQrValue('https://old-system.example.com/qr/AB12CD34')).toBe('AB12CD34')
  })

  it('ignores a trailing slash on the path', () => {
    expect(tokenFromQrValue('https://old-system.example.com/qr/AB12CD34/')).toBe('AB12CD34')
  })

  it('ignores a query string and a fragment', () => {
    expect(tokenFromQrValue('https://x.example.com/qr/AB12CD34?utm=poster#top')).toBe('AB12CD34')
    expect(tokenFromQrValue('AB12CD34?utm=poster')).toBe('AB12CD34')
    expect(tokenFromQrValue('/qr/AB12CD34?utm=poster')).toBe('AB12CD34')
  })

  it('accepts a relative path', () => {
    expect(tokenFromQrValue('/qr/AB12CD34')).toBe('AB12CD34')
  })

  it('refuses a bare domain rather than adopting the host as a token', () => {
    // THE case this function exists to get right. Splitting on "/" and taking the
    // last non-empty segment yields "example.com" here — a value that passes every
    // shape check and would be claimed as a tag, so a scan of any bare domain would
    // resolve to somebody's extinguisher.
    expect(tokenFromQrValue('https://example.com/')).toBe('')
    expect(tokenFromQrValue('https://example.com')).toBe('')
    expect(tokenFromQrValue('http://example.com/')).toBe('')
    expect(tokenFromQrValue('HTTPS://EXAMPLE.COM/')).toBe('')
    expect(tokenFromQrValue('https://example.com/?utm=poster')).toBe('')
  })

  it('refuses a URL it cannot parse', () => {
    expect(tokenFromQrValue('http://')).toBe('')
    expect(tokenFromQrValue('https://')).toBe('')
  })

  it('refuses a value that is not a string', () => {
    expect(tokenFromQrValue(null)).toBe('')
    expect(tokenFromQrValue(undefined)).toBe('')
    expect(tokenFromQrValue(12345678)).toBe('')
    expect(tokenFromQrValue({ token: 'AB12CD34' })).toBe('')
    expect(tokenFromQrValue('')).toBe('')
    expect(tokenFromQrValue('   ')).toBe('')
  })

  it('refuses a candidate that is too short or too long to be an identifier', () => {
    expect(tokenFromQrValue('AB')).toBe('')
    expect(tokenFromQrValue('ABC')).toBe('')
    expect(tokenFromQrValue('ABCD')).toBe('ABCD')
    expect(tokenFromQrValue('A'.repeat(128))).toBe('A'.repeat(128))
    expect(tokenFromQrValue('A'.repeat(129))).toBe('')
  })

  it('refuses characters that would not survive a URL round trip', () => {
    expect(tokenFromQrValue('hello world')).toBe('')
    expect(tokenFromQrValue('https://x.example.com/qr/hello%20world')).toBe('')
    expect(tokenFromQrValue('AB12+CD34')).toBe('')
    expect(tokenFromQrValue('AB12&CD34')).toBe('')
  })

  it('refuses a URL with no path segments at all', () => {
    expect(tokenFromQrValue('/')).toBe('')
    expect(tokenFromQrValue('///')).toBe('')
  })

  it('accepts the unreserved punctuation an existing label may already use', () => {
    // Not this system's format, but a real one printed by somebody else's.
    expect(tokenFromQrValue('FE-0042.A_x~1')).toBe('FE-0042.A_x~1')
  })
})

describe('isQrToken', () => {
  it('agrees with the pattern', () => {
    expect(isQrToken('AB12CD34')).toBe(true)
    expect(isQrToken('AB')).toBe(false)
    expect(isQrToken('a/b')).toBe(false)
    expect(isQrToken(null)).toBe(false)
    expect(isQrToken(42)).toBe(false)
    expect(QR_TOKEN_PATTERN.test('AB12CD34')).toBe(true)
  })
})

describe('qrTokenOf', () => {
  it('reads the token off a stored record', () => {
    expect(qrTokenOf({ serialNo: 'FE-0042', qrToken: 'AB12CD34' })).toBe('AB12CD34')
  })

  it('treats an absent, blank or non-string field as untagged', () => {
    // A blank token would render a label whose QR points at "/qr/", so "the field
    // exists but is empty" has to mean the same as "no tag yet".
    expect(qrTokenOf({ serialNo: 'FE-0042' })).toBeNull()
    expect(qrTokenOf({ qrToken: '' })).toBeNull()
    expect(qrTokenOf({ qrToken: '   ' })).toBeNull()
    expect(qrTokenOf({ qrToken: null })).toBeNull()
    expect(qrTokenOf({ qrToken: 42 })).toBeNull()
  })

  it('survives a value that is not a record at all', () => {
    expect(qrTokenOf(null)).toBeNull()
    expect(qrTokenOf(undefined)).toBeNull()
    expect(qrTokenOf('AB12CD34')).toBeNull()
  })
})
