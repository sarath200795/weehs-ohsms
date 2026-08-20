import {
  AlertTriangle,
  Building2,
  Calendar,
  CalendarClock,
  CheckSquare,
  Clock,
  FileText,
  Hash,
  Layers,
  Lightbulb,
  List,
  ListChecks,
  MapPin,
  Paperclip,
  Tag,
  Type,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { FieldDefinition, FieldType } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// The icon beside a field label.
//
// Carried across from the reference, where every `FieldLabel` takes one. It is not
// decoration: on a form of thirty fields the icons are what let somebody find the date
// row again after scrolling, faster than reading six labels that all begin with "Date".
//
// ── Three levels, most specific first ────────────────────────────────────────
//
//   1. The schema's own `icon` name, when a field author chose one.
//   2. A well-known field KEY — `occurredAt` is a calendar wherever it appears, and
//      making each module re-declare that invites two modules to disagree.
//   3. The field TYPE, so a field that names nothing still gets something sensible
//      rather than leaving a hole in the column where every other row has a glyph.
//
// An unrecognised icon name falls through to the type default rather than rendering
// nothing — a typo in a schema should cost a nicer glyph, not the alignment of the
// whole form.
// ─────────────────────────────────────────────────────────────────────────────

/** Names a schema may use. Kept small on purpose; extend as fields need it. */
const BY_NAME: Record<string, LucideIcon> = {
  AlertTriangle,
  Building2,
  Calendar,
  CalendarClock,
  CheckSquare,
  Clock,
  FileText,
  Hash,
  Layers,
  Lightbulb,
  List,
  ListChecks,
  MapPin,
  Paperclip,
  Tag,
  Type,
  User,
  Users,
}

/** Fields that mean the same thing in every module. */
const BY_KEY: Record<string, LucideIcon> = {
  occurredAt: Calendar,
  reportedAt: Calendar,
  dueDate: CalendarClock,
  siteId: Building2,
  locationDetail: MapPin,
  classification: Tag,
  severity: AlertTriangle,
  hseCategory: Layers,
  narrative: FileText,
  probableCause: Lightbulb,
  immediateAction: ListChecks,
  personName: User,
  personId: User,
  ownerUserId: User,
}

const BY_TYPE: Record<FieldType, LucideIcon> = {
  text: Type,
  textarea: FileText,
  number: Hash,
  select: Tag,
  multiselect: List,
  boolean: CheckSquare,
  date: Calendar,
  site: Building2,
  user: User,
  file: Paperclip,
}

export function iconFor(field: FieldDefinition): LucideIcon {
  if (field.icon && BY_NAME[field.icon]) return BY_NAME[field.icon] as LucideIcon
  return BY_KEY[field.key] ?? BY_TYPE[field.type] ?? Type
}

/** The label row: icon, text, and the required marker. */
export function FieldLabel({
  field,
  htmlFor,
  children,
}: {
  field: FieldDefinition
  htmlFor: string
  children?: React.ReactNode
}) {
  const Icon = iconFor(field)

  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500"
    >
      <Icon size={14} strokeWidth={2} className="shrink-0 text-ink-400" />
      <span>{field.label}</span>
      {field.required && (
        <>
          <span aria-hidden className="text-[var(--color-severity-critical)]">
            *
          </span>
          <span className="sr-only">(required)</span>
        </>
      )}
      {children}
    </label>
  )
}
