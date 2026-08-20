'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import { commitImportAction, previewImportAction } from '@/app/sites/actions'
import { EMPTY_IMPORT_STATE, type ImportState } from '@/app/sites/form-state'
import {
  AlertTriangle,
  ArrowLeft,
  CircleCheckBig,
  Columns3,
  FileSpreadsheet,
  Search,
  TriangleAlert,
  Upload,
} from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// Bulk site import: upload → preview → confirm.
//
// The preview step exists because a silent partial import is the failure that
// matters. Writing 597 of 600 rows and reporting "done" leaves three sites missing
// from the register — and a missing site is a set of records nobody is scoped to
// see, discovered months later when someone asks why a plant has no incidents.
//
// So nothing is written until the user has seen the count that will be written,
// the count that will be skipped, and the reason for every skipped row.
// ─────────────────────────────────────────────────────────────────────────────

export function SiteImport() {
  const [preview, previewAction, previewing] = useActionState(
    previewImportAction,
    EMPTY_IMPORT_STATE,
  )
  const [commit, commitAction, committing] = useActionState(commitImportAction, EMPTY_IMPORT_STATE)

  // Once a commit has run, its outcome is what matters — showing the stale preview
  // beside it would leave two different "what happened" answers on screen.
  if (commit.stage === 'committed') {
    return <CommitReport state={commit} />
  }

  return (
    <div className="mt-6 space-y-6">
      <form action={previewAction} className="card space-y-4 p-5">
        <div>
          <label htmlFor="file" className="label mb-0">
            CSV file
          </label>
          <p id="file-hint" className="mt-1 text-xs text-ink-600">
            Columns are matched loosely — case, spaces, underscores and hyphens are ignored, so
            “Site Code”, “site_code” and “CODE” all work.
          </p>
          <input
            id="file"
            name="file"
            type="file"
            accept=".csv,text/csv"
            required
            aria-describedby="file-hint"
            /* The file control keeps `input`'s recessed well but its native button is
               painted by the browser, so it gets the brand-soft treatment explicitly
               rather than being left as a grey OS chip on kraft. */
            className="input mt-2 file:mr-3 file:rounded-xl file:border-0 file:bg-brand-50 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-brand-700"
          />
        </div>

        <button type="submit" disabled={previewing} className="btn-ghost">
          <Search size={15} strokeWidth={2} />
          {previewing ? 'Checking…' : 'Check file'}
        </button>
      </form>

      <ColumnReference />

      {preview.message && (
        <div
          role="alert"
          className="clay-inset flex items-start gap-2.5 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>{preview.message}</span>
        </div>
      )}

      {preview.stage === 'previewed' && preview.result && (
        <PreviewReport state={preview} commitAction={commitAction} committing={committing} />
      )}
    </div>
  )
}

