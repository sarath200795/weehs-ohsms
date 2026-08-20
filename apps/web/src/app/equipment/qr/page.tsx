import Link from 'next/link'
import { headers } from 'next/headers'
import { QrCode } from 'lucide-react'
import { QrPrintSheet, type QrAssetRow } from '@/components/qr-print-sheet'
import { getPrincipal } from '@/server/session'
import { listEquipment } from '@/server/equipment'
import { canUpdateEquipment, equipmentTarget, qrTokenOf } from '@weehs/domain'
import { adoptQrTagAction, issueQrTagsAction } from './actions'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// Print QR asset tags.
//
// ── Why this replaces a floor plan ───────────────────────────────────────────
//
// The alternative for field work is a drawing with numbered pins, which has to be
// redrawn every time an extinguisher moves and is useless the moment somebody is
// holding one and wants to know about THIS one. A tag on the object needs no
// drawing to stay true: scan it and the page says what it is and when it is due.
//
// The data comes from listEquipment, so the register and this page can never
// disagree about which assets exist or which of them the caller may see.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EquipmentQrPage() {
  const principal = await getPrincipal()
  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to print asset tags for the equipment your roles cover."
        />
      </Shell>
    )
  }

  const listing = await listEquipment(principal).catch(() => null)
  if (!listing) {
    return (
      <Shell>
        <Empty
          title="Could not load the register"
          body="The equipment register is unreachable, so there is nothing to print. Try again in a moment."
        />
      </Shell>
    )
  }

  const siteName = new Map(listing.sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))

  const rows: QrAssetRow[] = listing.assets.map((asset) => ({
    serialNo: asset.serialNo,
    kind: asset.kind,
    siteLabel: siteName.get(asset.siteId) ?? asset.siteId,
    locationDetail: asset.locationDetail,
    // The stored token, read through the domain's accessor so "field missing" and
    // "field blank" cannot mean two different things to two callers.
    token: qrTokenOf(asset),
    // Per row rather than once for the page: a Region Admin sees assets they can
    // edit beside ones they cannot, and issuing a tag is a write to the asset.
    canTag: canUpdateEquipment(principal, equipmentTarget(asset), equipmentTarget(asset)),
  }))

  const origin = await requestOrigin()
  const untagged = rows.filter((row) => row.token === null).length

  return (
    <Shell>
      <header className="no-print flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-ink-900">
            <QrCode size={20} aria-hidden className="text-brand-600" />
            Asset tags
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-600">
            {rows.length} {rows.length === 1 ? 'asset' : 'assets'} in reach
            {untagged > 0 ? `, ${untagged} without a tag yet` : ''}. Each label encodes a link, not
            the asset&rsquo;s details — so the sticker stays correct after the next service instead
            of having to be reprinted.
          </p>
        </div>
      </header>

      {origin === '' && (
        <p
          role="alert"
          className="no-print mt-4 rounded-2xl border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          This request carried no host, so a printed code would have nowhere to point. Labels are
          permanent — printing them against a broken address means reprinting the whole run — so
          nothing is rendered until the address is known.
        </p>
      )}

      {rows.length === 0 ? (
        <div className="mt-6">
          <Empty
            title="Nothing on the register"
            body="Add extinguishers, AEDs and fire alarm devices first. Each one gets a tag when it is registered."
          />
        </div>
      ) : (
        origin !== '' && (
          <div className="mt-6">
            <QrPrintSheet
              rows={rows}
              origin={origin}
              issueAction={issueQrTagsAction}
              adoptAction={adoptQrTagAction}
            />
          </div>
        )
      )}
    </Shell>
  )
}

/**
 * The origin printed codes will point at.
 *
 * Taken from the REQUEST rather than from configuration, and that is the whole
 * point: a label is permanent, so it has to carry the address of the deployment it
 * was printed from. Labels run off a staging host then point at staging for the
 * rest of their life — which is a visible mistake at print time and an invisible
 * one if a shared env var decides it.
 *
 * `x-forwarded-*` first, because behind a proxy the raw Host is the internal one.
 * A spoofed Host header can only mislead the person who triggered the print, and
 * they can see the URL under every code before committing paper to it.
 */
async function requestOrigin(): Promise<string> {
  const list = await headers()
  const host = list.get('x-forwarded-host') ?? list.get('host') ?? ''
  if (host === '') return ''
  const forwarded = list.get('x-forwarded-proto')
  const protocol =
    forwarded?.split(',')[0]?.trim() ||
    (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host) ? 'http' : 'https')
  return `${protocol}://${host}`
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="no-print mb-6 text-sm">
        <Link href="/equipment" className="text-ink-500 hover:underline">
          ← Emergency Equipment
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { readonly title: string; readonly body: string }) {
  return (
    <div className="rounded-3xl border-2 border-dashed border-clay-300 p-8 text-center">
      <p className="text-sm font-semibold text-ink-800">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}
