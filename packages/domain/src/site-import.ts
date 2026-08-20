// ─────────────────────────────────────────────────────────────────────────────
// Bulk site import — mapping and validation.
//
// Takes rows already tokenized by a CSV/XLSX reader and turns them into either a
// SiteInput or a row-scoped error. Tokenizing stays in a library (quoted fields
// containing commas and newlines are not worth reimplementing); everything that
// can be *wrong about the data* lives here, where it is testable without a file.
//
// ── Partial success is the whole design ──────────────────────────────────────
//
// A 600-row site list assembled by several people will have bad rows in it. The
// tempting behaviour — reject the file, report the first error — makes the user
// fix one typo, re-upload, and discover the next one, six hundred times. So every
// row is evaluated, valid rows are returned ready to write, and invalid rows come
// back with their 1-based spreadsheet line number and what is wrong.
//
// The caller decides whether to import the good rows. It must not decide silently:
// importing 597 of 600 and saying "done" is how a site quietly goes missing from
// the register, and a missing site is a set of records nobody is scoped to see.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldError, ScopeVocabulary, SiteInput } from './site'
import { normalizeEntity, validateSite } from './site'

/**
 * Accepted header spellings per field.
 *
 * Generous on purpose. The reference's own bulk template used "Center Name" while
 * the site registry called it a name, and rejecting a file because someone wrote
 * "Site Name" is a support ticket that teaches nobody anything. Matching is
 * case-insensitive and ignores spaces, underscores and hyphens.
 */
export const SITE_COLUMN_ALIASES: Readonly<Record<keyof ImportableFields, readonly string[]>> = {
  code: ['code', 'sitecode', 'siteid', 'centercode', 'id'],
  name: ['name', 'sitename', 'centername', 'center', 'site'],
  region: ['region', 'zone'],
  entity: ['entity', 'businessunit', 'bu', 'ownership'],
  address: ['address', 'siteaddress', 'location', 'fulladdress'],
  latitude: ['latitude', 'lat'],
  longitude: ['longitude', 'lng', 'long', 'longitute'],
  timeZone: ['timezone', 'tz'],
}

interface ImportableFields {
  code: string
  name: string
  region: string
  entity: string
  address: string
  latitude: string
  longitude: string
  timeZone: string
}

export interface ImportRowError {
  /** 1-based row number as the user sees it in their spreadsheet. */
  readonly row: number
  readonly errors: readonly FieldError[]
}

export interface SiteImportResult {
  readonly sites: readonly SiteInput[]
  readonly errors: readonly ImportRowError[]
  /** Headers present in the file that map to nothing. Reported, not fatal. */
  readonly unmappedColumns: readonly string[]
  /** Required fields with no matching column at all — usually the wrong file. */
  readonly missingColumns: readonly string[]
}

const canonical = (header: string) => header.toLowerCase().replace(/[\s_-]/g, '')

/** Build header → field lookup from whatever the file actually contains. */
export function mapHeaders(headers: readonly string[]): {
  byField: Partial<Record<keyof ImportableFields, string>>
  unmapped: string[]
} {
  const byField: Partial<Record<keyof ImportableFields, string>> = {}
  const unmapped: string[] = []

  for (const header of headers) {
    const key = canonical(header)
    const field = (Object.keys(SITE_COLUMN_ALIASES) as Array<keyof ImportableFields>).find((f) =>
      SITE_COLUMN_ALIASES[f].includes(key),
    )
    // First column wins for a field. A file with both "Name" and "Site Name"
    // would otherwise depend on iteration order for which one is read.
    if (field && byField[field] === undefined) byField[field] = header
    else if (!field) unmapped.push(header)
  }

  return { byField, unmapped }
}

const REQUIRED: ReadonlyArray<keyof ImportableFields> = ['code', 'name', 'region', 'entity', 'address']

const DEFAULT_TIME_ZONE = 'Asia/Kolkata'

