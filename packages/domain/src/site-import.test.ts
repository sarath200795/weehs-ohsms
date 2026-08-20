import { describe, expect, it } from 'vitest'
import { DEFAULT_SCOPE_VOCABULARY as VOCAB } from './site'
import { importSites, mapHeaders } from './site-import'

const row = (over: Record<string, string> = {}) => ({
  Code: 'BLR-001',
  Name: 'Koramangala',
  Region: 'North',
  Entity: 'COCO',
  Address: '80 Feet Road',
  Latitude: '12.9352',
  Longitude: '77.6245',
  ...over,
})

describe('header mapping is forgiving', () => {
  // The reference's own bulk template said "Center Name" while the site registry
  // called it a name. Rejecting a file over that is a support ticket that teaches
  // nobody anything.
  it('matches regardless of case, spaces, underscores and hyphens', () => {
    const { byField } = mapHeaders(['SITE CODE', 'center_name', 'Region', 'entity', 'ADDRESS'])
    expect(byField.code).toBe('SITE CODE')
    expect(byField.name).toBe('center_name')
    expect(byField.region).toBe('Region')
    expect(byField.entity).toBe('entity')
    expect(byField.address).toBe('ADDRESS')
  })

  it('accepts the common longitude misspelling', () => {
    // "Longitute" appears in real exports often enough to be worth accepting.
    expect(mapHeaders(['Longitute']).byField.longitude).toBe('Longitute')
    expect(mapHeaders(['long']).byField.longitude).toBe('long')
    expect(mapHeaders(['lng']).byField.longitude).toBe('lng')
  })

  it('reports columns it does not understand without failing', () => {
    const { unmapped } = mapHeaders(['Code', 'Name', 'Region', 'Entity', 'Address', 'Manager Phone'])
    expect(unmapped).toEqual(['Manager Phone'])
  })

  it('takes the first column that maps to a field', () => {
    // With both present, iteration order must not decide which is read.
    const { byField } = mapHeaders(['Name', 'Center Name'])
    expect(byField.name).toBe('Name')
  })
})

describe('missing required columns are reported once, not per row', () => {
  it('reports the missing columns and imports nothing', () => {
    const rows = Array.from({ length: 50 }, () => ({ Code: 'X', Name: 'Y' }))
    const result = importSites(rows, VOCAB)
    expect(result.missingColumns).toEqual(['region', 'entity', 'address'])
    expect(result.sites).toEqual([])
    // 50 identical row errors would bury the actual problem.
    expect(result.errors).toEqual([])
  })
})

describe('partial success', () => {
  // A 600-row list assembled by several people will have bad rows. Rejecting the
  // file makes the user fix one typo and re-upload, six hundred times.
  it('imports the good rows and reports the bad ones', () => {
    const result = importSites(
      [
        row({ Code: 'A-1' }),
        row({ Code: 'A-2', Region: 'Northern' }),
        row({ Code: 'A-3' }),
      ],
      VOCAB,
    )
    expect(result.sites.map((s) => s.code)).toEqual(['A-1', 'A-3'])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.errors[0]?.field).toBe('region')
  })

  it('reports the spreadsheet row number the user sees', () => {
    // Row 1 is the header, so the first data row is 2.
    const result = importSites([row({ Code: 'A-1' }), row({ Code: '' })], VOCAB)
    expect(result.errors[0]?.row).toBe(3)
  })
})

describe('legacy entity labels', () => {
  it('normalises 1P/2P/3P on the way in', () => {
    const result = importSites(
      [row({ Code: 'A', Entity: '1P' }), row({ Code: 'B', Entity: '2P' }), row({ Code: 'C', Entity: '3P' })],
      VOCAB,
    )
    expect(result.errors).toEqual([])
    expect(result.sites.map((s) => s.entity)).toEqual(['COCO', 'FOFO', 'Marketplace'])
  })

  it('reports an unknown label rather than substituting a default', () => {
    const result = importSites([row({ Entity: '9P' })], VOCAB)
    expect(result.sites).toEqual([])
    expect(result.errors[0]?.errors[0]?.field).toBe('entity')
  })
})

