import Link from 'next/link'
import {
  BellRing,
  Flame,
  HeartPulse,
  Lock,
  MapPin,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react'
import { DueBadge, DueClock } from '@/components/equipment-due-badge'
import { EquipmentDefectForm, type DefectOption } from '@/components/equipment-defect-form'
import { getPrincipal } from '@/server/session'
import { getEquipment, resolveQrScan, resolveQrTag, todayForAsset } from '@/server/equipment'
import { reportDefectAction } from '../../equipment/actions'
import {
  DEFECT_NOTE_MAX,
  EQUIPMENT_STATUS_LABELS,
  OTHER_DEFECT_CODE,
  canReportEquipmentDefect,
  defectsFor,
  dueState,
  equipmentTarget,
  qrTokenOf,
  type DueState,
  type EquipmentAsset,
  type Principal,
  type PublicQrView,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The scan target: what a phone opens when someone points it at a label.
//
// ── Who can be standing here ─────────────────────────────────────────────────
//
// Anyone. A QR code on a wall is readable by a delivery driver, a customer, or
// somebody casing the building. So this page answers in one of two registers:
//
//   · SIGNED IN, with authority over the asset → the ordinary record, through
//     the ordinary getEquipment path with the ordinary checks, plus the defect
//     form. This is the one that matters operationally: an inspection round is
//     scan, look, log, walk on, and anything that adds a search box between the
//     scan and the form is a round that goes back onto paper.
//
//   · EVERYONE ELSE → the minimal public projection. What the thing is, where in
//     the building it is, whether it currently counts as working cover, and when
//     it is next due. No estate structure, no defect history, no org.
//
// Choosing the anonymous answer over "sign in first" is deliberate, and the
// reasoning is in the QR section of apps/web/src/server/equipment.ts: the refill
// contractor and the agency cleaner are exactly the people a wall label is for,
// and they have a phone and no account. A tag that answers "sign in" to them is a
// tag nobody uses.
//
// The token being unguessable is what makes that safe at scale. One scan is a
// bounded disclosure to somebody already standing in front of the object; a
// GUESSABLE token would turn the same page into a way to walk the whole estate
// from a laptop.
// ─────────────────────────────────────────────────────────────────────────────

const KIND_ICON: Readonly<Record<string, LucideIcon>> = {
  'Fire Extinguisher': Flame,
  AED: HeartPulse,
  'Fire Alarm Device': BellRing,
}

export default async function QrScanPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token: raw } = await params
  // A malformed percent sequence throws rather than returning the raw string, and
  // an uncaught throw here is a 500 for someone holding a phone up to a wall.
  let token: string
  try {
    token = decodeURIComponent(raw)
  } catch {
    token = raw
  }

  const principal = await getPrincipal()

  // The signed-in path is tried FIRST, and it is a full authority check rather
  // than a shortcut: same-org is not the same question as may-read-this-asset.
  // A Site Admin at another site falls through to the public view, which is the
  // correct answer for them — they are still a person standing in front of an
  // extinguisher.
  if (principal) {
    const tag = await resolveQrTag(token)
    if (tag && tag.orgId === principal.orgId) {
      const asset = await getEquipment(principal, tag.serialNo).catch(() => null)
      // The asset decides which token it carries, not the index — the same check
      // resolveQrScan makes. Without it an insider scanning a sticker that has
      // since been replaced would see a live record and conclude the old label
      // still works, while everyone else got "not on the register".
      if (asset && qrTokenOf(asset) === token) {
        return <InsiderView asset={asset} token={token} principal={principal} />
      }
    }
  }

  const view = await resolveQrScan(token)
  if (!view) return <UnknownTag token={token} signedIn={principal !== null} />

  return <PublicView view={view} signedIn={principal !== null} />
}

// ── The signed-in view ───────────────────────────────────────────────────────

