// ─────────────────────────────────────────────────────────────────────────────
// QR asset tags for emergency equipment.
//
// ── What the code contains, and why it is a URL ──────────────────────────────
//
// The QR encodes a URL to `/qr/:token` — never the asset's data. A code that
// carries "FE-0042, Level 3 lift lobby, refill due 2026-03-01" is wrong the day
// the refill happens, and nobody reprints five hundred labels because a date
// moved. Pointing at a page means the label is printed once and the page renders
// whatever is true when someone scans it.
//
// ── Why the token is random rather than the serial number ────────────────────
//
// The serial IS the document id, so `/qr/FE-0042` would work with no index at
// all. It is also the one thing that must not be in the URL: serials on a real
// estate run FE-0001, FE-0002, FE-0003, and a public page keyed on them lets
// anyone who scans one label walk the whole estate from a browser. A token drawn
// from a CSPRNG cannot be walked, which is the entire reason it exists — see
// generateQrToken.
//
// This module is pure: no I/O, no clock, no store. Where a token gets minted and
// how it resolves to an asset is apps/web/src/server/equipment.ts.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate } from './base'
import type { DueState } from './equipment'

// ── Minting ──────────────────────────────────────────────────────────────────

/**
 * Crockford base32 — 32 symbols, no I, L, O or U.
 *
 * Those four are excluded because a QR label is also a human fallback: when the
 * code is scuffed, torn or in a plant room with no light, somebody types the
 * characters underneath it. `I`/`1`, `O`/`0` and `U`/`V` are the pairs people get
 * wrong, and a mistyped token resolves to nothing rather than to the wrong
 * extinguisher — but it still costs a walk back to the asset.
 */
const TOKEN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * Characters in a minted token.
 *
 * 20 symbols over a 32-symbol alphabet is 100 bits. The number that matters is
 * not "long enough to look random" but "how many guesses to hit ANY live tag in
 * the estate": an attacker enumerating against a ten-thousand-asset tenant still
 * faces ~2^86 attempts per hit. A 6-character token would be exhaustible from a
 * laptop in an afternoon.
 */
export const QR_TOKEN_LENGTH = 20

/**
 * A fresh, unguessable, URL-safe token.
 *
 * `crypto.getRandomValues` and never `Math.random`: Math.random is a fast PRNG
 * with a recoverable internal state, so observing a handful of tokens — which any
 * visitor to a site can do by photographing labels on a wall — is enough to
 * predict the rest. That turns "you cannot enumerate the estate" into "you can
 * derive it".
 *
 * Each byte is reduced with a 5-bit mask rather than `% 32`. With a 32-symbol
 * alphabet the two happen to agree, but writing it as a mask means changing the
 * alphabet length later cannot silently introduce modulo bias.
 *
 * `fill` is injectable for the same reason `newId` takes a `random` — a test needs
 * a known byte sequence — and defaults to the platform CSPRNG so no caller has to
 * opt in to being secure.
 */
export function generateQrToken(
  fill: (bytes: Uint8Array) => void = (bytes) => {
    globalThis.crypto.getRandomValues(bytes)
  },
): string {
  const bytes = new Uint8Array(QR_TOKEN_LENGTH)
  fill(bytes)

  let token = ''
  // charAt, not `alphabet[i]`: under noUncheckedIndexedAccess an index read is
  // `string | undefined`, and the obvious `?? ''` fallback would silently emit a
  // SHORT token rather than fail. charAt is typed `string` and the mask keeps the
  // index in range by construction.
  for (const byte of bytes) token += TOKEN_ALPHABET.charAt(byte & 0b11111)
  return token
}

// ── Shape ────────────────────────────────────────────────────────────────────

/**
 * What may be used as a token.
 *
 * The character set is RFC 3986 "unreserved", so a token survives a round trip
 * through a URL unchanged — no percent-encoding, no `+`-for-space ambiguity. The
 * lower bound rejects a stray path segment like `qr` or `v2`; the upper bound
 * stops a pasted essay becoming a document id.
 *
 * Deliberately wider than what `generateQrToken` produces, because an adopted
 * token comes off a label this system did not print and cannot dictate the format
 * of. See tokenFromQrValue.
 */
export const QR_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{4,128}$/

export const isQrToken = (value: unknown): value is string =>
  typeof value === 'string' && QR_TOKEN_PATTERN.test(value)

// ── Addressing ───────────────────────────────────────────────────────────────

/**
 * The scan page's path for a token.
 *
 * Returned as a template-literal type so a caller building a link gets it checked
 * against the route rather than passing an arbitrary string.
 */
export function qrPathFor(token: string): `/qr/${string}` {
  return `/qr/${encodeURIComponent(token)}`
}

/**
 * The absolute URL a QR code encodes.
 *
 * The origin is a parameter rather than read from `window.location`, which is what
 * the reference did. Labels are rendered by a SERVER component so there is no
 * window at all — and more importantly a printed label is permanent: it has to
 * carry the origin of the deployment it will be scanned against, which is a fact
 * about the request, not about the browser that happened to trigger the print.
 *
 * Trailing slashes on the origin are stripped so `https://weehs.example.com/` and
 * `https://weehs.example.com` produce the same URL. `//qr/…` would still resolve,
 * but two spellings of one label make the printed estate inconsistent for no
 * reason.
 */
