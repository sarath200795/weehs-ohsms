// ─────────────────────────────────────────────────────────────────────────────
// The vocabulary and the shipped schema for the Documents & SDS module.
//
// This is the ONLY definition of what the document register captures. The pages
// render it with SchemaForm, the write paths validate against it, and an org that
// wants different fields edits it in Organization Settings rather than getting a
// code change. Nothing in this module hand-writes a form control.
//
// It lives in `schemas/` rather than in schema-defaults.ts because that file is
// one shared file every module wants to touch, which makes it the worst
// contention point in the repository — the same reasoning that split
// firestore.rules into rules/NN-<module>.rules. DOCUMENT_SCHEMA has to be
// registered in DEFAULT_SCHEMAS by whoever owns that file.
//
// ── Why the type and status enums live HERE and not in document.ts ───────────
//
// Because they are the schema's own option lists, and there must be exactly one
// copy of them. Requirement, stated plainly: `granularity.workflow` and the
// module's status constants must agree. The only way to guarantee that is for one
// to be spread from the other, which means one file has to own both — and the
// import can only run one way, or dependency-cruiser's `no-circular` rule fails
// the build.
//
// So this file is the leaf: it imports only schema TYPES, defines the vocabulary,
// and builds the schema from it. document.ts holds the logic, imports the
// vocabulary from here, and re-exports it so callers reach everything through the
// domain barrel without knowing the split. The alternative — retyping the stage
// list beside the status list — is exactly what an earlier module in this
// codebase did, and its workflow shared not one value with its own statuses, so
// `refuseTransition` read every real record as sitting in an unknown stage.
//
// ── Which fields are encrypted: none, and that is the decision ───────────────
//
// Every field here is `plain`, and it is a considered answer rather than an
// omission.
//
// The register's whole purpose is to be QUERYABLE. Review-due state is computed
// server-side from `reviewDueDate`, `expiryDate`, `effectiveDate` and the status;
// the list sorts and counts by review state; a Firestore rule validates the
// document type and the version. Encrypted values are opaque to the datastore, so
// sealing any of those fields would mean the platform could no longer answer
// "what is out of date" without decrypting the whole register in a browser — and
// that answer has to be available to a scheduled report with no key holder
// present.
//
// The counter-argument would be that a document TITLE can be sensitive
// ("Redundancy consultation procedure"). It can, and the register is nonetheless
// the wrong place to seal it: a controlled-document register is meant to be
// readable by the workforce it governs, and access is already confined by site
// scope. Where a document's CONTENTS are sensitive, the protection belongs on the
// file — and the honest position on files is in the header of
// apps/web/src/server/documents.ts: this iteration stores none.
//
// If a future org needs a sealed field here, note that assessSchemaChange BLOCKS
// changing sensitivity in place. It would need a migration that re-encrypts what
// is already stored.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'

/** Module id, so getSchema/validateAgainstSchema callers never spell it twice. */
export const DOCUMENT_MODULE_ID = 'documents'

/** Collection under `organizations/{orgId}/`. Matches MODULES['documents']. */
export const DOCUMENT_COLLECTION = 'documents'

// ── The kinds of controlled document ─────────────────────────────────────────
//
// One collection discriminated by `documentType`, rather than a collection per
// kind. They share a version chain, an approval lifecycle, an acknowledgement
// register and — most importantly — one authorization surface. Six collections
// would mean six rules blocks and six queries to answer the only question this
// module exists to answer: what is out of date.
//
// The values are human-readable rather than codes because they are what a
// SchemaForm select renders directly and what a Firestore rule compares against.
// Same choice as EQUIPMENT_KINDS, and for the same reason: a dropdown that reads
// `safety_data_sheet` is a dropdown somebody has to translate in their head.
//
// ── Why this list is shorter than the reference's ────────────────────────────
//
// The reference implementation's DOC_TYPES carried nine values: Policy, SOP, SDS,
// Form, GFC (Good For Construction), HPT (Hydrostatic Pressure Test), Structural
// Stability, Load Balancing, and UPS & Power Backup Calculation. The last five are
// one customer's engineering sign-off certificates, hardcoded into the product —
// precisely the kind of thing this platform's schema engine exists to hold as
// CONFIGURATION. They all collapse to `Certificate` here, and an org that needs
// them back adds them to this field's option list in Organization Settings
// without a code change. `SOP` is `Procedure`, spelled the way an option list
// should read.
//
// `Permit` is kept even though the reference put permits in a separate module,
// because a permit is a controlled document with an approval, a version and an
// expiry, and this register already computes all three.