describe('duplicate codes within one file', () => {
  it('rejects the second occurrence and names the first row', () => {
    // Letting this through would silently merge two different sites on write.
    const result = importSites([row({ Code: 'DUP' }), row({ Code: 'DUP', Name: 'Other' })], VOCAB)
    expect(result.sites.map((s) => s.name)).toEqual(['Koramangala'])
    expect(result.errors[0]?.row).toBe(3)
    expect(result.errors[0]?.errors[0]?.message).toMatch(/already used on row 2/)
  })
})

describe('coordinates', () => {
  it('parses a pair', () => {
    const [site] = importSites([row()], VOCAB).sites
    expect(site?.location).toEqual({ lat: 12.9352, lng: 77.6245 })
  })

  it('accepts both blank as not-yet-located', () => {
    const result = importSites([row({ Latitude: '', Longitude: '' })], VOCAB)
    expect(result.errors).toEqual([])
    expect(result.sites[0]?.location).toBeNull()
  })

  it('rejects half a coordinate rather than dropping it', () => {
    // A half-entered pair is a typo. Silently nulling it puts an unlocated site on
    // the register with no explanation of why.
    const result = importSites([row({ Longitude: '' })], VOCAB)
    expect(result.errors[0]?.errors[0]?.field).toBe('location')
  })

  it('rejects non-numeric coordinates', () => {
    // Number('') is 0, so a blank must not reach Number() as a valid value.
    const result = importSites([row({ Latitude: 'twelve' })], VOCAB)
    expect(result.errors[0]?.errors[0]?.message).toMatch(/must be numbers/)
  })

  it('rejects out-of-range coordinates', () => {
    const result = importSites([row({ Latitude: '999' })], VOCAB)
    expect(result.errors[0]?.errors.some((e) => e.field === 'location')).toBe(true)
  })
})

describe('defaults', () => {
  it('defaults the timezone and marks sites active', () => {
    const [site] = importSites([row()], VOCAB).sites
    expect(site?.timeZone).toBe('Asia/Kolkata')
    expect(site?.status).toBe('active')
  })

  it('honours a provided timezone column', () => {
    const [site] = importSites([row({ Timezone: 'Asia/Dubai' })], VOCAB).sites
    expect(site?.timeZone).toBe('Asia/Dubai')
  })

  it('honours an overridden default', () => {
    const [site] = importSites([row()], VOCAB, { defaultTimeZone: 'UTC' }).sites
    expect(site?.timeZone).toBe('UTC')
  })

  it('sets siteId to the site’s own code so scope checks work uniformly', () => {
    const [site] = importSites([row({ Code: 'BLR-009' })], VOCAB).sites
    expect(site?.siteId).toBe('BLR-009')
  })
})

describe('edge cases', () => {
  it('handles a wholly empty file without inventing column errors', () => {
    // Reporting every required column as missing would read as "your columns are
    // wrong" when the actual problem is that there is nothing in the file.
    const result = importSites([], VOCAB)
    expect(result.sites).toEqual([])
    expect(result.errors).toEqual([])
    expect(result.missingColumns).toEqual([])
  })

  it('distinguishes a headers-only file from an empty one', () => {
    // A CSV reader in header mode knows the headers even when it yields no rows,
    // so the two cases can and should give different answers.
    const good = importSites([], VOCAB, {
      headers: ['Code', 'Name', 'Region', 'Entity', 'Address'],
    })
    expect(good.missingColumns).toEqual([])
    expect(good.sites).toEqual([])

    const wrongShape = importSites([], VOCAB, { headers: ['Code', 'Name'] })
    expect(wrongShape.missingColumns).toEqual(['region', 'entity', 'address'])
  })

  it('prefers explicit headers over those inferred from the first row', () => {
    const result = importSites([row()], VOCAB, {
      headers: ['Code', 'Name', 'Region', 'Entity', 'Address', 'Latitude', 'Longitude'],
    })
    expect(result.errors).toEqual([])
    expect(result.sites).toHaveLength(1)
  })

  it('trims surrounding whitespace on every field', () => {
    const [site] = importSites([row({ Code: '  A-1  ', Region: ' North ' })], VOCAB).sites
    expect(site?.code).toBe('A-1')
    expect(site?.region).toBe('North')
  })

  it('collects several errors for one row', () => {
    const result = importSites([row({ Region: 'Nope', Entity: 'Nope', Latitude: 'x' })], VOCAB)
    expect(result.errors[0]?.errors.length).toBeGreaterThanOrEqual(3)
  })
})
