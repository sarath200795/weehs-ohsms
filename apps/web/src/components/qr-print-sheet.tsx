'use client'

import { useActionState, useMemo, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { CheckSquare, Printer, QrCode, Search, Square, TagIcon, Wand2 } from 'lucide-react'
import { qrUrlFor } from '@weehs/domain'
import {
  EMPTY_ADOPT_TAG_STATE,
  EMPTY_ISSUE_TAGS_STATE,
  type AdoptTagState,
  type IssueTagsState,
} from '@/app/equipment/qr/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Bulk select and print a sheet of asset labels.
//
// ── Why the sheet is real DOM and not a generated PDF ────────────────────────
//
// The labels are laid out as a printable grid and handed to the browser's own
// print dialog. That gets duplex, paper size, "fit to page" and the label-stock
// margins for free — all of which vary by site and none of which a server-side
// PDF can know. It also means the QR is vector SVG all the way to the printer, so
// a code scanned off a laser print at 3cm is as crisp as the screen.
//
// ── What is deliberately NOT paginated ───────────────────────────────────────
//
// The picker is filtered and searchable; the SHEET is whole. Paging the sheet
// would silently cap a print run at whatever the page size happened to be, and
// nobody would notice until they counted the stickers against the extinguishers.
// ─────────────────────────────────────────────────────────────────────────────

export interface QrAssetRow {
  readonly serialNo: string
  readonly kind: string
  readonly siteLabel: string
  readonly locationDetail: string
  /** Null when no tag has been issued yet — such an asset cannot be labelled. */
  readonly token: string | null
  /** Whether this caller may issue or adopt a tag for it. */
  readonly canTag: boolean
}

export interface QrPrintSheetProps {
  readonly rows: readonly QrAssetRow[]
  /** Absolute origin the printed codes point at. Fixed at print time, forever. */
  readonly origin: string
  readonly issueAction: (prev: IssueTagsState, form: FormData) => Promise<IssueTagsState>
  readonly adoptAction: (prev: AdoptTagState, form: FormData) => Promise<AdoptTagState>
}

/**
 * Print rules, scoped to this page.
 *
 * Kept here rather than in globals.css because they only make sense for this
 * layout, and a global `@media print` block that reflows grids is exactly the kind
 * of rule that surprises an unrelated page a year later.
 *
 * `break-inside: avoid` is the load-bearing line: without it a label straddles the
 * page break and the QR is cut in half, which produces a sticker that will never
 * scan. Everything else is about toner — the clay shadows and kraft background are
 * a screen treatment, and printing them wastes ink and lowers the contrast the
 * scanner needs.
 */
const PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  html, body { background: #fff !important; }
  .no-print { display: none !important; }
  .qr-sheet {
    display: grid !important;
    grid-template-columns: repeat(3, 1fr) !important;
    gap: 4mm !important;
  }
  .qr-label {
    break-inside: avoid;
    page-break-inside: avoid;
    min-height: 48mm;
    background: #fff !important;
    color: #000 !important;
    border: 0.3mm solid #000 !important;
    border-radius: 2mm !important;
    box-shadow: none !important;
  }
  .qr-label * { color: #000 !important; }
}
`

export function QrPrintSheet({ rows, origin, issueAction, adoptAction }: QrPrintSheetProps) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [search, setSearch] = useState('')

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (needle === '') return rows
    return rows.filter((row) =>
      `${row.serialNo} ${row.kind} ${row.siteLabel} ${row.locationDetail}`
        .toLowerCase()
        .includes(needle),
    )
  }, [rows, search])

  const chosen = useMemo(() => rows.filter((row) => selected.has(row.serialNo)), [rows, selected])
  const printable = chosen.filter((row) => row.token !== null)
  // Selected but unlabellable. Surfaced rather than quietly dropped: an asset
  // missing from a print run is an asset that stays unlabelled indefinitely,
  // because nobody counts stickers against a register.
  const untagged = chosen.filter((row) => row.token === null && row.canTag)

  const allShown = matches.length > 0 && matches.every((row) => selected.has(row.serialNo))

  const toggle = (serialNo: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(serialNo)) next.delete(serialNo)
      else next.add(serialNo)
      return next
    })

  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev)
      // Acts on everything the filter matches, not the visible scroll window, so
      // "select all" after a search means what it says.
      for (const row of matches) {
        if (allShown) next.delete(row.serialNo)
        else next.add(row.serialNo)
      }
      return next
    })

  return (
    <>
      <style>{PRINT_CSS}</style>

      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
          />
          <label htmlFor="qr-search" className="sr-only">
            Search assets by serial, type, site or location
          </label>
          <input
            id="qr-search"
            className="input pl-9"
            placeholder="Search serial, type, site or location…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn-primary"
          disabled={printable.length === 0}
          onClick={() => window.print()}
        >
          <Printer size={16} aria-hidden />
          Print {printable.length > 0 ? printable.length : ''}{' '}
          {printable.length === 1 ? 'label' : 'labels'}
        </button>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <aside className="no-print card h-fit p-4 lg:col-span-1">
          <button
            type="button"
            onClick={toggleAll}
            disabled={matches.length === 0}
            className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-sm font-semibold text-ink-800 hover:bg-clay-100 disabled:opacity-40"
          >
            {allShown ? (
              <CheckSquare size={16} aria-hidden className="text-brand-600" />
            ) : (
              <Square size={16} aria-hidden className="text-ink-400" />
            )}
            Select all {matches.length}
            {matches.length !== rows.length ? ` of ${rows.length}` : ''}
          </button>
          <p className="px-2 pb-2 pt-1 text-xs text-ink-500">
            {chosen.length} selected · {printable.length} ready to print
          </p>

          {matches.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-ink-500">Nothing matches that.</p>
          ) : (
            <ul className="max-h-[60vh] space-y-1 overflow-y-auto">
              {matches.map((row) => {
                const on = selected.has(row.serialNo)
                return (
                  <li key={row.serialNo}>
                    <button
                      type="button"
                      onClick={() => toggle(row.serialNo)}
                      aria-pressed={on}
                      className={`flex w-full items-start gap-2 rounded-xl px-2 py-1.5 text-left text-sm transition ${
                        on ? 'bg-brand-50 text-brand-800' : 'hover:bg-clay-100'
                      }`}
                    >
                      {on ? (
                        <CheckSquare size={15} aria-hidden className="mt-0.5 shrink-0 text-brand-600" />
                      ) : (
                        <Square size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-300" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-xs font-semibold">
                          {row.serialNo}
                        </span>
                        <span className="block truncate text-xs text-ink-500">
                          {row.siteLabel}
                          {row.locationDetail ? ` · ${row.locationDetail}` : ''}
                        </span>
                      </span>
                      {row.token === null && (
                        <span className="chip shrink-0 bg-amber-50 text-[10px] text-amber-700">
                          No tag
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        <div className="lg:col-span-2">
          {untagged.length > 0 && (
            <IssueTagsPanel action={issueAction} serials={untagged.map((r) => r.serialNo)} />
          )}

          {printable.length === 0 ? (
            <div className="no-print rounded-3xl border-2 border-dashed border-clay-300 p-10 text-center">
              <QrCode size={26} aria-hidden className="mx-auto text-ink-400" />
              <p className="mt-3 text-sm font-semibold text-ink-800">Nothing to print yet</p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-500">
                Pick assets on the left. Each label carries a code that opens that asset&rsquo;s
                page — the page renders live detail, so a label printed today still tells the
                truth after the next service.
              </p>
            </div>
          ) : (
            <div className="qr-sheet grid grid-cols-2 gap-3 sm:grid-cols-3">
              {printable.map((row) => (
                <LabelCard key={row.serialNo} row={row} origin={origin} />
              ))}
            </div>
          )}
        </div>
      </div>

      <AdoptPanel action={adoptAction} rows={rows} />
    </>
  )
}

/**
 * One printed label.
 *
 * Error correction level H (30% recoverable) rather than the default M. These are
 * stuck on extinguisher bodies in plant rooms and car parks: they get scuffed,
 * greasy and partly peeled, and the difference between H and M is whether a damaged
 * label still scans or someone walks back to the office to look the serial up.
 *
 * The serial is printed in full underneath. A QR that will not scan is not a dead
 * end if the number is readable, and the number is what the asset is called in
 * every conversation about it.
 */
function LabelCard({ row, origin }: { readonly row: QrAssetRow; readonly origin: string }) {
  const token = row.token
  if (token === null) return null

  return (
    <div className="qr-label card flex flex-col items-center p-3 text-center">
      <p className="text-[10px] font-bold uppercase tracking-wider text-brand-700">{row.kind}</p>
      <QRCodeSVG
        value={qrUrlFor(origin, token)}
        size={132}
        level="H"
        marginSize={2}
        // Explicit pure black on pure white, not theme tokens: the kraft palette is
        // a screen treatment, and a scanner needs maximum contrast on paper.
        fgColor="#000000"
        bgColor="#ffffff"
        className="mt-2 h-auto w-full max-w-[34mm]"
      />
      <p className="mt-2 break-all font-mono text-xs font-bold text-ink-900">{row.serialNo}</p>
      {row.locationDetail && (
        <p className="text-[10px] leading-tight text-ink-600">{row.locationDetail}</p>
      )}
      <p className="truncate text-[10px] leading-tight text-ink-500">{row.siteLabel}</p>
    </div>
  )
}

/** Backfill for assets registered before tags existed, or whose mint failed. */
function IssueTagsPanel({
  action,
  serials,
}: {
  readonly action: (prev: IssueTagsState, form: FormData) => Promise<IssueTagsState>
  readonly serials: readonly string[]
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_ISSUE_TAGS_STATE)

  return (
    <form action={formAction} className="no-print clay-inset mb-5 p-4">
      {serials.map((serialNo) => (
        <input key={serialNo} type="hidden" name="serialNo" value={serialNo} />
      ))}
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <TagIcon size={15} aria-hidden className="text-amber-600" />
        {serials.length} selected {serials.length === 1 ? 'asset has' : 'assets have'} no tag yet
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-ink-600">
        New assets are tagged when they are registered. These predate that, so they have nothing
        to print. Issuing a tag is safe to repeat — an asset that already has one keeps it, so
        this can never put two codes on one extinguisher.
      </p>
      {state.message && (
        <p
          role={state.ok ? 'status' : 'alert'}
          className="mt-3 rounded-xl border border-clay-300 bg-clay-surface p-2 text-xs text-ink-700"
        >
          {state.message}
          {state.failed.length > 0 && (
            <span className="mt-1 block font-mono text-[10px]">{state.failed.join(', ')}</span>
          )}
        </p>
      )}
      <button type="submit" disabled={pending} className="btn-soft mt-3">
        <Wand2 size={15} aria-hidden />
        {pending ? 'Issuing…' : `Issue ${serials.length} ${serials.length === 1 ? 'tag' : 'tags'}`}
      </button>
    </form>
  )
}

/**
 * Adopt a label the organisation had already printed.
 *
 * Sites arrive with stickers on every extinguisher, and reprinting eight hundred
 * of them is not a migration anyone accepts. Pointing the existing code at the
 * right record costs one paste and no ladder.
 */
function AdoptPanel({
  action,
  rows,
}: {
  readonly action: (prev: AdoptTagState, form: FormData) => Promise<AdoptTagState>
  readonly rows: readonly QrAssetRow[]
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_ADOPT_TAG_STATE)
  const taggable = rows.filter((row) => row.canTag)
  const errorFor = (field: string) => state.fieldErrors.find((e) => e.field === field)?.message

  if (taggable.length === 0) return null

  return (
    <section className="no-print card mt-8 p-5">
      <h2 className="text-sm font-semibold text-ink-900">Already have labels on the assets?</h2>
      <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-600">
        Paste what an existing sticker scans to — the whole URL, or just the code printed under
        it — and that code will resolve to this asset from now on. Nothing needs reprinting.
      </p>

      <form action={formAction} className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div>
          <label htmlFor="adopt-serial" className="label">
            Asset
          </label>
          <select id="adopt-serial" name="serialNo" className="input" defaultValue="">
            <option value="">Choose an asset…</option>
            {taggable.map((row) => (
              <option key={row.serialNo} value={row.serialNo}>
                {row.serialNo} — {row.siteLabel}
              </option>
            ))}
          </select>
          {errorFor('serialNo') && (
            <p className="mt-1 text-xs text-red-700">{errorFor('serialNo')}</p>
          )}
        </div>

        <div>
          <label htmlFor="adopt-value" className="label">
            Existing code or URL
          </label>
          <input
            id="adopt-value"
            name="qrValue"
            className="input"
            placeholder="https://old-system.example.com/qr/AB12CD"
            aria-invalid={errorFor('qrValue') ? true : undefined}
          />
          {errorFor('qrValue') && (
            <p className="mt-1 text-xs text-red-700">{errorFor('qrValue')}</p>
          )}
        </div>

        <div className="flex items-end">
          <button type="submit" disabled={pending} className="btn-ghost w-full sm:w-auto">
            {pending ? 'Adopting…' : 'Adopt'}
          </button>
        </div>
      </form>

      {state.message && (
        <p
          role={state.ok ? 'status' : 'alert'}
          className="mt-3 text-xs leading-relaxed text-ink-700"
        >
          {state.message}
        </p>
      )}
    </section>
  )
}
