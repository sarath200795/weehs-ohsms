'use server'

import { revalidatePath } from 'next/cache'
import Papa from 'papaparse'
import {
  DEFAULT_SCOPE_VOCABULARY,
  importSites,
  type FieldError,
  type SiteInput,
} from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { createSite, updateSite, ValidationFailed } from '@/server/sites'
import { EMPTY_IMPORT_STATE, type FormState, type ImportState } from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the site forms.
//
// These call the SAME createSite/updateSite the API routes call, so there is one
// authorization path rather than two. A form and an API request that disagree
// about who may write what is the classic way an escalation appears in only one
// of them.
//
// Server actions rather than client fetch because a `<form action={…}>` submits
// without JavaScript. Site records get entered on phones in car parks on bad
// connections, and a form that needs a hydrated bundle before it will submit is a
// form that loses someone's work.
// ─────────────────────────────────────────────────────────────────────────────

const str = (form: FormData, key: string): string => {
  const raw = form.get(key)
  return typeof raw === 'string' ? raw.trim() : ''
}

/** Collect the text fields so a failed submit can repopulate the form. */
function echo(form: FormData): Record<string, string> {
  const keys = ['code', 'name', 'region', 'entity', 'address', 'lat', 'lng', 'timeZone', 'status']
  return Object.fromEntries(keys.map((k) => [k, str(form, k)]))
}

/**
 * Read the coordinate pair.
 *
 * Both blank means not-yet-located, which is legitimate. One blank is an error
 * rather than a silent null — a half-entered coordinate is a typo, and quietly
 * dropping it leaves a site off the map with no explanation.
 */
function readLocation(form: FormData): {
  location: { lat: number; lng: number } | null
  error: FieldError | null
} {
  const lat = str(form, 'lat')
  const lng = str(form, 'lng')
  if (lat === '' && lng === '') return { location: null, error: null }
  if (lat === '' || lng === '') {
    return {
      location: null,
      error: {
        field: 'location',
        message: 'Give both latitude and longitude, or leave both blank',
      },
    }
  }
  const parsed = { lat: Number(lat), lng: Number(lng) }
  if (!Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lng)) {
    return {
      location: null,
      error: { field: 'location', message: 'Latitude and longitude must be numbers' },
    }
  }
  return { location: parsed, error: null }
}

function toInput(form: FormData): { input: Partial<SiteInput>; errors: FieldError[] } {
  const { location, error } = readLocation(form)
  const code = str(form, 'code')
  return {
    errors: error ? [error] : [],
    input: {
      code,
      name: str(form, 'name'),
      region: str(form, 'region'),
      entity: str(form, 'entity'),
      address: str(form, 'address'),
      timeZone: str(form, 'timeZone') || 'Asia/Kolkata',
      status: str(form, 'status') === 'inactive' ? 'inactive' : 'active',
      siteId: code,
      schemaVersion: 1,
      location,
    },
  }
}

/** Turn any thrown error into form state rather than an error page. */
function asFormState(error: unknown, form: FormData): FormState {
  if (error instanceof ValidationFailed) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, values: echo(form) }
  }
  // A refusal or a conflict is shown as a message, not a field error: it belongs
  // to the request as a whole, not to one input the user can correct in place.
  const message =
    error instanceof Error ? error.message : 'Something went wrong saving this site'
  return { ok: false, fieldErrors: [], message, values: echo(form) }
}

export async function createSiteAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const principal = await requirePrincipal()
    const { input, errors } = toInput(form)
    if (errors.length > 0) {
      return { ok: false, fieldErrors: errors, message: null, values: echo(form) }
    }
    await createSite(principal, input)
    revalidatePath('/sites')
    return { ok: true, fieldErrors: [], message: `Site ${input.code} created`, values: {} }
  } catch (error) {
    return asFormState(error, form)
  }
}

