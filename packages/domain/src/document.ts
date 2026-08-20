// ─────────────────────────────────────────────────────────────────────────────
// Controlled documents — policies, procedures, safety data sheets, permits and
// certificates.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The capture form is not here. Every field, its type, its options and its
// conditional visibility live in DOCUMENT_SCHEMA (schemas/document.ts) and are
// rendered by SchemaForm and validated by validateAgainstSchema. A second
// per-field validator here would give the platform two things that can disagree
// about what a valid document is — the duplication the schema engine exists to
// prevent.
//
// The approval lifecycle is not here either, beyond naming its stages. Stage
// legality is workflow.ts's job: forward one stage at a time, backward any
// distance with a reason. This module declares the stages, binds them to the
// schema's `granularity.workflow`, and adds the two preconditions a generic stage
// machine cannot know about.
//
// What IS here is everything neither of those can express:
//
//   1. REVIEW-DUE DETECTION. A procedure past its review date is a compliance
//      finding. Computed from stored dates against the SITE's today, never
//      stored — a `reviewOverdue` flag needs a nightly job to stay true, and the
//      morning that job fails to run the whole register reports as compliant.
//      That failure is silent and it points the wrong way.
//
//   2. VERSIONING AND SUPERSESSION. Each version is its own record. A revision
//      starts as a draft beside the version still in force, and the predecessor
//      is retired at the moment the successor is published — not before, or the
//      register would have no current copy of a live procedure in the meantime.
//
//   3. ACKNOWLEDGEMENT COMPLETENESS, per version. Who was required to read it,
//      who has, and — the part that matters — the refusal to let a successor
//      inherit its predecessor's acknowledgements.
//
//   4. AUTHORITY — thin wrappers over can(), so a caller asks "may this
//      principal do this here", never "what role is this".
//
// ── Approval is a stage transition, not a pair of fields ─────────────────────
//
// There is deliberately no `approvedBy` / `approvedOn` on the record. The
// transition into `approved` is already an attributable, append-only event with
// an actor and a timestamp (StageTransition), so storing the same fact twice
// would create two things that can disagree — and the copy that drifts is always
// the denormalised one. `currentApproval` reads it back out of the history, which
// also means rework automatically voids the approval: send a document back to
// draft and the approval is no longer current, with no reset logic to forget.
// Same reasoning as workflow.ts's header on why `status` is not a schema field.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate, Instant } from './base'
import { dayNumber, daysUntil, isCalendarDate, newId } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import type { ModuleSchema, NumberingConfig } from './schema'
import type { FieldError } from './site'
import { stageIndex, type StageTransition } from './workflow'
import {
  DOCUMENT_STATUSES,
  EXPIRING_DOCUMENT_TYPES,
  IN_FORCE_STATUS,
  SDS_DOCUMENT_TYPE,
  isDocumentStatus,
  isDocumentType,
  type DocumentStatus,
  type DocumentType,
} from './schemas/document'

// ── The vocabulary, re-exported ──────────────────────────────────────────────
//
// The type and status enums, and the schema built from them, are defined in
// schemas/document.ts — see that file's header for why they live there and not
// here. The import can only run one way or dependency-cruiser's `no-circular`
// rule fails the build, so this file takes the vocabulary and re-publishes it.
//
// The re-export is not cosmetic: `@weehs/domain` resolves only to index.ts, so a
// caller in apps/web cannot reach `./schemas/document` directly. Without these
// lines the schema and its option lists would be unreachable from the app that
// renders them.
export {
  DOCUMENT_COLLECTION,
  DOCUMENT_FIELDS,
  DOCUMENT_GRANULARITY,
  DOCUMENT_MODULE_ID,
  DOCUMENT_SCHEMA,
  DOCUMENT_STATUSES,
  DOCUMENT_STATUS_LABELS,
  DOCUMENT_TYPES,
  EXPIRING_DOCUMENT_TYPES,
  IN_FORCE_STATUS,
  SDS_DOCUMENT_TYPE,
  isDocumentStatus,
  isDocumentType,
} from './schemas/document'
export type { DocumentStatus, DocumentType } from './schemas/document'

// ── Acknowledgement ──────────────────────────────────────────────────────────

/**
 * One person's confirmation that they have read one VERSION.
 *
 * `versionNo` is stored on the acknowledgement even though acknowledgements live
 * on the version record, which makes it redundant in the happy path. It is the
 * guard against the one failure this module must not have: a bulk revision that
 * copies the predecessor's array onto the successor. With the version stamped,
 * such an entry reads as stale and counts for nothing, so the successor reports
 * nobody has read it — which is true — instead of silently inheriting a hundred
 * signatures for a document whose contents have changed.
 */
export interface DocumentAcknowledgement {
  readonly userId: string
  readonly acknowledgedAt: Instant
  readonly versionNo: number
}

// ── The stored record ────────────────────────────────────────────────────────

/**
 * One version of one controlled document.
 *
 * ── Every document is placed at a site, and that is a decision ───────────────
 *
 * BaseDocument allows `siteId: null` for org-level records, and an estate-wide
 * policy looks like exactly that. It is not usable here. `assignmentCovers`
 * returns false for an ORG_WIDE target held by any site-scoped grant, so an
 * org-level policy would be invisible to every Employee and every Site Admin —
 * precisely the people who have to read it and acknowledge it. A register whose
 * policies cannot be seen by the workforce is worse than a register that repeats
 * a policy per site.
 *
 * This is a genuine divergence from the reference, which DID support org-wide and
 * region-wide documents — with a `level` field, a separate denormalised
 * `visibility` field written on every save so the query could filter on exactly
 * what the rule checked, and a bespoke `canReadDocument` predicate that bypassed
 * the generic read rule. That is a fair amount of dedicated authorization
 * machinery, and it needed a backfill script as a deploy prerequisite because a
 * document missing `visibility` made the rule error and deny.
 *
 * Doing it properly here means an `appliesToAllSites` flag honoured by
 * `assignmentCovers` and by the shared rules helpers — a change to shared
 * authorization, not to this module, and therefore not something to half-build
 * inside it. Until then: placed at a site, and an estate-wide policy is issued
 * per site.
 *
 * `siteId`, `region` and `entity` are all carried on the record. The
 * denormalisation is what lets `can()` and the Firestore rules decide authority
 * from the document alone, with no lookup of the site register per row.
 */
export interface ControlledDocument extends BaseDocument {
  /** Narrowed from BaseDocument. See the note above. */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** System reference, and the document id. See `documentRef`. */
  readonly ref: string

  /**
   * The identity of the document ACROSS versions.
   *
   * Every version is a separate record, so something has to say that they are
   * the same procedure. This is that something, and it is assigned once at the
   * first version and copied forward unchanged. Using `documentNumber` for the
   * job would have been tempting and wrong: it is org-editable text, and a
   * typo in it would silently split a version chain in two.
   */
  readonly lineageId: string