export const DOCUMENT_TYPES = [
  'Policy',
  'Procedure',
  'Safety Data Sheet',
  'Form',
  'Permit',
  'Certificate',
] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]

export const isDocumentType = (value: unknown): value is DocumentType =>
  typeof value === 'string' && (DOCUMENT_TYPES as readonly string[]).includes(value)

/** Types whose binding clock is an expiry date rather than a review cycle. */
export const EXPIRING_DOCUMENT_TYPES: readonly DocumentType[] = ['Permit', 'Certificate']

/** The one type with a chemical inventory behind it. */
export const SDS_DOCUMENT_TYPE: DocumentType = 'Safety Data Sheet'

// ── The approval lifecycle ───────────────────────────────────────────────────
//
// ── Why five stages and not three ────────────────────────────────────────────
//
// `approved` and `published` look redundant and are not. A procedure approved on
// 1 March may not take effect until 1 April, because the people who have to work
// to it need telling and training first. Collapsing the two would leave the
// register unable to distinguish "signed off" from "in force", and it is the
// second that decides whether a review clock has started running and whether
// somebody working to the old copy is doing anything wrong.
//
// `superseded` is terminal. Withdrawal without a replacement is a soft delete
// (`deletedAt`), not a stage: a policy that was retired and a policy that was
// replaced are different claims, and only the second leaves the register with a
// current copy.
//
// ── What the reference had instead, and why this is not that ──────────────────
//
// The reference's statuses were draft / active / under_review / archived, and the
// transitions were UNCONSTRAINED: the detail view offered a button for every
// status except the current one, in any order, with no required fields per state.
// A document could go from draft straight to active without ever being reviewed,
// and the register would read identically to one that had been. The stage machine
// in workflow.ts is the answer to that — forward one stage at a time, so
// "we issued it" and "we reviewed it, approved it and then issued it" cannot look
// the same.

export const DOCUMENT_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'published',
  'superseded',
] as const
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number]

export const DOCUMENT_STATUS_LABELS: Readonly<Record<DocumentStatus, string>> = {
  draft: 'Draft',
  in_review: 'Out for review',
  approved: 'Approved, not yet in force',
  published: 'In force',
  superseded: 'Superseded',
}

export const isDocumentStatus = (value: unknown): value is DocumentStatus =>
  typeof value === 'string' && (DOCUMENT_STATUSES as readonly string[]).includes(value)

/**
 * The one stage in which a document tells anybody what to do.
 *
 * Everything downstream keys off this. A draft procedure imposes no obligation,
 * so it is not a review finding and cannot be acknowledged; a superseded one has
 * handed its obligation to its successor.
 */
export const IN_FORCE_STATUS: DocumentStatus = 'published'

// ── The schema ───────────────────────────────────────────────────────────────

/**
 * The seeded timestamp, matching schema-defaults.ts.
 *
 * A fixed epoch rather than the build time, so two orgs seeded a month apart hold
 * byte-identical schemas — a schema whose `updatedAt` differed per tenant would
 * make "has this org customised its schema?" unanswerable by comparison.
 */
const SEEDED_AT = '1970-01-01T00:00:00.000Z'

/** Same helper shape as schema-defaults.ts, so the two files read alike. */
const f = (key: string, label: string, over: Partial<FieldDefinition> = {}): FieldDefinition => ({
  key,
  label,
  type: 'text',
  required: false,
  sensitivity: 'plain',
  order: 0,
  core: true,
  ...over,
})

/** Only shown for a safety data sheet. */
const SDS_ONLY = { field: 'documentType', in: [SDS_DOCUMENT_TYPE] } as const

/** Only shown for the types that run out rather than being reviewed. */
const EXPIRING_ONLY = { field: 'documentType', in: [...EXPIRING_DOCUMENT_TYPES] } as const

/**
 * GHS hazard classes.
 *
 * Multiselect, because a solvent is routinely flammable AND an irritant AND
 * hazardous to aquatic life, and a single-choice field would force whoever files
 * the sheet to decide which hazard matters — a decision nobody doing paperwork
 * should be making on behalf of an emergency responder.
 *
 * The reference captured none of this. An SDS there was the same fourteen generic
 * fields as a policy, so the supplier, the CAS number and the hazard
 * classification had no home except the free-text summary or the attached PDF
 * itself. That is the gap this group closes, and it is why these fields are
 * `core` rather than left for each org to invent.
 *
 * Deliberately hazard CLASSES rather than H-codes. `H226` is what the sheet
 * prints and is unreadable to the person who has to store the drum; the class is
 * what decides where it goes. An org that wants H-codes adds a field.
 */
