'use client'

// ─────────────────────────────────────────────────────────────────────────────
// Site pins on Google Maps, with a table fallback.
//
// ── Why the fallback is the important half of this component ──────────────────
//
// The map has four distinct ways of not working, and they are not
// interchangeable — a user who cannot see their sites needs to know WHICH:
//
//   1. No API key configured        → deployment/config problem
//   2. Script blocked or key rejected → referrer restriction, quota, ad-blocker,
//                                      offline
//   3. Key fine, but no site has coordinates → a data problem the user can fix
//   4. Sites exist but all outside the viewport → handled by fitting bounds
//
// A single "map unavailable" message for all of these sends someone to check
// their API key when the real answer is that nobody has geocoded the sites yet.
// So each is reported distinctly, and in every case the site list still renders
// as a table. The register stays usable when the map does not — which matters
// because a site list is operational data, not a visualisation.
// ─────────────────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from 'react'
import type { Site } from '@weehs/domain'
import { Info, MapPin, TriangleAlert } from 'lucide-react'

/**
 * Only the SCRIPT's outcome is state.
 *
 * An earlier version also kept `no-key` and `no-coordinates` here and set them
 * from an effect — which was wrong in a way that only appeared when the fallback
 * was actually exercised: effects do not run during server rendering, so the
 * server-sent HTML contained neither a map nor an explanation for its absence.
 * A user with slow or blocked JavaScript saw a blank space and no reason for it.
 *
 * Whether there is a key, and whether any site has coordinates, are both known at
 * render time from props. Deriving them means the explanation is in the first byte
 * of HTML, before any JavaScript runs.
 */
type ScriptState = 'loading' | 'ready' | 'failed'

const SCRIPT_ID = 'google-maps-js'

/** Centre of India — used only when no site has coordinates to fit to. */
const FALLBACK_CENTER = { lat: 22.5937, lng: 78.9629 }
const FALLBACK_ZOOM = 4

/**
 * Load the Maps JS API exactly once per page.
 *
 * Resolves against an existing script rather than injecting a second one: React
 * StrictMode mounts effects twice in development, and two script tags produce a
 * duplicate-loader console error and occasionally a half-initialised `google`
 * global that is harder to diagnose than a clean failure.
 */