  readonly title: string
  /**
   * A value from the schema's `documentType` options.
   *
   * Typed `string`, not `DocumentType`. The option list is org-configurable
   * through the schema editor, so a narrow type here would be a claim the store
   * cannot honour — the same trap equipment's `UnrecognisedKinds` panel exists
   * to surface. Callers narrow with `isDocumentType` and handle the miss.
   */
  readonly documentType: string
  /** The organisation's own controlled-document number, e.g. `HSE-POL-004`. */
  readonly documentNumber: string
  /** Who is accountable for keeping it current. */
  readonly ownerUserId: string

  /** As printed on the document itself: `3`, `2.1`, `Rev C`. */
  readonly versionLabel: string
  /**
   * Position in the version chain, from 1. Server-assigned, monotonic.
   *
   * Separate from `versionLabel` because the two answer different questions.
   * The label is what a reader compares against the paper copy in their hand;
   * this is what orders the chain and binds an acknowledgement to a version.
   * An org that numbers its revisions `Rev A`, `Rev B` gives no orderable value
   * at all, and one that restarts at `1.0` after a rewrite gives a misleading
   * one.
   */
  readonly versionNo: number
  /** The version this one revises. Null on the first version. */
  readonly supersedesDocumentId: string | null
  /** The version that replaced this one. Null until it is retired. */
  readonly supersededByDocumentId: string | null

  /** When it takes effect. Null on a draft that has no planned date yet. */
  readonly effectiveDate: CalendarDate | null
  /** When it must be looked at again. The clock this module exists to watch. */
  readonly reviewDueDate: CalendarDate | null
  /** Permits and certificates: the date it stops being valid at all. */
  readonly expiryDate: CalendarDate | null

  // ── Safety data sheet specifics ────────────────────────────────────────────
  // Null on every other type. Kept on the same record rather than in a side
  // table because an SDS IS a controlled document — it is issued, versioned,
  // reviewed and acknowledged exactly like a procedure, and splitting it out
  // would mean two review-due implementations.
  readonly sdsProductName: string | null
  readonly sdsSupplier: string | null
  readonly sdsCasNumber: string | null
  readonly sdsSignalWord: string | null
  readonly sdsHazardClasses: readonly string[]
  /** The revision date printed on the sheet by the supplier. */
  readonly sdsRevisionDate: CalendarDate | null

  /**
   * Where the controlled copy is held.
   *
   * A URL, not a file. This module moves no file bytes — see the header of
   * apps/web/src/server/documents.ts for what that means and what it does not
   * claim. Nothing here is encrypted, and this field is ordinary plaintext
   * metadata.
   *
   * The reference offered a choice of `upload` or `link` per document and stored
   * the upload result as an unauthenticated permanent bearer URL that any member
   * of the tenant could fetch if they knew the path, regardless of the
   * document's own site visibility rule. This is the `link` half only, and
   * deliberately so until the encrypted upload path exists.
   */
  readonly sourceUrl: string

  /** Free-text note about what the document covers. Plain: it is not sensitive. */
  readonly summary: string

  /**
   * Who must read this version.
   *
   * Not a schema field: the schema's `user` type is a single choice, and a
   * required-reader list is a set. It is managed through its own operation for
   * the same reason a defect log is — see equipment.ts.
   */
  readonly requiredAcknowledgerIds: readonly string[]
  /** Append-only. Nothing in this module rewrites or removes an acknowledgement. */
  readonly acknowledgements: readonly DocumentAcknowledgement[]

