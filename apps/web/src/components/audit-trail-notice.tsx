import { AUDIT_LIMITATION_MESSAGES, type AuditCoverage } from '@weehs/domain'
import { CircleCheckBig, TriangleAlert } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// What this page is not showing.
//
// The most important element on the screen, and the one a viewer usually does
// not have. Every other list in this platform that hides a row costs somebody a
// scroll; this one is the record an organisation reaches for when it has to
// demonstrate what happened, and a page that is missing entries without saying
// so will be quoted as though it were the whole trail.
//
// So the banner is rendered ABOVE the list rather than below it, it is rendered
// whenever anything at all was cut — including a scoped read that returned three
// entries and looks perfectly complete — and the complete case is stated
// explicitly rather than left blank. "Nothing was omitted" is a claim worth
// making out loud; silence would have to be interpreted, and it would be
// interpreted generously.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditTrailNoticeProps {
  readonly coverage: AuditCoverage
}

export function AuditTrailNotice({ coverage }: AuditTrailNoticeProps) {
  if (coverage.complete) {
    return (
      <p className="clay-inset mt-6 flex items-start gap-2.5 bg-emerald-50 p-4 text-sm text-emerald-900">
        <CircleCheckBig size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
        <span>
          This is the complete trail for everything you may see — nothing was left out by a
          limit, a filter or a scope.
        </span>
      </p>
    )
  }

  return (
    <section
      role="note"
      aria-label="What this page is not showing"
      /* Amber, not the neutral clay of the complete case. This is the one element on
         the screen a reader must not skim past, so it is the one element that is not
         the same colour as everything around it. */
      className="clay-inset mt-6 flex items-start gap-2.5 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <TriangleAlert size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
      <div>
        <p className="font-semibold">This is not the whole trail.</p>
        <ul className="mt-2 space-y-1">
          {coverage.limitations.map((limitation) => (
            <li key={limitation}>{AUDIT_LIMITATION_MESSAGES[limitation]}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}