export function qrUrlFor(origin: string, token: string): string {
  return `${origin.trim().replace(/\/+$/, '')}${qrPathFor(token)}`
}

/**
 * Adopt a QR code an organisation has ALREADY printed and stuck on the asset.
 *
 * Sites arrive with labels on every extinguisher, and "reprint eight hundred
 * labels before you can use this" is not a migration anyone accepts. So a bulk
 * import — or someone typing the code off the sticker — can hand over the existing
 * value and the asset takes that as its token, making the old label resolve here.
 *
 * Accepts a full URL (`https://old-system.example.com/qr/AB12CD`), a bare path
 * (`/qr/AB12CD`) or a bare token (`AB12CD`). Returns `''` when the value cannot
 * be used, which callers must treat as a refusal rather than as an empty token.
 *
 * ── Why the URL is parsed rather than split ──────────────────────────────────
 *
 * The obvious implementation takes the last `/`-separated segment. For
 * `https://example.com/` that yields `example.com`, which passes every shape check
 * here and would be adopted as a token — so a scan of any bare domain would claim
 * a tag, and two organisations whose old system lived at the same host would
 * collide on it. Parsing with `URL` and reading `pathname` gives `/` for that
 * input, which correctly yields no candidate at all.
 */
export function tokenFromQrValue(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return ''

  let candidate: string
  if (/^https?:\/\//i.test(raw)) {
    let pathname: string
    try {
      pathname = new URL(raw).pathname
    } catch {
      // "http://" on its own, or anything else URL refuses. Not a usable label.
      return ''
    }
    // filter(Boolean) drops the leading empty segment and any trailing slash, so
    // ".../qr/AB12CD" and ".../qr/AB12CD/" agree.
    const parts = pathname.split('/').filter(Boolean)
    candidate = parts[parts.length - 1] ?? ''
  } else if (raw.includes('/')) {
    // A relative path such as "/qr/AB12CD". `new URL` cannot parse it without a
    // base, and inventing one would let the base's host leak in as a segment.
    const path = raw.split(/[?#]/)[0] ?? ''
    const parts = path.split('/').filter(Boolean)
    candidate = parts[parts.length - 1] ?? ''
  } else {
    // A bare token, possibly with a query or fragment glued on by a scanner app.
    candidate = raw.split(/[?#]/)[0] ?? ''
  }

  return QR_TOKEN_PATTERN.test(candidate) ? candidate : ''
}

// ── The tag on the record ────────────────────────────────────────────────────

/**
 * The field an asset carries once it has been tagged.
 *
 * Declared here rather than on `EquipmentAsset` so the QR feature owns its own
 * field: an asset with no tag is a complete, valid asset, and the equipment domain
 * has no opinion about printing.
 */
export interface QrTagged {
  /** Null until a tag has been issued for this asset. */
  readonly qrToken: string | null
}

/**
 * The token on a stored record, or null.
 *
 * Takes `unknown` because the value arrives from a datastore document that the
 * type system has not actually checked. A blank string is treated as absent —
 * "the field exists but is empty" and "no tag yet" are the same situation, and
 * letting `''` through would produce a label whose QR points at `/qr/`.
 */
export function qrTokenOf(record: unknown): string | null {
  if (typeof record !== 'object' || record === null) return null
  const value = (record as { qrToken?: unknown }).qrToken
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

// ── The public projection ────────────────────────────────────────────────────

/**
 * Everything an ANONYMOUS scan is allowed to see. This type is the privacy
 * boundary, not a convenience.
 *
 * A QR code on a wall can be photographed by anyone who walks past — a delivery
 * driver, a customer, someone casing the building. So the unauthenticated answer
 * is deliberately a hand-written projection rather than the stored document:
 * what the object is, where it is, whether it works, and when it is next due.
 *
 * What is absent is the point. No org id, no site id, region or entity — those
 * are the estate's structure and the inputs to every authorization decision in
 * the platform. No defect log: "empty since March" on a public page is a map of
 * which extinguishers do not work. No audit fields, no custom schema fields, no
 * `createdBy` uid.
 *
 * Because the shape is a closed interface with no index signature, adding a field
 * to the stored record cannot widen what an anonymous scan returns. Someone has
 * to come here and type it.
 */
export interface PublicQrView {
  readonly token: string
  /** The number stamped on the asset — already visible to anyone standing there. */
  readonly serialNo: string
  readonly kind: string
  /** "Level 3 lift lobby". Where in the building, not which building. */
  readonly locationDetail: string
  readonly statusLabel: string
  /** Whether this asset is currently counted as working emergency cover. */
  readonly inService: boolean
  /** The service clocks and their due state, computed live. */
  readonly due: DueState
  /** The date the clocks were judged against, in the SITE's timezone. */
  readonly today: CalendarDate
}