  readonly status: DocumentStatus
  readonly stageEnteredAt: Instant
  readonly stageHistory: readonly StageTransition[]
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type DocumentInput = Omit<
  ControlledDocument,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A document's scope target, in the one shape every authority check takes. */
export const documentTarget = (
  doc: Pick<ControlledDocument, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({ siteId: doc.siteId, region: doc.region, entity: doc.entity })

export const isSafetyDataSheet = (doc: Pick<ControlledDocument, 'documentType'>): boolean =>
  doc.documentType === SDS_DOCUMENT_TYPE

// ── References and ids ───────────────────────────────────────────────────────

/**
 * A system reference, used as the document id.
 *
 * Same shape and same reasoning as `riskRef`: a natural key means a duplicate
 * create FAILS rather than quietly producing a second record claiming the same
 * reference, and a time-prefixed random suffix needs no counter document — so no
 * write hotspot, no coordination, and no chance of re-issuing a reference after a
 * restore from backup.
 *
 * The suffix comes from `newId` rather than being generated here, because base.ts
 * owns id generation for the same reason it owns calendar arithmetic: three
 * modules writing their own produced three that disagreed. That this function and
 * `riskRef` are near-identical is real duplication; the honest fix is one
 * `moduleRef` in base.ts, which is outside this module's files.
 */
export function documentRef(
  numbering: NumberingConfig,
  siteId: string,
  today: CalendarDate,
  now: number,
  random: () => number = Math.random,
): string {
  const parts = [numbering.prefix]
  if (numbering.scope === 'site') parts.push(siteId)
  // The year comes from the SITE's local date, not the server's: a document
  // created at 23:30 in Asia/Kolkata on 31 December belongs to the year the site
  // is in.
  if (numbering.reset === 'yearly') parts.push(today.slice(0, 4))

  const suffix = newId('d', now, random).slice('d_'.length)
  parts.push(suffix)
  return parts.join('-').toUpperCase()
}

/** A new version chain's identity. Copied unchanged onto every later version. */
export const newLineageId = (now: number, random: () => number = Math.random): string =>
  newId('lin', now, random)

// ── Review-due detection ─────────────────────────────────────────────────────

/**
 * The warning window, in days.
 *
 * 30 days is enough notice to get a procedure re-read, re-approved and
 * re-issued, which is what the window is for. Named separately from
 * `REVIEW_DUE_SOON_DAYS` in risk.ts rather than shared: the two are the same
 * number today and are answerable to different people, and a shared constant
 * would mean tuning one silently retunes the other.
 */
export const DOCUMENT_REVIEW_DUE_SOON_DAYS = 30

/**
 * Where a document's review clock stands.
 *
 * Ordered worst-first. `not_scheduled` sits between `due_soon` and `current`
 * deliberately, matching DUE_LEVELS in equipment.ts: an in-force procedure with
 * no review date is NOT compliant — nobody will ever be told to look at it — so
 * it must not rank below a document with a date in the future. It ranks below
 * `overdue` and `due_soon` because those are known failures against a known
 * date, and a known failure outranks a gap in the record.
 *
 * `not_yet_effective` and `not_in_force` rank last because they are not failures
 * at all. They are distinct from each other because the remedies differ: one
 * needs waiting, the other needs approving.
 */
export const DOCUMENT_REVIEW_STATES = [
  'overdue',
  'due_soon',
  'not_scheduled',
  'current',
  'not_yet_effective',
  'not_in_force',
] as const
export type DocumentReviewState = (typeof DOCUMENT_REVIEW_STATES)[number]

export const DOCUMENT_REVIEW_RANK: Readonly<Record<DocumentReviewState, number>> = {
  overdue: 0,
  due_soon: 1,
  not_scheduled: 2,
  current: 3,
  not_yet_effective: 4,
  not_in_force: 5,
}

/**
 * The word shown beside the badge.
 *
 * Every state has one, because colour must never be the only carrier of meaning:
 * red and amber are indistinguishable to a red-green colourblind reader, and this
 * is the list that says whether a site is working to current instructions.
 */
export const DOCUMENT_REVIEW_LABELS: Readonly<Record<DocumentReviewState, string>> = {
  overdue: 'Review overdue',
  due_soon: 'Review due soon',
  not_scheduled: 'No review date',
  current: 'In date',
  not_yet_effective: 'Not yet in force',
  not_in_force: 'Not in force',
}

/** Which date the review state was computed from. */
export type ReviewBasis = 'review' | 'expiry' | 'none'

export interface DocumentReviewStatus {
  readonly state: DocumentReviewState
  /** The operative date — the earlier of review-due and expiry. */
  readonly date: CalendarDate | null
  readonly basis: ReviewBasis
  /** Days from today until `date`. Negative when past, null when there is none. */
  readonly daysUntil: number | null
  /**
   * Is this document a compliance finding TODAY?
   *
   * The single thing this module exists to answer, so it is computed once here
   * rather than left to each caller to reconstruct from the state — which is how
   * a register and an export end up disagreeing about how many findings there
   * are.
   */
  readonly isFinding: boolean
}

/** The subset of a document the review calculation actually reads. */
export type ReviewableDocument = Pick<
  ControlledDocument,
  'status' | 'effectiveDate' | 'reviewDueDate' | 'expiryDate'
>

const NOT_APPLICABLE = (state: DocumentReviewState): DocumentReviewStatus => ({
  state,
  date: null,
  basis: 'none',
  daysUntil: null,
  isFinding: false,
})

/**
 * The earlier of two candidate dates, ignoring any that is not a real date.
 *
 * ── Why the two clocks collapse into one ─────────────────────────────────────
 *
 * A permit has both a review date and an expiry date, and the expiry is the one
 * that stops work. Running two independent state machines would mean two badges
 * per row and a caller deciding which of them is "the" state — so whichever
 * comes first is the operative clock, because whichever comes first is what needs
 * doing next. `basis` says which it was, so the row can be labelled honestly.
 */
function operativeDate(
  reviewDueDate: unknown,
  expiryDate: unknown,
): { readonly date: CalendarDate; readonly basis: 'review' | 'expiry' } | null {
  const review = dayNumber(reviewDueDate)
  const expiry = dayNumber(expiryDate)

  if (review !== null && (expiry === null || review <= expiry)) {
    return { date: reviewDueDate as CalendarDate, basis: 'review' }
  }
  if (expiry !== null) return { date: expiryDate as CalendarDate, basis: 'expiry' }
  return null
}

/**
 * Where a document stands against its review clock.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   status is not `published`            → 'not_in_force'      (never a finding)
 *   effective date is in the future      → 'not_yet_effective' (never a finding)
 *   no readable review or expiry date    → 'not_scheduled'     (IS a finding)
 *   operative date <  today              → 'overdue'            (IS a finding)
 *   operative date == today              → 'due_soon'
 *   0 < daysUntil <= DUE_SOON window     → 'due_soon'
 *   daysUntil > window                   → 'current'
 *
 * Due TODAY is `due_soon`, not `overdue`: the day something is due there is still
 * a working day in which to do it. The day AFTER is overdue, with no gap — every
 * date falls in exactly one bucket. Exactly `DOCUMENT_REVIEW_DUE_SOON_DAYS` away
 * is inside the window; the exclusive bound is the dangerous off-by-one, because
 * a procedure due in exactly a month would read as in date and a monthly review
 * meeting would never see it until it was late.
 *
 * ── Where this fails toward, deliberately ────────────────────────────────────
 *
 * An UNREADABLE effective date is treated as "in force", not as "not yet
 * effective". A record whose effective date is rubbish is a record whose
 * compliance cannot be established, and the honest response to that is scrutiny,
 * not a clean bill of health. Every ambiguity in this function resolves toward
 * being a finding.
 *
 * PURE: dates in, a category out. `today` is supplied by the caller because
 * "today" depends on the SITE's timezone — a UTC server disagrees with an
 * Asia/Kolkata site about the date for five and a half hours a day, which is
 * enough to make a review overdue a day early.
 */
export function documentReviewStatus(
  doc: ReviewableDocument,
  today: CalendarDate,
): DocumentReviewStatus {
  // A malformed `today` is a programming error, and the wrong response to it is
  // a reassuring answer. Reporting the whole register as in date because a clock
  // handed us rubbish is the failure this module exists to prevent.
  if (!isCalendarDate(today)) {
    throw new TypeError(`documentReviewStatus needs today as YYYY-MM-DD, got "${String(today)}"`)
  }

  if (doc.status !== IN_FORCE_STATUS) return NOT_APPLICABLE('not_in_force')

  // Null when the effective date is unreadable, which falls through to "in
  // force" rather than to "not yet effective". See the note above.
  const untilEffective = daysUntil(doc.effectiveDate, today)
  if (untilEffective !== null && untilEffective > 0) return NOT_APPLICABLE('not_yet_effective')

  const operative = operativeDate(doc.reviewDueDate, doc.expiryDate)
  if (!operative) {
    return {
      state: 'not_scheduled',
      date: null,
      basis: 'none',
      daysUntil: null,
      isFinding: true,
    }
  }

  const days = daysUntil(operative.date, today)
  // Cannot happen — operativeDate only returns dates dayNumber accepted — but
  // claiming compliance on the strength of that assumption is the one direction
  // this must not fail in.
  if (days === null) {
    return { state: 'not_scheduled', date: null, basis: 'none', daysUntil: null, isFinding: true }
  }

  const state: DocumentReviewState =
    days < 0 ? 'overdue' : days <= DOCUMENT_REVIEW_DUE_SOON_DAYS ? 'due_soon' : 'current'

  return {
    state,
    date: operative.date,
    basis: operative.basis,
    daysUntil: days,
    isFinding: state === 'overdue',
  }
}

/** Is this document in force today, and therefore imposing an obligation? */
export function isDocumentInForce(doc: ReviewableDocument, today: CalendarDate): boolean {
  const state = documentReviewStatus(doc, today).state
  return state !== 'not_in_force' && state !== 'not_yet_effective'
}

/** Convenience over documentReviewStatus, for callers that only need the flag. */
export const isReviewFinding = (doc: ReviewableDocument, today: CalendarDate): boolean =>
  documentReviewStatus(doc, today).isFinding

/** The worst of a set of states, or 'not_in_force' when there are none. */
export function worstReviewState(
  states: readonly DocumentReviewState[],
): DocumentReviewState {
  if (states.length === 0) return 'not_in_force'
  return states.reduce((worst, state) =>
    DOCUMENT_REVIEW_RANK[state] < DOCUMENT_REVIEW_RANK[worst] ? state : worst,
  )
}

// ── Approval, read back out of the stage history ──────────────────────────────

export interface DocumentApproval {
  readonly by: string
  readonly at: Instant
}

/**
 * The approval currently in force, or null if there is none.
 *
 * Derived from `stageHistory` rather than stored — see the file header for why.
 * The rule is exact: a document is approved if it has reached `approved` or
 * beyond, and the approval is the most recent transition INTO `approved`. A
 * document sent back to draft and re-approved therefore reports the second
 * approval, and one sent back and not yet re-approved reports none, with no
 * reset step for anyone to forget.
 *
 * The stage ORDER comes from the schema, not from DOCUMENT_STATUSES, so an org
 * that reorders its workflow gets an answer consistent with its own sequence.
 */
export function currentApproval(
  schema: ModuleSchema,
  doc: Pick<ControlledDocument, 'status' | 'stageHistory'>,
): DocumentApproval | null {
  const approvedIndex = stageIndex(schema, 'approved')
  if (approvedIndex < 0) return null

  const here = stageIndex(schema, doc.status)
  // A record whose stage the schema no longer contains: reported as unapproved
  // rather than guessed at. An approval nobody can place in the sequence is not
  // an approval anybody should rely on.
  if (here < approvedIndex) return null

  for (let i = doc.stageHistory.length - 1; i >= 0; i -= 1) {
    const entry = doc.stageHistory[i]
    if (entry && entry.to === 'approved') return { by: entry.by, at: entry.at }
  }
  return null
}

/**
 * Was this version approved by the person who authored it?
 *
 * Reported, not refused. Separation of duties in document control is a real
 * expectation, and a hard block would make the module unusable for a small
 * organisation where one safety officer writes and signs everything — which
 * teaches people to create a second account rather than to get a second reader.
 * So the system records the fact plainly and the auditor judges it. There is
 * also no `approve:` action in PERMISSION_ACTIONS to hang a separate authority
 * on; the honest place for a second-pair-of-eyes rule is the role model.
 */
export const isSelfApproved = (
  schema: ModuleSchema,
  doc: Pick<ControlledDocument, 'status' | 'stageHistory' | 'createdBy'>,
): boolean => currentApproval(schema, doc)?.by === doc.createdBy

// ── Acknowledgement ──────────────────────────────────────────────────────────

export interface AcknowledgementState {
  /** Who was asked to read this version. */
  readonly required: readonly string[]
  /** Of those, who has — for THIS version. */
  readonly acknowledged: readonly string[]
  readonly outstanding: readonly string[]
  /**
   * People who acknowledged without being on the required list.
   *
   * Kept and reported rather than discarded. Somebody reading a procedure they
   * were not formally assigned is a good thing, and dropping the record of it
   * would make the count on screen disagree with the stored array.
   */
  readonly volunteered: readonly string[]
  /**
   * Entries stamped with a different version.
   *
   * Should always be empty. A non-empty list means acknowledgements were carried
   * across a revision, which is the one corruption this module refuses to let
   * pass silently — so it is surfaced rather than filtered away.
   */
  readonly stale: readonly DocumentAcknowledgement[]
  /** Whether anybody has been asked to read it at all. */
  readonly hasAudience: boolean
  readonly complete: boolean
  /**
   * Proportion of the required audience that has read it, 0–1.
   *
   * Null — not 1 — when nobody is required. "100% acknowledged" for a document
   * nobody was asked to read is a claim about compliance drawn from an empty
   * set, and a dashboard that shows it green is lying by arithmetic. Same
   * decision as equipment's `unknown` due level being distinct from `ok`.
   */
  readonly coverage: number | null
}

/**
 * Who has read this version, and who has not.
 *
 * The version binding is the point. `acknowledgements` is filtered to entries
 * whose `versionNo` matches the record's own, so an entry inherited from a
 * predecessor counts for nothing — it lands in `stale` where somebody can see
 * it. The alternative, trusting that acknowledgements live on the right record,
 * is exactly the assumption a bulk revision script breaks.
 */
export function acknowledgementState(
  doc: Pick<
    ControlledDocument,
    'versionNo' | 'requiredAcknowledgerIds' | 'acknowledgements'
  >,
): AcknowledgementState {
  const forThisVersion = doc.acknowledgements.filter((a) => a.versionNo === doc.versionNo)
  const stale = doc.acknowledgements.filter((a) => a.versionNo !== doc.versionNo)

  const acknowledgedIds = new Set(forThisVersion.map((a) => a.userId))
  const required = [...new Set(doc.requiredAcknowledgerIds)]

  const acknowledged = required.filter((uid) => acknowledgedIds.has(uid))
  const outstanding = required.filter((uid) => !acknowledgedIds.has(uid))
  const requiredSet = new Set(required)
  const volunteered = [...acknowledgedIds].filter((uid) => !requiredSet.has(uid))

  return {
    required,
    acknowledged,
    outstanding,
    volunteered,
    stale,
    hasAudience: required.length > 0,
    complete: outstanding.length === 0,
    coverage: required.length === 0 ? null : acknowledged.length / required.length,
  }
}

export type AcknowledgementRefusal =
  | 'not_in_force'
  | 'already_acknowledged'
  | 'no_user'

export const ACKNOWLEDGEMENT_REFUSAL_MESSAGES: Readonly<
  Record<AcknowledgementRefusal, string>
> = {
  not_in_force:
    'This version is not in force, so there is nothing to acknowledge yet. Acknowledging a draft ' +
    'would record that somebody read instructions that may still change.',
  already_acknowledged: 'You have already acknowledged this version.',
  no_user: 'An acknowledgement has to be attributable to a person.',
}

/**
 * Why this acknowledgement is refused, or null if it may be recorded.
 *
 * A reason rather than a boolean, for the same reason as refuseTransition: "this
 * is still a draft" and "you have already signed this" need different responses
 * from the person who hit them.
 */
export function refuseAcknowledgement(
  doc: ReviewableDocument &
    Pick<ControlledDocument, 'versionNo' | 'acknowledgements'>,
  userId: string,
  today: CalendarDate,
): AcknowledgementRefusal | null {
  if (userId.trim() === '') return 'no_user'
  if (!isDocumentInForce(doc, today)) return 'not_in_force'
  const already = doc.acknowledgements.some(
    (a) => a.userId === userId && a.versionNo === doc.versionNo,
  )
  return already ? 'already_acknowledged' : null
}

/**
 * The acknowledgement array after one person confirms they have read it.
 *
 * Append-only: the existing entries are returned untouched. A register whose
 * signatures can be edited is not evidence of anything, and the commonest way
 * that happens is a well-meaning "clean up duplicates" pass.
 *
 * Throws on a refused acknowledgement rather than defaulting, because reaching
 * here with one is a programming error — `refuseAcknowledgement` is the check.
 */
export function recordAcknowledgement(
  doc: ReviewableDocument &
    Pick<ControlledDocument, 'versionNo' | 'acknowledgements'>,
  userId: string,
  now: Instant,
  today: CalendarDate,
): readonly DocumentAcknowledgement[] {
  const refusal = refuseAcknowledgement(doc, userId, today)
  if (refusal) {
    throw new Error(`Cannot acknowledge: ${refusal} — ${ACKNOWLEDGEMENT_REFUSAL_MESSAGES[refusal]}`)
  }

  return [
    ...doc.acknowledgements,
    { userId, acknowledgedAt: now, versionNo: doc.versionNo },
  ]
}

// ── Versioning and supersession ──────────────────────────────────────────────

export type RevisionRefusal =
  | 'not_published'
  | 'already_superseded'
  | 'revision_in_progress'

export const REVISION_REFUSAL_MESSAGES: Readonly<Record<RevisionRefusal, string>> = {
  not_published:
    'Only a document that is in force can be revised. This one has not been published yet, so ' +
    'change it in place — creating a second version of something nobody is working to would ' +
    'leave two drafts and no current copy.',
  already_superseded:
    'This version has already been replaced. Revise the version that is currently in force.',
  revision_in_progress:
    'A revision of this document is already open. Finish or withdraw that draft rather than ' +
    'starting a second one — two competing successors is how a register ends up publishing the ' +
    'wrong text.',
}

/**
 * Why a revision cannot be started, or null if it can.
 *
 * ── Why only a PUBLISHED version may be revised ──────────────────────────────
 *
 * An approved-but-not-yet-effective document that turns out to be wrong should go
 * BACK to draft, not be superseded: nobody is working to it, so there is nothing
 * to preserve and no continuity to maintain. Sending it back also keeps the
 * one-forward-at-a-time rule intact, which `approved → superseded` would violate
 * anyway (it skips `published`).
 *
 * `openRevisions` is the successors already created from this version, so the
 * caller supplies what it found rather than this function needing a query.
 */
export function refuseRevision(
  doc: Pick<ControlledDocument, 'status' | 'supersededByDocumentId'>,
  openRevisions: readonly Pick<ControlledDocument, 'status' | 'deletedAt'>[] = [],
): RevisionRefusal | null {
  if (doc.supersededByDocumentId !== null) return 'already_superseded'
  if (doc.status === 'superseded') return 'already_superseded'
  if (doc.status !== IN_FORCE_STATUS) return 'not_published'

  const live = openRevisions.filter(
    (r) => r.deletedAt === null && r.status !== 'superseded',
  )
  return live.length > 0 ? 'revision_in_progress' : null
}

/**
 * What a person changes when they raise a new version.
 *
 * Deliberately narrow. A revision restates the document's content and its dates;
 * it does not move it to another site, renumber it, or reassign its lineage.
 * Anything absent here is carried forward from the predecessor, which is what
 * makes a revision an amendment rather than a re-registration.
 */
export interface RevisionInput {
  readonly versionLabel: string
  readonly title?: string | undefined
  readonly effectiveDate?: CalendarDate | null | undefined
  readonly reviewDueDate?: CalendarDate | null | undefined
  readonly expiryDate?: CalendarDate | null | undefined
  readonly sourceUrl?: string | undefined
  readonly summary?: string | undefined
}

/**
 * The successor record for a new version of `doc`.
 *
 * ── The three things that must NOT carry forward ─────────────────────────────
 *
 * 1. ACKNOWLEDGEMENTS. Empty, always. The whole point of versioning a controlled
 *    document is that the text changed, so a signature against the old text says
 *    nothing about the new one. Carrying them forward would report a procedure as
 *    fully read by a workforce that has never seen it — the single most damaging
 *    thing this module could get wrong, and the reason `versionNo` is stamped on
 *    every acknowledgement as a second line of defence.
 *
 * 2. APPROVAL. There is nothing to reset, because approval is read out of
 *    `stageHistory` and the successor starts with an empty history. A new version
 *    is unapproved by construction rather than by remembering to blank a field.
 *
 * 3. STATUS. The successor is a `draft`. A revision has to go back through
 *    review and approval; inheriting `published` would put unreviewed text into
 *    force the moment it was typed.
 *
 * The audience (`requiredAcknowledgerIds`) DOES carry forward, and that is not
 * an inconsistency: the people who had to read version 2 are the people who have
 * to read version 3. What carries is the obligation, not its discharge.
 *
 * `schemaVersion` is taken from the schema in force NOW, not from the
 * predecessor. The predecessor keeps its own pinned version and goes on
 * rendering as captured; the successor is a new statement made under today's
 * rules.
 */
export function successorVersion(
  doc: ControlledDocument,
  changes: RevisionInput,
  schemaVersion: number,
  ref: string,
  now: Instant,
): DocumentInput {
  return {
    siteId: doc.siteId,
    region: doc.region,
    entity: doc.entity,

    ref,
    lineageId: doc.lineageId,

    title: changes.title ?? doc.title,
    documentType: doc.documentType,
    documentNumber: doc.documentNumber,
    ownerUserId: doc.ownerUserId,

    versionLabel: changes.versionLabel,
    versionNo: doc.versionNo + 1,
    supersedesDocumentId: doc.id,
    supersededByDocumentId: null,

    effectiveDate: changes.effectiveDate ?? null,
    reviewDueDate: changes.reviewDueDate ?? null,
    expiryDate: changes.expiryDate ?? null,

    sdsProductName: doc.sdsProductName,
    sdsSupplier: doc.sdsSupplier,
    sdsCasNumber: doc.sdsCasNumber,
    sdsSignalWord: doc.sdsSignalWord,
    sdsHazardClasses: doc.sdsHazardClasses,
    sdsRevisionDate: doc.sdsRevisionDate,

    sourceUrl: changes.sourceUrl ?? doc.sourceUrl,
    summary: changes.summary ?? doc.summary,

    requiredAcknowledgerIds: doc.requiredAcknowledgerIds,
    // See (1) above. This is the line the tests in document.test.ts guard.
    acknowledgements: [],

    schemaVersion,
    status: 'draft',
    stageEnteredAt: now,
    stageHistory: [],
  }
}

/**
 * The fields to write onto a predecessor when its successor goes into force.
 *
 * ── Retirement happens at PUBLICATION, not at revision ───────────────────────
 *
 * The obvious implementation marks the predecessor `superseded` as soon as a
 * revision is started. It is wrong, and the failure is not subtle: a procedure
 * takes weeks to review and approve, and for those weeks the register would show
 * no current copy of a document that people are still — correctly — working to.
 * An auditor reading the register during that window sees an unprocedured
 * activity, and a site reading it sees nothing to follow.
 *
 * So a revision opens beside the version in force, and this patch is applied in
 * the same transaction that publishes the successor. That is also why this
 * returns only the fields to change: a caller merging a whole record could
 * clobber the predecessor's acknowledgements, which must survive its retirement
 * intact — they are the evidence that its instructions were read while they
 * applied.
 */
export function predecessorRetirement(
  successorId: string,
): Pick<ControlledDocument, 'status' | 'supersededByDocumentId'> {
  return { status: 'superseded', supersededByDocumentId: successorId }
}

// ── Lineage integrity ────────────────────────────────────────────────────────

export type LineageProblemCode =
  | 'mixed_lineage'
  | 'multiple_in_force'
  | 'duplicate_version_no'
  | 'version_gap'
  | 'broken_chain'
  | 'inherited_acknowledgements'

export interface LineageProblem {
  readonly code: LineageProblemCode
  readonly message: string
}

/**
 * Everything wrong with a version chain, or an empty list.
 *
 * ── Why this is detection and not prevention ─────────────────────────────────
 *
 * The write paths in this module cannot produce any of these: a successor is
 * created by `successorVersion` and the predecessor retired in the same
 * transaction. But records arrive by other roads — a CSV import, a migration, a
 * restore from backup, a script somebody wrote once — and the consequences here
 * are bad enough to be worth checking rather than assuming. Two simultaneously
 * in-force versions of one procedure means two different sets of instructions
 * are authoritative at the same time, and nobody at the sharp end can tell which
 * one they are supposed to follow.
 *
 * Soft-deleted versions are excluded: a withdrawn draft is not part of the chain.
 */
export function lineageProblems(
  versions: readonly ControlledDocument[],
): LineageProblem[] {
  const live = versions.filter((v) => v.deletedAt === null)
  if (live.length === 0) return []

  const problems: LineageProblem[] = []

  const lineages = new Set(live.map((v) => v.lineageId))
  if (lineages.size > 1) {
    problems.push({
      code: 'mixed_lineage',
      message:
        `These versions do not belong to one document: ${[...lineages].join(', ')}. A version ` +
        `chain is identified by its lineage id, so nothing below can be trusted.`,
    })
    return problems
  }

  const inForce = live.filter((v) => v.status === IN_FORCE_STATUS)
  if (inForce.length > 1) {
    problems.push({
      code: 'multiple_in_force',
      message:
        `${inForce.length} versions are in force at once (${inForce
          .map((v) => v.versionLabel)
          .join(', ')}). Two authoritative copies of one procedure means nobody can tell which ` +
        `instructions apply. Retire all but the current one.`,
    })
  }

  const byNo = new Map<number, ControlledDocument[]>()
  for (const version of live) {
    byNo.set(version.versionNo, [...(byNo.get(version.versionNo) ?? []), version])
  }
  for (const [no, group] of byNo) {
    if (group.length > 1) {
      problems.push({
        code: 'duplicate_version_no',
        message:
          `${group.length} records claim to be version ${no}. Version numbers order the chain ` +
          `and bind acknowledgements, so a duplicate makes both meaningless.`,
      })
    }
  }

  const numbers = [...byNo.keys()].sort((a, b) => a - b)
  const first = numbers[0]
  const last = numbers[numbers.length - 1]
  if (first !== undefined && last !== undefined && numbers.length !== last - first + 1) {
    problems.push({
      code: 'version_gap',
      message:
        `The chain skips a version: it runs ${numbers.join(', ')}. A missing version is either a ` +
        `record that was hard-deleted — which nothing here does — or an import that lost one.`,
    })
  }

  const byId = new Map(live.map((v) => [v.id, v]))
  for (const version of live) {
    const predecessorId = version.supersedesDocumentId
    if (predecessorId === null) continue
    const predecessor = byId.get(predecessorId)
    if (!predecessor) continue
    if (predecessor.versionNo !== version.versionNo - 1) {
      problems.push({
        code: 'broken_chain',
        message:
          `Version ${version.versionLabel} says it revises version ${predecessor.versionLabel}, ` +
          `but the version numbers do not follow. The chain cannot be walked reliably.`,
      })
    }
  }

  for (const version of live) {
    const stale = version.acknowledgements.filter((a) => a.versionNo !== version.versionNo)
    if (stale.length > 0) {
      problems.push({
        code: 'inherited_acknowledgements',
        message:
          `Version ${version.versionLabel} carries ${stale.length} acknowledgement(s) recorded ` +
          `against a different version. They count for nothing — this version reports as unread ` +
          `by those people, which is the truth — but their presence means something copied them ` +
          `across a revision.`,
      })
    }
  }

  return problems
}

/** Newest version first. The chain is append-only, so this never mutates. */
export const versionsNewestFirst = (
  versions: readonly ControlledDocument[],
): readonly ControlledDocument[] =>
  [...versions].sort((a, b) => b.versionNo - a.versionNo || a.ref.localeCompare(b.ref))

/** The version currently in force in a chain, or null when none is. */
export function currentVersion(
  versions: readonly ControlledDocument[],
): ControlledDocument | null {
  const inForce = versionsNewestFirst(
    versions.filter((v) => v.deletedAt === null && v.status === IN_FORCE_STATUS),
  )
  return inForce[0] ?? null
}

// ── The register view model ──────────────────────────────────────────────────

/**
 * What a register row needs, derived once.
 *
 * Built in the domain rather than in the page so the derivation is unit-tested
 * without a renderer, and so a second surface — an export, an API response —
 * cannot compute it differently. Same reasoning as `summariseRisk`.
 */
export interface DocumentSummary {
  readonly id: string
  readonly ref: string
  readonly lineageId: string
  readonly title: string
  readonly documentType: string
  readonly documentNumber: string
  readonly ownerUserId: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly status: DocumentStatus
  readonly versionLabel: string
  readonly versionNo: number
  readonly review: DocumentReviewStatus
  readonly acknowledgement: AcknowledgementState
  /** True when the type carries an option the schema does not recognise. */
  readonly typeRecognised: boolean
}

export function summariseDocument(
  doc: ControlledDocument,
  today: CalendarDate,
): DocumentSummary {
  return {
    id: doc.id,
    ref: doc.ref,
    lineageId: doc.lineageId,
    title: doc.title,
    documentType: doc.documentType,
    documentNumber: doc.documentNumber,
    ownerUserId: doc.ownerUserId,
    siteId: doc.siteId,
    region: doc.region,
    entity: doc.entity,
    status: doc.status,
    versionLabel: doc.versionLabel,
    versionNo: doc.versionNo,
    review: documentReviewStatus(doc, today),
    acknowledgement: acknowledgementState(doc),
    typeRecognised: isDocumentType(doc.documentType),
  }
}

/**
 * Worst first.
 *
 * A document register sorted by reference is a filing cabinet; sorted by review
 * state it is a work list. Outstanding acknowledgements break the tie, because
 * an in-date procedure nobody has read is a weaker control than one everybody
 * has. `ref` breaks the remaining ties so the order is total: without it the list
 * reorders between renders for rows at the same state, which reads as the data
 * changing when it has not.
 */
export function compareDocumentUrgency(a: DocumentSummary, b: DocumentSummary): number {
  const rank = (s: DocumentSummary) => DOCUMENT_REVIEW_RANK[s.review.state]
  const unread = (s: DocumentSummary) => s.acknowledgement.outstanding.length
  return rank(a) - rank(b) || unread(b) - unread(a) || a.ref.localeCompare(b.ref)
}

export const sortDocumentsByUrgency = (rows: readonly DocumentSummary[]): DocumentSummary[] =>
  [...rows].sort(compareDocumentUrgency)

export interface DocumentRegisterStats {
  readonly total: number
  readonly inForce: number
  readonly byReviewState: Readonly<Record<DocumentReviewState, number>>
  /** Documents that are a compliance finding today. The headline number. */
  readonly findings: number
  /** In force, with somebody still to read it. */
  readonly acknowledgementOutstanding: number
  /** Drafts, reviews and approvals in flight. */
  readonly inProgress: number
}

export function summariseDocumentRegister(
  rows: readonly DocumentSummary[],
): DocumentRegisterStats {
  const byReviewState = Object.fromEntries(
    DOCUMENT_REVIEW_STATES.map((s) => [s, 0]),
  ) as Record<DocumentReviewState, number>

  let inForce = 0
  let findings = 0
  let acknowledgementOutstanding = 0
  let inProgress = 0

  for (const row of rows) {
    byReviewState[row.review.state] += 1
    if (row.status === IN_FORCE_STATUS) inForce += 1
    if (row.review.isFinding) findings += 1
    if (row.status === IN_FORCE_STATUS && !row.acknowledgement.complete) {
      acknowledgementOutstanding += 1
    }
    if (row.status === 'draft' || row.status === 'in_review' || row.status === 'approved') {
      inProgress += 1
    }
  }

  return {
    total: rows.length,
    inForce,
    byReviewState,
    findings,
    acknowledgementOutstanding,
    inProgress,
  }
}

// ── Cross-field validation ───────────────────────────────────────────────────

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * Fields that only make sense for one type.
 *
 * The schema already HIDES each of these for the wrong type, and
 * validateAgainstSchema drops values for hidden fields silently — correct for a
 * form where somebody changed their answer. But a record assembled by an API
 * client or an import never went through that form, and a policy stored with a
 * CAS number is a record whose type and content disagree. Which one an export
 * believes is then a coin toss. Same reasoning as KIND_ONLY_FIELDS in
 * equipment.ts.
 */
const TYPE_ONLY_FIELDS: ReadonlyArray<{
  readonly key: keyof DocumentInput
  readonly label: string
  readonly types: readonly DocumentType[]
}> = [
  { key: 'expiryDate', label: 'Expiry date', types: EXPIRING_DOCUMENT_TYPES },
  { key: 'sdsProductName', label: 'Product name', types: [SDS_DOCUMENT_TYPE] },
  { key: 'sdsSupplier', label: 'Supplier', types: [SDS_DOCUMENT_TYPE] },
  { key: 'sdsCasNumber', label: 'CAS number', types: [SDS_DOCUMENT_TYPE] },
  { key: 'sdsSignalWord', label: 'Signal word', types: [SDS_DOCUMENT_TYPE] },
  { key: 'sdsRevisionDate', label: 'Supplier revision date', types: [SDS_DOCUMENT_TYPE] },
]

const DATE_FIELDS: ReadonlyArray<{ readonly key: keyof DocumentInput; readonly label: string }> = [
  { key: 'effectiveDate', label: 'Effective date' },
  { key: 'reviewDueDate', label: 'Review due' },
  { key: 'expiryDate', label: 'Expiry date' },
  { key: 'sdsRevisionDate', label: 'Supplier revision date' },
]

/**
 * A CAS Registry Number: two to seven digits, two digits, one check digit.
 *
 * Shape only. The check digit is computable and deliberately not computed here:
 * a sheet whose printed CAS number fails a checksum is far more likely to be a
 * transcription this validator should not reject outright than a fabrication,
 * and refusing to file an SDS because of it would leave the chemical unrecorded.
 */
const CAS_NUMBER = /^\d{2,7}-\d{2}-\d$/

/**
 * A source URL has to be fetchable, and it has to be a web address.
 *
 * `javascript:` and `data:` are refused explicitly. This value is rendered as a
 * link on a page that a whole workforce opens, so a scheme that executes is not
 * a formatting question.
 */
export function isUsableSourceUrl(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '') return true
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * A reference becomes the document id, so it has to be a legal one.
 *
 * Firestore rejects ids containing `/`, the ids `.` and `..`, and anything of the
 * form `__name__`. Catching it here turns a cryptic write failure into a message
 * beside the field somebody typed it into.
 */
export function isUsableDocumentId(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed !== '' &&
    trimmed.length <= 200 &&
    !trimmed.includes('/') &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !/^__.*__$/.test(trimmed)
  )
}

/**
 * Coherence checks that sit ON TOP of validateAgainstSchema.
 *
 * This deliberately does not repeat what the schema already states —
 * per-field requiredness, select options, lengths, types. Run both: the schema
 * validator for the fields, this for the relationships between them.
 */
export function validateDocument(input: Partial<DocumentInput>): FieldError[] {
  const errors: FieldError[] = []

  if (blank(input.title)) {
    errors.push({ field: 'title', message: 'Title is required' })
  }

  if (blank(input.documentType)) {
    errors.push({ field: 'documentType', message: 'Document type is required' })
  }

  if (blank(input.documentNumber)) {
    errors.push({
      field: 'documentNumber',
      message:
        'A document number is required. It is what makes the document controlled — it is how ' +
        'somebody holding a printed copy checks they have the current one.',
    })
  } else if (!isUsableDocumentId(input.documentNumber as string)) {
    errors.push({
      field: 'documentNumber',
      message: 'The document number cannot contain "/" or be longer than 200 characters.',
    })
  }

  // Same reasoning as equipment requiring a next-due date: a document with no
  // owner is a document nobody is told to review, so it silently rots.
  if (blank(input.ownerUserId)) {
    errors.push({
      field: 'ownerUserId',
      message:
        'An owner is required. The owner is who gets asked when the review falls due — without ' +
        'one the reminder has no addressee and the document quietly goes out of date.',
    })
  }

  if (blank(input.versionLabel)) {
    errors.push({
      field: 'versionLabel',
      message:
        'A version is required. It is what somebody holding a printed copy compares against the ' +
        'register to know whether they are working to current instructions.',
    })
  }

  // region and entity are copied from the site register rather than typed, so a
  // blank one means the link to the site was never made — and a document with no
  // placement is a document no scoped role can reach.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — a document without it ` +
          `would be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  if (input.status !== undefined && !isDocumentStatus(input.status)) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${DOCUMENT_STATUSES.join(', ')}`,
    })
  }

  if (
    input.versionNo !== undefined &&
    (!Number.isInteger(input.versionNo) || (input.versionNo as number) < 1)
  ) {
    errors.push({
      field: 'versionNo',
      message: 'Version number must be a whole number of 1 or more.',
    })
  }

  for (const { key, label } of DATE_FIELDS) {
    const value = input[key]
    if (!blank(value) && !isCalendarDate(value)) {
      errors.push({ field: key, message: `${label} must be a date, as YYYY-MM-DD` })
    }
  }

  if (typeof input.sourceUrl === 'string' && !isUsableSourceUrl(input.sourceUrl)) {
    errors.push({
      field: 'sourceUrl',
      message:
        'Where the controlled copy is held must be a full http:// or https:// web address. ' +
        'Other schemes are refused because this becomes a link a whole workforce clicks.',
    })
  }

  if (
    typeof input.sdsCasNumber === 'string' &&
    input.sdsCasNumber.trim() !== '' &&
    !CAS_NUMBER.test(input.sdsCasNumber.trim())
  ) {
    errors.push({
      field: 'sdsCasNumber',
      message:
        'A CAS number looks like 67-64-1 — two to seven digits, then two digits, then one. ' +
        'Leave it blank rather than guessing: a wrong CAS number points an emergency responder ' +
        'at the wrong chemical.',
    })
  }

  // ── The review clock every in-force document must have ─────────────────────
  //
  // The schema declares reviewDueDate as required, which is what actually
  // enforces this at capture. It is repeated here for the record assembled
  // outside the form: a controlled document with no review date has a review
  // state of 'not_scheduled' for ever — it appears on no due list and no overdue
  // list, so nobody is ever told to look at it. That is the exact failure this
  // module exists to catch, so it is caught at the point of capture rather than
  // left to be noticed in an audit.
  if (blank(input.reviewDueDate)) {
    errors.push({
      field: 'reviewDueDate',
      message:
        'A review date is required. Without one the document never appears on a review or ' +
        'overdue list, so nobody is ever told to look at it again.',
    })
  }

  // ── Supersession bookkeeping must agree with the status ─────────────────────
  const retired = input.status === 'superseded'
  if (retired && blank(input.supersededByDocumentId)) {
    errors.push({
      field: 'supersededByDocumentId',
      message:
        'A superseded document has to say what replaced it. Retiring one without a successor ' +
        'leaves the register with no current copy, which reads as the activity having no ' +
        'procedure at all.',
    })
  }
  if (!retired && !blank(input.supersededByDocumentId)) {
    errors.push({
      field: 'supersededByDocumentId',
      message:
        'This document names a successor but is not marked superseded, so two versions would be ' +
        'authoritative at once.',
    })
  }

  if (!isDocumentType(input.documentType)) return errors

  const type = input.documentType

  // ── Type coherence, both directions ────────────────────────────────────────
  for (const { key, label, types } of TYPE_ONLY_FIELDS) {
    if (types.includes(type)) continue
    if (blank(input[key])) continue
    errors.push({
      field: key,
      message: `${label} does not apply to a ${type}. It is recorded for ${types.join(' and ')} only.`,
    })
  }

  // A permit or certificate with no expiry date cannot expire, which for an
  // instrument whose whole nature is that it runs out is a gap rather than a
  // choice.
  if (EXPIRING_DOCUMENT_TYPES.includes(type) && blank(input.expiryDate)) {
    errors.push({
      field: 'expiryDate',
      message:
        `An expiry date is required for a ${type}. Without it nothing ever tells anybody the ` +
        `${type.toLowerCase()} has run out, and work carries on under an invalid one.`,
    })
  }

  // ── Dates in an order that makes sense ─────────────────────────────────────
  const effective = input.effectiveDate
  if (isCalendarDate(effective)) {
    for (const { key, label } of DATE_FIELDS) {
      if (key === 'effectiveDate' || key === 'sdsRevisionDate') continue
      const value = input[key]
      if (isCalendarDate(value) && value < effective) {
        errors.push({
          field: key,
          message:
            `${label} (${String(value)}) is before the document takes effect (${effective}), so ` +
            `it would be a finding from the day it was issued.`,
        })
      }
    }
  }

  return errors
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads
// as intent — and so there is no temptation to reach for a role name. There is
// deliberately no hasRole() in rbac.ts, and this module adds no substitute.
//
// Worth stating for this module specifically: a Site Admin CAN author documents
// at their own site, unlike the risk register. Issuing the local procedures and
// filing the supplier SDS for the chemicals actually held at the site is the
// job. Removing a document from the register is not: `delete:document` is absent
// from a Site Admin's set, so withdrawal is a decision for the wider-scoped
// admins.

