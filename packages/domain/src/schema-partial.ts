// ─────────────────────────────────────────────────────────────────────────────
// Validating a record the validator cannot fully read.
//
// ── The problem this solves ──────────────────────────────────────────────────
//
// Sensitive fields are sealed in the browser before they are sent, so by the time the
// server sees a record, `lostDays` is not a number and `personName` is not a name —
// both are opaque envelope strings. Running validateAgainstSchema over that rejects
// every sealed field as the wrong type, and the obvious fix — skipping validation on
// the server — is worse: it means the only check on a clinical record is one an
// attacker controls.
//
// So validation happens twice, over different halves:
//
//   In the browser, BEFORE sealing: the full schema, every field, every rule. This is
//   where a user gets a useful message next to the input they got wrong.
//
//   On the server, AFTER sealing: the plaintext fields in full, and for sealed fields
//   only what remains checkable — that a required one is present, and that a value
//   claiming to be sealed actually looks sealed.
//
// The server half is not security theatre: it is what stops a crafted request storing
// an unsealed clinical note, or omitting a required field the client chose not to send.
// It simply cannot be the whole check, and pretending otherwise would be the mistake.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldError } from './site'
import { isEncrypted, isVisible, orderedFields, validateAgainstSchema, type ModuleSchema } from './schema'

/** The envelope prefix, duplicated deliberately — see the note below. */
const SEALED_PREFIX = 'enc:v1:'

/**
 * Why the prefix is repeated here rather than imported from @weehs/crypto:
 *
 * packages/domain must not depend on packages/crypto. Domain is the vocabulary every
 * layer shares, including ones that never encrypt anything; making it pull in WebCrypto
 * would put a browser API in the dependency graph of the Firestore rules tests and the
 * Cloud Functions. The cost is one shared constant, guarded by a test asserting the two
 * agree.
 */
export const looksSealed = (value: unknown): boolean =>
  typeof value === 'string' && value.startsWith(SEALED_PREFIX)

export const SEALED_VALUE_PREFIX = SEALED_PREFIX

/**
 * Validate a record whose sensitive fields are already sealed.
 *
 * Plaintext fields get the full treatment. Sealed fields get presence and shape only,
 * because their contents are unreadable here by design.
 */
export function validateSealedRecord(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldError[] {
  const errors: FieldError[] = []

  // Strip the sealed fields out and validate what remains in full. Visibility is
  // evaluated against the whole record, because a controlling field may itself be
  // plaintext while the field it reveals is sealed.
  const plaintextOnly: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    const field = schema.fields.find((f) => f.key === key)
    if (!field || !isEncrypted(field.sensitivity)) plaintextOnly[key] = value
  }
  errors.push(...validateAgainstSchema({ ...schema, fields: schema.fields.filter((f) => !isEncrypted(f.sensitivity)) }, plaintextOnly))

  for (const field of orderedFields(schema)) {
    if (!isEncrypted(field.sensitivity)) continue
    if (!isVisible(field, values, schema)) continue

    const value = values[field.key]
    const absent = value === undefined || value === null || value === ''

    if (field.required && absent) {
      errors.push({ field: field.key, message: `${field.label} is required` })
      continue
    }
    if (absent) continue

    // A sensitive field arriving unsealed is the case that matters. It means either a
    // client bug or a crafted request, and storing it would put clinical data in the
    // clear in a system that reports itself as encrypted — the failure nobody notices.
    if (!looksSealed(value)) {
      errors.push({
        field: field.key,
        message:
          `${field.label} must be encrypted before it is sent. It arrived unsealed, so it was ` +
          `not stored. If you are seeing this, your keys may not be unlocked.`,
      })
    }
  }

  return errors
}

/**
 * Which fields must the browser seal before sending?
 *
 * Returned so a client can be sure it sealed everything, rather than relying on having
 * walked the schema the same way the server will.
 */
export function fieldsRequiringSeal(schema: ModuleSchema): string[] {
  return schema.fields.filter((f) => isEncrypted(f.sensitivity)).map((f) => f.key)
}