export async function updateSiteAction(
  id: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  try {
    const principal = await requirePrincipal()
    const { input, errors } = toInput(form)
    if (errors.length > 0) {
      return { ok: false, fieldErrors: errors, message: null, values: echo(form) }
    }
    // `code` is the document id, so it is not editable — sending it would be a
    // no-op at best and confusing at worst. Strip it rather than let the form
    // imply it can be changed.
    const { code: _code, siteId: _siteId, ...patch } = input
    await updateSite(principal, id, patch)
    revalidatePath('/sites')
    return { ok: true, fieldErrors: [], message: 'Changes saved', values: echo(form) }
  } catch (error) {
    return asFormState(error, form)
  }
}

// ── Bulk import ──────────────────────────────────────────────────────────────

/**
 * Parse and validate an upload WITHOUT writing anything.
 *
 * The preview step is not politeness. A silent partial import — 597 of 600 rows,
 * reported as "done" — is how a site quietly goes missing from the register, and a
 * missing site is a set of records nobody is scoped to see. So the user is shown
 * exactly what will be written and what will be skipped, and has to say yes.
 */
export async function previewImportAction(
  _prev: ImportState,
  form: FormData,
): Promise<ImportState> {
  await requirePrincipal()

  const file = form.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return { ...EMPTY_IMPORT_STATE, message: 'Choose a CSV file to upload' }
  }
  // 5 MB is far beyond any real site list and bounds the work a single request
  // can be asked to do.
  if (file.size > 5 * 1024 * 1024) {
    return { ...EMPTY_IMPORT_STATE, message: 'That file is larger than 5 MB' }
  }

  const text = await file.text()
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
  })

  // Papa reports tokenizing problems (an unterminated quote, a row with more
  // fields than headers) separately from our validation. Surfacing them matters:
  // a stray quote silently swallows the rest of the file, and the user would
  // otherwise see "3 sites found" for a 600-row list and no reason why.
  const fatal = parsed.errors.filter((e) => e.code !== 'TooFewFields')
  if (fatal.length > 0) {
    return {
      ...EMPTY_IMPORT_STATE,
      message:
        `The file could not be read as CSV: ${fatal[0]?.message ?? 'unknown error'}` +
        (fatal[0]?.row !== undefined ? ` (near row ${fatal[0].row + 2})` : ''),
    }
  }

  const headers = parsed.meta.fields ?? []
  const result = importSites(parsed.data, DEFAULT_SCOPE_VOCABULARY, { headers })

  return {
    stage: 'previewed',
    result,
    payload: JSON.stringify(result.sites),
    written: 0,
    failures: [],
    message: null,
  }
}

/**
 * Write the rows the preview approved.
 *
 * Each row is created independently rather than in one batch. A batch would be
 * atomic, which sounds better and is worse here: one duplicate code in row 400
 * would discard the other 599 valid rows, and the user has no way to fix a file
 * they cannot partially import. Per-row writes mean a failure is reported against
 * that row and the rest still land.
 *
 * Every write still goes through createSite, so authorization is checked per row —
 * a Region Admin importing a mixed file gets their own region's rows and explicit
 * refusals for the rest.
 */
export async function commitImportAction(
  _prev: ImportState,
  form: FormData,
): Promise<ImportState> {
  const principal = await requirePrincipal()

  const raw = form.get('payload')
  if (typeof raw !== 'string' || raw === '') {
    return { ...EMPTY_IMPORT_STATE, message: 'Nothing to import — upload a file first' }
  }

  let sites: SiteInput[]
  try {
    sites = JSON.parse(raw) as SiteInput[]
  } catch {
    return { ...EMPTY_IMPORT_STATE, message: 'The prepared import could not be read' }
  }

  const failures: Array<{ code: string; reason: string }> = []
  let written = 0

  for (const site of sites) {
    try {
      await createSite(principal, site)
      written += 1
    } catch (error) {
      failures.push({
        code: site.code,
        reason: error instanceof Error ? error.message : 'Unknown error',
      })
    }
  }

  revalidatePath('/sites')

  return {
    stage: 'committed',
    result: null,
    payload: null,
    written,
    failures,
    message:
      failures.length === 0
        ? `Imported ${written} ${written === 1 ? 'site' : 'sites'}`
        : `Imported ${written} of ${sites.length}; ${failures.length} could not be written`,
  }
}
