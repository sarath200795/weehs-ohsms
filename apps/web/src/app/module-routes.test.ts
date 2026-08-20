import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODULES } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Every built module's tile must lead somewhere that exists.
//
// ── The bug this catches ─────────────────────────────────────────────────────
//
// The home page renders `href={module.href as '/sites'}`. That cast is what lets one
// component render links for sixteen different routes, and it also switches off the
// only check that would notice a wrong one: `typedRoutes` validates route literals, and
// a cast is a promise to the compiler that you already know better.
//
// Two hrefs were singular while their directories were plural — `/committee` against
// `app/committees`, `/audit` against `app/audits`. Both compiled, both built cleanly,
// and both would have 404'd from the one screen every module is reached through. The
// only way to find it was to open the page.
//
// So the registry is checked against the filesystem instead. This is deliberately a
// crude existence check rather than anything clever: the failure mode is a typo, and a
// typo is exactly what a crude check catches.
// ─────────────────────────────────────────────────────────────────────────────

const APP_DIR = join(process.cwd(), 'src', 'app')

/** Does a route segment resolve to a page? Handles static segments only. */
function hasPage(href: string): boolean {
  const segments = href.split('/').filter(Boolean)
  const dir = join(APP_DIR, ...segments)
  return existsSync(join(dir, 'page.tsx')) || existsSync(join(dir, 'page.ts'))
}

describe('module registry routes', () => {
  const built = MODULES.filter((m) => m.built)

  it('has something to check', () => {
    // Guards against the suite passing because a filter silently matched nothing.
    expect(built.length).toBeGreaterThan(10)
  })

  it.each(built.map((m) => [m.key, m.href] as const))(
    '%s → %s resolves to a page',
    (_key, href) => {
      expect(hasPage(href)).toBe(true)
    },
  )

  it('does not advertise a module that has no page yet', () => {
    // The other direction: `built: true` is a claim that a user can reach it. A module
    // whose vertical is only half finished should stay false rather than put a dead
    // tile on the home page.
    const dead = built.filter((m) => !hasPage(m.href)).map((m) => m.key)
    expect(dead).toEqual([])
  })
})