async function InsiderView({
  asset,
  token,
  principal,
}: {
  readonly asset: EquipmentAsset
  readonly token: string
  readonly principal: Principal
}) {
  // `dueState` needs the date at the SITE, not at the server: for a site in
  // Asia/Kolkata a refill due today reads as overdue from 18:30 the previous
  // evening in UTC. One site read rather than a scan of the whole register.
  const today = await todayForAsset(principal.orgId, asset)
  const state = dueState(asset, today)
  const canReport = canReportEquipmentDefect(principal, equipmentTarget(asset))

  const options: DefectOption[] = defectsFor(asset.kind).map((definition) => ({
    value: definition.code,
    label: definition.label,
    triggersRefill: definition.triggersRefill,
    requiresNote: definition.code === OTHER_DEFECT_CODE,
  }))

  return (
    <Shell token={token}>
      <AssetHeading
        kind={asset.kind}
        serialNo={asset.serialNo}
        locationDetail={asset.locationDetail}
        statusLabel={EQUIPMENT_STATUS_LABELS[asset.status] ?? asset.status}
        inService={asset.status === 'active'}
        due={state}
        today={today}
      />

      {canReport ? (
        <section className="card mt-6 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <ShieldAlert size={16} className="text-brand-600" />
            Found a fault?
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-600">
            You are signed in and this asset is in your scope, so this logs straight against{' '}
            <span className="font-mono">{asset.serialNo}</span> — no searching, no typing the
            location. Some faults send it for refill and some do not; the option says which.
          </p>
          <div className="mt-4">
            <EquipmentDefectForm
              action={reportDefectAction.bind(null, asset.serialNo)}
              options={options}
              noteMaxLength={DEFECT_NOTE_MAX}
            />
          </div>
        </section>
      ) : (
        <Note>
          You can see this asset but not report against it. Reporting a defect needs edit rights
          at this site.
        </Note>
      )}

      <p className="mt-6 text-center text-sm">
        <Link
          href={`/equipment/${encodeURIComponent(asset.serialNo)}/edit`}
          className="font-semibold text-brand-700 underline decoration-dotted underline-offset-4"
        >
          Open the full record
        </Link>
        <span className="text-ink-500"> — service history, defect log and details.</span>
      </p>
    </Shell>
  )
}

// ── The public view ──────────────────────────────────────────────────────────

function PublicView({
  view,
  signedIn,
}: {
  readonly view: PublicQrView
  readonly signedIn: boolean
}) {
  return (
    <Shell token={view.token}>
      <AssetHeading
        kind={view.kind}
        serialNo={view.serialNo}
        locationDetail={view.locationDetail}
        statusLabel={view.statusLabel}
        inService={view.inService}
        due={view.due}
        today={view.today}
      />

      <section className="card mt-6 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Lock size={16} className="text-ink-500" />
          This is the public view of the tag
        </h2>
        {/* Said plainly, because a page that silently withholds things reads as
            broken. Someone who expected the record now knows why they are not
            seeing it, and what to do about it. */}
        <p className="mt-1 text-xs leading-relaxed text-ink-600">
          Scanning a label shows what the asset is, where it is and when it is next due — and
          nothing else. The service history, the defect log and the site it belongs to need an
          account with access to this equipment.
        </p>
        <p className="mt-4">
          <Link href="/sign-in" className="btn-primary">
            {signedIn ? 'Sign in with an account that covers this site' : 'Sign in'}
          </Link>
        </p>
        {signedIn && (
          <p className="mt-2 text-xs text-ink-500">
            You are signed in, but none of your roles reach this asset.
          </p>
        )}
      </section>

      <Note>
        Found a fault and cannot sign in? Tell the site’s safety officer the number above. It is
        the asset’s identity in the system, so it is enough to find it.
      </Note>
    </Shell>
  )
}

// ── An unknown tag ───────────────────────────────────────────────────────────

/**
 * Not `notFound()`.
 *
 * The default 404 tells someone standing in a stairwell with a phone nothing at
 * all. A worn label, a sticker moved to a different cylinder and a code from a
 * system this is not are three different situations with three different next
 * steps, and only a written page can say so. It also does not distinguish
 * "no such token" from "retired asset" — both answer identically, so the page
 * cannot be used to probe which tokens are live.
 */