const GHS_HAZARD_CLASSES = [
  'Explosive',
  'Flammable gas',
  'Flammable liquid',
  'Flammable solid',
  'Oxidising',
  'Gas under pressure',
  'Corrosive to metals',
  'Acute toxicity',
  'Skin corrosion / irritation',
  'Serious eye damage / irritation',
  'Respiratory or skin sensitisation',
  'Germ cell mutagenicity',
  'Carcinogenicity',
  'Reproductive toxicity',
  'Specific target organ toxicity',
  'Aspiration hazard',
  'Hazardous to the aquatic environment',
  'Hazardous to the ozone layer',
  'Not classified as hazardous',
]

export const DOCUMENT_FIELDS: FieldDefinition[] = [
  // ── What it is ─────────────────────────────────────────────────────────────
  f('title', 'Title', {
    required: true,
    order: 10,
    group: 'The document',
    validation: { maxLength: 300 },
  }),
  f('documentType', 'Type', {
    type: 'select',
    required: true,
    order: 20,
    group: 'The document',
    options: [...DOCUMENT_TYPES],
    help:
      'Decides which extra fields apply — a safety data sheet captures the chemical, a permit ' +
      'an expiry date.',
  }),
  f('documentNumber', 'Document number', {
    required: true,
    order: 30,
    group: 'The document',
    validation: { maxLength: 200 },
    help:
      'Your own controlled-document number, e.g. HSE-POL-004. It is how somebody holding a ' +
      'printed copy checks against the register that they have the current one.',
  }),
  f('siteId', 'Site', {
    type: 'site',
    required: true,
    order: 40,
    group: 'The document',
    help:
      'Every document is filed against a site, including an estate-wide policy — that is what ' +
      'makes it visible to the people at that site who have to read it.',
  }),
  f('ownerUserId', 'Owner', {
    type: 'user',
    required: true,
    order: 50,
    group: 'The document',
    help:
      'Who is accountable for keeping it current. This is who gets asked when the review falls ' +
      'due, so a document without one quietly goes out of date.',
  }),
  f('summary', 'Summary', {
    type: 'textarea',
    order: 60,
    group: 'The document',
    validation: { maxLength: 2000 },
    help: 'What it covers, in a sentence or two, for somebody scanning the register.',
  }),

  // ── Version and dates ──────────────────────────────────────────────────────
  f('versionLabel', 'Version', {
    required: true,
    order: 70,
    group: 'Version and dates',
    validation: { maxLength: 40 },
    help:
      'As printed on the document itself — 3, 2.1, Rev C. The register keeps its own sequence ' +
      'number underneath, so this can read however your documents are labelled.',
  }),
  f('effectiveDate', 'Effective date', {
    type: 'date',
    required: true,
    order: 80,
    group: 'Version and dates',
    help:
      'When it starts applying. A version published with an effective date in the future shows ' +
      'as not yet in force, and imposes no obligation until that day.',
  }),
  // ── The required field that carries the module's whole purpose ──────────────
  //
  // Required deliberately, and it is the most consequential line in this file. A
  // document with no review date has a review state of 'not_scheduled' for ever:
  // it appears on no due list, on no overdue list, and in no finding count, so
  // nobody is ever told to look at it again. Making it required at capture is the
  // same decision equipment made about the next-service date, and for the same
  // reason — the alternative is a register that looks clean because half of it is
  // invisible. The reference left both dates optional and flagged an overdue
  // review in red in one table cell; a blank date was simply never flagged.
  //
  // It is also what lets this module reuse the shared stage machine unchanged:
  // with the date guaranteed at capture there is no precondition left to enforce
  // at the transition into `published`.
  f('reviewDueDate', 'Review due', {
    type: 'date',
    required: true,
    order: 90,
    group: 'Version and dates',
    help:
      'When it must be looked at again. Required: without it the document never appears on a ' +
      'review or overdue list. Common cycles run annually for a permit-adjacent procedure and ' +
      'two to three years for a policy or a safety data sheet — check your own document-control ' +
      'policy, these are conventions rather than statute.',
  }),
  f('expiryDate', 'Expires', {
    type: 'date',
    order: 100,
    group: 'Version and dates',
    visibleWhen: EXPIRING_ONLY,
    help:
      'The date it stops being valid at all. For a permit or a certificate this is the binding ' +
      'clock: whichever falls first, this or the review date, is what the register counts against.',
  }),

  // ── Safety data sheet ──────────────────────────────────────────────────────
  f('sdsProductName', 'Product name', {
    order: 110,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    validation: { maxLength: 200 },
    help: 'As it appears on the container, which is not always the chemical name.',
  }),
  f('sdsSupplier', 'Supplier', {
    order: 120,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    validation: { maxLength: 200 },
    help: 'Who issued the sheet. This is who a superseded sheet has to be re-requested from.',
  }),
  f('sdsCasNumber', 'CAS number', {
    order: 130,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    // Shape only, and the same pattern the domain's cross-field check applies.
    // Stated in both places on purpose: the schema catches it in the browser as
    // somebody types, the domain catches it for a record that never went through
    // the form. The check digit is deliberately not computed — see
    // validateDocument for why.
    validation: { pattern: '^\\d{2,7}-\\d{2}-\\d$' },
    help:
      'Like 67-64-1. Leave blank rather than guessing — a wrong CAS number points an emergency ' +
      'responder at the wrong chemical.',
  }),
  f('sdsSignalWord', 'Signal word', {
    type: 'select',
    order: 140,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    // The GHS vocabulary is exactly these three. 'Not classified' is included so
    // a sheet for a non-hazardous substance can be filed as such, rather than
    // left blank — which would be indistinguishable from not having been read.
    options: ['Danger', 'Warning', 'Not classified'],
  }),
  f('sdsHazardClasses', 'Hazard classification', {
    type: 'multiselect',
    order: 150,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    options: GHS_HAZARD_CLASSES,
    help:
      'Everything that applies. A solvent is routinely flammable, an irritant and an aquatic ' +
      'hazard at once.',
  }),
  f('sdsRevisionDate', 'Supplier revision date', {
    type: 'date',
    order: 160,
    group: 'Safety data sheet',
    visibleWhen: SDS_ONLY,
    help:
      'The date printed on the sheet by the supplier — not when you filed it. A supplier ' +
      'revision newer than the one on file is the signal to request a fresh sheet.',
  }),

  // ── Where the copy is ──────────────────────────────────────────────────────
  f('sourceUrl', 'Where the copy is held', {
    order: 170,
    group: 'Where the copy is',
    validation: { maxLength: 2000 },
    help:
      'A full http:// or https:// address. This register holds no files of its own yet, so this ' +
      'is the link to the controlled copy wherever it actually lives.',
  }),
]