function loadMapsScript(apiKey: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('server'))

  const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null
  if (existing) {
    if (window.google?.maps) return Promise.resolve()
    return new Promise((resolve, reject) => {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('maps script failed')), {
        once: true,
      })
    })
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.id = SCRIPT_ID
    script.async = true
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}` +
      `&libraries=marker&loading=async&v=weekly`
    script.addEventListener('load', () => resolve(), { once: true })
    script.addEventListener('error', () => reject(new Error('maps script failed')), { once: true })
    document.head.appendChild(script)
  })
}

export interface SiteMapProps {
  readonly sites: readonly Site[]
  readonly apiKey: string | undefined
}

export function SiteMap({ sites, apiKey }: SiteMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [scriptState, setScriptState] = useState<ScriptState>('loading')

  const located = sites.filter(
    (s): s is Site & { location: { lat: number; lng: number } } => s.location !== null,
  )

  // Derived, not state — so the reason a map is absent is server-rendered.
  const hasKey = Boolean(apiKey)
  const hasPins = located.length > 0
  const showMap = hasKey && hasPins

  useEffect(() => {
    // Nothing to load in either case: no key means no map is possible, and no
    // coordinates means an empty one. Don't spend a script load or an API call.
    if (!apiKey || located.length === 0) return

    let cancelled = false
    setScriptState('loading')

    loadMapsScript(apiKey)
      .then(() => {
        if (cancelled || !containerRef.current || !window.google?.maps) return

        const map = new window.google.maps.Map(containerRef.current, {
          center: FALLBACK_CENTER,
          zoom: FALLBACK_ZOOM,
          mapTypeControl: false,
          streetViewControl: false,
          // A stable id is required for advanced markers; without one the API
          // falls back to legacy markers and logs a warning on every render.
          mapId: 'WEEHS_SITES',
        })

        const bounds = new window.google.maps.LatLngBounds()
        const info = new window.google.maps.InfoWindow()

        for (const site of located) {
          const marker = new window.google.maps.Marker({
            position: site.location,
            map,
            title: `${site.code} — ${site.name}`,
          })
          bounds.extend(site.location)

          marker.addListener('click', () => {
            // textContent, not innerHTML: a site name is user-entered data and an
            // InfoWindow renders HTML. Escaping by construction rather than by
            // remembering to sanitise.
            const node = document.createElement('div')
            const strong = document.createElement('strong')
            strong.textContent = `${site.code} — ${site.name}`
            const meta = document.createElement('div')
            meta.textContent = `${site.region} · ${site.entity}`
            const addr = document.createElement('div')
            addr.textContent = site.address
            node.append(strong, meta, addr)
            info.setContent(node)
            info.open({ map, anchor: marker })
          })
        }

        // Fit to the pins so a single site does not sit at zoom 4 in the ocean,
        // and a national estate is not cropped. Case 4.
        if (located.length === 1) {
          map.setCenter(located[0]!.location)
          map.setZoom(14)
        } else {
          map.fitBounds(bounds, 48)
        }

        if (!cancelled) setScriptState('ready')
      })
      .catch(() => {
        if (!cancelled) setScriptState('failed')
      })

    return () => {
      cancelled = true
    }
    // `located` is derived from `sites`; depending on it directly would re-run the
    // effect on every render because filter() returns a new array each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, sites])

  const unlocated = sites.length - located.length

  return (
    <div className="space-y-3">
      {/* Config problem. Server-rendered, because it is knowable without JS. */}
      {!hasKey && (
        <Notice tone="info" title="Map not configured">
          No <code>NEXT_PUBLIC_GOOGLE_MAPS_API_KEY</code> is set, so pins cannot be drawn. The
          site register below is unaffected.
        </Notice>
      )}

      {/* Data problem, not a config one — distinguished so nobody goes hunting
          for a broken API key when the sites simply have not been geocoded. */}
      {hasKey && !hasPins && sites.length > 0 && (
        <Notice tone="info" title="No sites have coordinates yet">
          {sites.length} {sites.length === 1 ? 'site is' : 'sites are'} registered but none has a
          latitude and longitude, so there is nothing to plot. Add coordinates on a site, or include
          them in a bulk import.
        </Notice>
      )}

      {/* Only knowable after the script has been attempted. */}
      {showMap && scriptState === 'failed' && (
        <Notice tone="warn" title="Map could not load">
          The Maps API did not respond. Common causes: the key is restricted to different HTTP
          referrers, the daily quota is exhausted, or the request was blocked by the browser. The
          site register below is unaffected.
        </Notice>
      )}

      {showMap && scriptState !== 'failed' && (
        <div
          ref={containerRef}
          role="region"
          aria-label="Map of sites"
          /* `clay` sets rounded-3xl and the raised pair; overflow-hidden clips the
             Google tiles to that radius so the map sits in the panel rather than on
             top of it. */
          className="clay h-[420px] w-full overflow-hidden"
        >
          {scriptState === 'loading' && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-ink-600">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
                <MapPin size={22} strokeWidth={1.75} />
              </span>
              Loading map…
            </div>
          )}
        </div>
      )}

      {hasPins && unlocated > 0 && (
        <p className="text-xs text-ink-600">
          {unlocated} of {sites.length} sites have no coordinates and are not shown on the map.
        </p>
      )}
    </div>
  )
}

/**
 * A reason the map is not what you are looking at.
 *
 * `warn` is amber and `info` is neutral clay, because the four failure modes are not
 * equally actionable — a missing API key is a deployment fact, a rejected script is
 * something that just went wrong. Colouring them the same would flatten a distinction
 * the whole component exists to make.
 */
function Notice({
  tone,
  title,
  children,
}: {
  tone: 'info' | 'warn'
  title: string
  children: React.ReactNode
}) {
  const warn = tone === 'warn'
  const Icon = warn ? TriangleAlert : Info
  return (
    <div
      className={`clay-inset flex items-start gap-2.5 p-4 ${
        warn ? 'bg-amber-50 text-amber-900' : 'text-ink-800'
      }`}
    >
      <Icon
        size={16}
        strokeWidth={2}
        className={`mt-0.5 shrink-0 ${warn ? '' : 'text-ink-500'}`}
      />
      <div>
        <p className="text-sm font-semibold">{title}</p>
        <p className={`mt-1 text-sm ${warn ? '' : 'text-ink-600'}`}>{children}</p>
      </div>
    </div>
  )
}