function UnknownTag({ token, signedIn }: { readonly token: string; readonly signedIn: boolean }) {
  return (
    <Shell token={token}>
      <div className="card p-6 text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-clay-100 text-ink-500">
          <QrCode size={26} strokeWidth={1.75} />
        </span>
        <h1 className="mt-4 text-lg font-semibold tracking-tight text-ink-900">
          This tag is not on the register
        </h1>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-ink-600">
          Nothing here answers to <span className="font-mono text-xs">{token}</span>. Either the
          label was never issued by this system, or the asset it belonged to has been taken off
          the register.
        </p>
        {signedIn && (
          <p className="mt-4 text-sm">
            <Link
              href="/equipment/qr"
              className="font-semibold text-brand-700 underline decoration-dotted underline-offset-4"
            >
              Adopt this code for an asset
            </Link>
            <span className="text-ink-500">
              {' '}
              — if the sticker is already on something, point it at the right record rather than
              reprinting it.
            </span>
          </p>
        )}
      </div>
    </Shell>
  )
}

// ── Shared presentation ──────────────────────────────────────────────────────

/**
 * The part both views share, so the public and signed-in pages cannot drift into
 * describing the same asset differently.
 */
function AssetHeading({
  kind,
  serialNo,
  locationDetail,
  statusLabel,
  inService,
  due,
  today,
}: {
  readonly kind: string
  readonly serialNo: string
  readonly locationDetail: string
  readonly statusLabel: string
  readonly inService: boolean
  readonly due: DueState
  readonly today: string
}) {
  const Icon = KIND_ICON[kind] ?? QrCode

  return (
    <div className="card p-6">
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-600">
          <Icon size={24} strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{kind}</p>
          {/* The serial is the biggest thing on the page: it is what someone reads
              back down a phone, and it is what they compare against the number
              stamped on the cylinder in front of them. */}
          <h1 className="break-words font-mono text-2xl font-bold tracking-tight text-ink-900">
            {serialNo}
          </h1>
        </div>
      </div>

      {locationDetail && (
        <p className="mt-4 flex items-center gap-2 text-sm text-ink-700">
          <MapPin size={15} className="shrink-0 text-ink-400" />
          {locationDetail}
        </p>
      )}

      {/* Icon AND word AND colour. This line says whether the thing on the wall
          will work in an emergency, so it must survive being read in black and
          white, by a screen reader, or by someone who cannot tell red from amber. */}
      <p
        className={`chip mt-4 ${
          inService ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
        }`}
      >
        {inService ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
        {statusLabel}
      </p>
      {!inService && (
        <p className="mt-2 text-xs leading-relaxed text-red-700">
          This asset is not counted as working emergency cover right now. Use another one.
        </p>
      )}

      <div className="mt-5 border-t border-clay-200 pt-4">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-500">Service due</h2>
        {due.entries.length === 0 ? (
          <p className="mt-2 text-sm text-ink-600">
            <DueBadge level={due.worst} /> No service clock applies to this record.
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            {due.entries.map((entry) => (
              <DueClock key={entry.key} entry={entry} />
            ))}
          </div>
        )}
        <p className="mt-3 text-[11px] text-ink-400">
          Live as of now, judged against {today} — the current date where this asset stands, not
          where the server is.
        </p>
      </div>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="clay-inset mt-6 p-4 text-xs leading-relaxed text-ink-600">{children}</p>
  )
}

/**
 * Narrow and centred, with no application navigation.
 *
 * This page is reached by pointing a camera at a wall, usually one-handed, often
 * by someone who has never seen the rest of the system. A module grid at the top
 * would be noise at best and a set of links that all refuse them at worst.
 */
function Shell({ token, children }: { token: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-md px-4 py-8">
      <p className="mb-4 flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-400">
        <QrCode size={14} />
        WEEHS asset tag
      </p>
      {children}
      <p className="mt-8 text-center font-mono text-[10px] text-ink-300">{token}</p>
    </main>
  )
}