/**
 * ── The workflow IS the module's status enum ──────────────────────────────────
 *
 * `workflow` is spread from DOCUMENT_STATUSES rather than retyped, and
 * `classifications` from DOCUMENT_TYPES, so neither can drift from the constants
 * the rest of the module branches on. There is a regression test in
 * document.test.ts asserting the identity as well, because a later hand-edit here
 * could still break it and the failure mode is silent: every record would read as
 * sitting in an unknown stage and nothing could move.
 *
 * ── The two SLAs, and why `approved` has one ──────────────────────────────────
 *
 * `in_review: 14` — a fortnight is a working turnaround for reading a procedure
 * and commenting on it. Beyond that the reviewer has lost the context.
 *
 * `approved: 30` — the non-obvious one, and the more useful. A document that is
 * approved and never published is the commonest failure in real document control:
 * somebody signs it off, the issue waits for "when we do the training", and a year
 * later the site is still working to the old version while the register says a new
 * one exists. An SLA on the gap between approval and issue is what makes that
 * visible.
 *
 * `draft` has none: a document can legitimately sit in drafting for months, and an
 * SLA that fires on honest work-in-progress teaches people to ignore SLAs.
 *
 * ── Numbering ────────────────────────────────────────────────────────────────
 *
 * Scoped per site and reset yearly, matching the risk register. Documents are
 * filed against a site, so a site-scoped reference is what somebody reading a
 * printed footer can place. The suffix is random rather than sequential — see
 * `documentRef` for why a counter is the wrong trade.
 */
export const DOCUMENT_GRANULARITY: GranularityConfig = {
  // Site level, not building or zone: a procedure applies to an activity across a
  // site, and asking for a zone would invite a register of near-duplicates.
  captureLevel: 'site',
  classifications: [...DOCUMENT_TYPES],
  workflow: [...DOCUMENT_STATUSES],
  slaDays: { in_review: 14, approved: 30 },
  numbering: { prefix: 'DOC', scope: 'site', reset: 'yearly' },
}

export const DOCUMENT_SCHEMA: ModuleSchema = {
  moduleId: DOCUMENT_MODULE_ID,
  version: 1,
  granularity: DOCUMENT_GRANULARITY,
  fields: DOCUMENT_FIELDS,
  updatedAt: SEEDED_AT,
  updatedBy: 'system',
}