export interface ImportOptions {
  /**
   * The file's header row.
   *
   * Pass it explicitly whenever you have it. Derived from the first data row
   * otherwise, which cannot distinguish a file with headers and no data rows from
   * a file with nothing in it at all — and those deserve different answers: the
   * first is "your file has the right shape but no sites in it", the second is
   * "there is nothing here". A CSV reader in header mode knows the headers even
   * when it yields no rows, so it should say so.
   */
  readonly headers?: readonly string[]
  readonly defaultTimeZone?: string
}

export function importSites(
  rows: ReadonlyArray<Readonly<Record<string, string>>>,
  vocab: ScopeVocabulary,
  options: ImportOptions = {},
): SiteImportResult {
  const headers =
    options.headers ?? (rows.length > 0 ? Object.keys(rows[0] as Record<string, string>) : [])

  // Nothing to inspect: no headers were supplied and there are no rows to infer
  // them from. Reporting every required column as "missing" would be technically
  // true and actively misleading — it reads as "your columns are wrong" when the
  // actual problem is an empty file.
  if (headers.length === 0) {
    return { sites: [], errors: [], unmappedColumns: [], missingColumns: [] }
  }

  const { byField, unmapped } = mapHeaders(headers)
  const missing = REQUIRED.filter((f) => byField[f] === undefined)

  // With a required column absent, every row would fail for the same reason.
  // Reporting that once is honest; reporting it 600 times buries it.
  if (missing.length > 0) {
    return { sites: [], errors: [], unmappedColumns: unmapped, missingColumns: missing }
  }

  const sites: SiteInput[] = []
  const errors: ImportRowError[] = []
  const seenCodes = new Map<string, number>()

  rows.forEach((row, index) => {
    // +2: one for the header line, one because spreadsheets count from 1.
    const rowNumber = index + 2
    const read = (field: keyof ImportableFields): string => {
      const header = byField[field]
      return header ? (row[header] ?? '').trim() : ''
    }

    const location = parseLocation(read('latitude'), read('longitude'))

    const candidate: Partial<SiteInput> = {
      code: read('code'),
      name: read('name'),
      region: read('region'),
      entity: normalizeEntity(read('entity'), vocab),
      address: read('address'),
      siteId: read('code'),
      timeZone: read('timeZone') || options.defaultTimeZone || DEFAULT_TIME_ZONE,
      status: 'active',
      schemaVersion: 1,
      ...(location.point ? { location: location.point } : { location: null }),
    }

    const rowErrors: FieldError[] = [...validateSite(candidate, vocab)]
    if (location.error) rowErrors.push(location.error)

    // A duplicate code within one file is worth catching here rather than letting
    // the second row overwrite the first on write — a silent merge of two
    // different sites into one.
    const code = candidate.code as string
    if (code !== '') {
      const previous = seenCodes.get(code)
      if (previous !== undefined) {
        rowErrors.push({
          field: 'code',
          message: `Duplicate site code "${code}" — already used on row ${previous}`,
        })
      } else {
        seenCodes.set(code, rowNumber)
      }
    }

    if (rowErrors.length > 0) errors.push({ row: rowNumber, errors: rowErrors })
    else sites.push(candidate as SiteInput)
  })

  return { sites, errors, unmappedColumns: unmapped, missingColumns: [] }
}

/**
 * Parse a lat/long pair.
 *
 * Both blank means "not located yet", which is legitimate — a site can be
 * registered before someone stands in the car park with a phone. One blank is an
 * error rather than a silent null: a half-entered coordinate is a typo, and
 * dropping it would put an unlocated pin on the map with no explanation.
 */
function parseLocation(
  latRaw: string,
  lngRaw: string,
): { point: { lat: number; lng: number } | null; error: FieldError | null } {
  if (latRaw === '' && lngRaw === '') return { point: null, error: null }

  if (latRaw === '' || lngRaw === '') {
    return {
      point: null,
      error: {
        field: 'location',
        message: 'Latitude and longitude must be given together, or both left blank',
      },
    }
  }

  const lat = Number(latRaw)
  const lng = Number(lngRaw)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return {
      point: null,
      error: { field: 'location', message: 'Latitude and longitude must be numbers' },
    }
  }

  return { point: { lat, lng }, error: null }
}