function PreviewReport({
  state,
  commitAction,
  committing,
}: {
  state: ImportState
  commitAction: (form: FormData) => void
  committing: boolean
}) {
  const result = state.result!
  const validCount = result.sites.length
  const errorCount = result.errors.length

  // The wrong file entirely — every required column absent. Reported once rather
  // than as one identical error per row, which would bury it.
  if (result.missingColumns.length > 0) {
    return (
      <section className="clay-inset flex items-start gap-2.5 bg-red-50 p-5 text-red-800">
        <TriangleAlert size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
        <div>
          <h2 className="text-sm font-semibold">Required columns are missing</h2>
          <p className="mt-1 text-sm">
            The file has no column matching: <strong>{result.missingColumns.join(', ')}</strong>.
            This usually means a different file was picked.
          </p>
        </div>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <span
            className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-clay-100 text-ink-500"
            aria-hidden
          >
            <FileSpreadsheet size={15} strokeWidth={2} />
          </span>
          Nothing has been written yet
        </h2>
        <dl className="mt-4 grid grid-cols-2 gap-3">
          <div className="clay-inset p-4">
            <dt className="text-xs font-medium text-ink-600">Ready to import</dt>
            <dd className="mt-1 text-2xl font-semibold leading-none text-emerald-700">
              {validCount}
            </dd>
          </div>
          <div className="clay-inset p-4">
            <dt className="text-xs font-medium text-ink-600">Will be skipped</dt>
            <dd
              className={`mt-1 text-2xl font-semibold leading-none ${
                errorCount > 0 ? 'text-orange-700' : 'text-ink-500'
              }`}
            >
              {errorCount}
            </dd>
          </div>
        </dl>

        {result.unmappedColumns.length > 0 && (
          <p className="mt-3 text-xs text-ink-600">
            Ignored columns: {result.unmappedColumns.join(', ')}
          </p>
        )}
      </div>

      {errorCount > 0 && (
        <div className="card overflow-hidden">
          <h3 className="flex items-center gap-2 border-b border-clay-200 px-5 py-3 text-sm font-semibold text-ink-900">
            <AlertTriangle size={15} strokeWidth={2} className="text-orange-600" />
            Rows that will be skipped
          </h3>
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="text-left">
                <tr>
                  <Th>Row</Th>
                  <Th>Problem</Th>
                </tr>
              </thead>
              <tbody>
                {result.errors.map((rowError) => (
                  <tr key={rowError.row} className="border-t border-clay-200">
                    {/* The spreadsheet row number, so the user can go straight to it. */}
                    <td className="px-5 py-2.5 align-top font-mono text-xs text-ink-700">
                      {rowError.row}
                    </td>
                    <td className="px-5 py-2.5 text-ink-800">
                      <ul className="space-y-0.5">
                        {rowError.errors.map((e, i) => (
                          <li key={`${e.field}-${i}`}>
                            <span className="font-mono text-xs text-ink-500">{e.field}</span>{' '}
                            {e.message}
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {validCount > 0 ? (
        <form action={commitAction} className="flex flex-wrap items-center gap-3">
          {/* The parsed rows ride along so confirming needs no re-upload. */}
          <input type="hidden" name="payload" value={state.payload ?? ''} />
          <button type="submit" disabled={committing} className="btn-primary">
            <Upload size={15} strokeWidth={2} />
            {committing
              ? 'Importing…'
              : `Import ${validCount} ${validCount === 1 ? 'site' : 'sites'}`}
          </button>
          {errorCount > 0 && (
            <span className="text-xs text-ink-600">
              The {errorCount} skipped {errorCount === 1 ? 'row' : 'rows'} will not be imported.
              Fix them in the file and upload again.
            </span>
          )}
        </form>
      ) : (
        <p className="text-sm text-ink-600">
          No rows are importable, so there is nothing to confirm.
        </p>
      )}
    </section>
  )
}

function CommitReport({ state }: { state: ImportState }) {
  const clean = state.failures.length === 0
  return (
    <section className="mt-6 space-y-4">
      <div
        role="status"
        className={`clay-inset flex items-start gap-2.5 p-5 ${
          clean ? 'bg-emerald-50 text-emerald-900' : 'bg-orange-50 text-orange-900'
        }`}
      >
        {clean ? (
          <CircleCheckBig size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
        ) : (
          <AlertTriangle size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
        )}
        <div>
          <h2 className="text-sm font-semibold">{state.message}</h2>
          {!clean && (
            <p className="mt-1 text-sm">
              The rows below were rejected at write time — usually a code that already exists, or
              a placement outside your scope.
            </p>
          )}
        </div>
      </div>

      {!clean && (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead className="text-left">
              <tr>
                <Th>Site code</Th>
                <Th>Reason</Th>
              </tr>
            </thead>
            <tbody>
              {state.failures.map((f) => (
                <tr key={f.code} className="border-t border-clay-200">
                  <td className="px-5 py-2.5 font-mono text-xs text-ink-700">{f.code}</td>
                  <td className="px-5 py-2.5 text-ink-800">{f.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Link href="/sites" className="btn-ghost px-3.5 py-2 text-sm">
          <ArrowLeft size={15} strokeWidth={2} />
          Back to the register
        </Link>
        <Link
          href="/sites/import"
          className="text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          Import another file
        </Link>
      </div>
    </section>
  )
}

function ColumnReference() {
  return (
    <details className="clay-inset p-5">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink-900">
        <Columns3 size={15} strokeWidth={2} className="text-ink-500" />
        Accepted columns
      </summary>
      <dl className="mt-3 space-y-2 text-sm">
        {[
          ['Code', 'required — becomes the site’s permanent identifier', 'site code, site id, id'],
          ['Name', 'required', 'site name, center name, center'],
          ['Region', 'required — must match a configured region', 'zone'],
          ['Entity', 'required — 1P / 2P / 3P are still accepted', 'business unit, bu, ownership'],
          ['Address', 'required', 'site address, full address'],
          ['Latitude', 'optional — both or neither', 'lat'],
          ['Longitude', 'optional — both or neither', 'lng, long'],
          ['Timezone', 'optional — defaults to Asia/Kolkata', 'tz'],
        ].map(([name, note, aliases]) => (
          <div key={name}>
            <dt className="font-semibold text-ink-900">
              {name} <span className="font-normal text-ink-600">— {note}</span>
            </dt>
            <dd className="text-xs text-ink-500">also accepts: {aliases}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-5 py-2.5 text-xs font-semibold uppercase tracking-wide text-ink-600">
      {children}
    </th>
  )
}