export const canViewDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:document', target)

export const canCreateDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:document', target)

/**
 * May this principal edit this document, given where it sits and where it would
 * end up?
 *
 * Both placements, for the same reason as canUpdateEquipment: checking only the
 * incoming placement would let a North Region Admin move another region's
 * procedure into their own scope, and checking only the existing one would let
 * them push one out of anyone else's oversight.
 */
export const canUpdateDocument = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:document', existing) && can(principal, 'edit:document', incoming)

/**
 * Approving, publishing and sending a document back are all `edit:document`.
 *
 * Not a separate authority, and that is a decision taken elsewhere and honoured
 * here: server/workflow.ts records why a distinct `close:` permission was
 * removed. The role specification grants a Site Admin "Create, Edit, Export"
 * over their site's records and says nothing about approval being different, so
 * requiring a wider role would mean a Site Admin who writes a procedure needs a
 * Region Admin for every issue — a burden imposed by an implementation detail
 * rather than by policy. `isSelfApproved` is how the audit sees the case where
 * that matters.
 */
export const canApproveDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:document', target)

/** Raising a new version is authoring one, so it is the create permission. */
export const canReviseDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:document', target) && can(principal, 'edit:document', target)

/**
 * Acknowledging is gated on READ access, not on write.
 *
 * This is the one authority decision in the module that is not the obvious one,
 * and getting it wrong would break the feature entirely. An Employee holds
 * `view:document` and nothing else — and an Employee is exactly who has to
 * confirm they have read the procedure. An acknowledgement is not an edit to the
 * document's content; it is a reader making an attributable statement about
 * themselves, which the server appends on their behalf.
 *
 * That is also why the security rules must not grant these writes to an
 * Employee: the write happens server-side, under the gate below, and never from
 * the client. See rules/54-documents.rules.
 */
export const canAcknowledgeDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:document', target)

/** Setting who must read a document is an edit to the document. */
export const canSetDocumentAudience = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:document', target)

/**
 * Withdrawing a document. Soft delete only — nothing here is ever hard-deleted.
 *
 * `delete:document` is deliberately narrower than edit: a Site Admin holds
 * create and edit but not delete, so taking a document off the register — and
 * with it the record of who acknowledged it — is a decision for the
 * wider-scoped admins.
 */
export const canWithdrawDocument = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:document', target)
