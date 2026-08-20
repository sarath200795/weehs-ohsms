import 'server-only'

import type { TerminalGuard } from './workflow'
import { incidentClosureBlockers } from './incidents'

// ─────────────────────────────────────────────────────────────────────────────
// Which modules impose extra conditions on being closed.
//
// A small explicit registry rather than a lookup inside workflow.ts, which would
// have to import every module and make the generic transition machine depend on all
// of them. Here the dependency runs one way: this file knows about the modules, the
// stage machine knows only about the guard signature.
//
// A module absent from this map simply has no closure conditions beyond a legal
// transition, which is the right default — most records are finished when somebody
// says they are.
// ─────────────────────────────────────────────────────────────────────────────

const GUARDS: Readonly<Record<string, TerminalGuard>> = {
  incidents: incidentClosureBlockers,
}

export const terminalGuardFor = (moduleKey: string): TerminalGuard | undefined => GUARDS[moduleKey]
