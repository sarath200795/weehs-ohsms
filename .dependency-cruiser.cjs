/**
 * Mechanical enforcement of the architecture boundaries.
 *
 * Every rule here exists because the reference implementation violated it and
 * paid for it. A boundary that is only written down in a README erodes within a
 * month — the reference's own `src/shared/module-kit/` is proof: it was built to
 * eliminate per-module code and ended up imported by one module out of sixteen,
 * because nothing failed when a module ignored it.
 */
module.exports = {
  forbidden: [
    {
      name: 'no-vendor-sdk-outside-adapters',
      severity: 'error',
      comment:
        'Only packages/adapters-firebase may import a datastore SDK. This is the seam that ' +
        'makes "hostable on another database" a bounded task instead of a rewrite. The ' +
        'reference had no seam at all: firebase/firestore was imported directly by module ' +
        'service layers, pages and components.',
      from: {
        // The adapter and the Functions runtime, plus the web app's two composition
        // roots. Something has to construct the vendor client; confining that to one
        // file per runtime IS the seam. The point of this rule is that no module with
        // business logic in it reaches for a datastore — not that the word "firebase"
        // appears nowhere. Both roots hand back port types (AuthProvider,
        // UserDirectory, Firestore) and are the only files permitted to.
        pathNot: [
          '^packages/adapters-firebase/',
          '^apps/functions/',
          '^apps/web/src/server/firebase\\.ts$',
          '^apps/web/src/lib/firebase-client\\.ts$',
        ],
      },
      to: {
        // ── Matched against the RESOLVED path, not the import specifier ────────
        //
        // The second half of why this rule was inert. Even once node_modules was
        // back in the graph, `^firebase-admin` matched nothing: dependency-cruiser
        // tests `to.path` against `resolved`, which for an external package is
        // `node_modules/firebase-admin/lib/app/index.d.ts`. An anchored package
        // name can never match that string.
        //
        // Anchoring on `node_modules/` is what makes it fire. The trailing group is
        // deliberately not anchored at the end, because subpath imports
        // (`firebase-admin/firestore`) resolve deeper into the package.
        path: ['node_modules/(firebase|firebase-admin|@firebase|@google-cloud)(/|$)'],
      },
    },
    {
      name: 'domain-depends-on-nothing',
      severity: 'error',
      comment:
        'packages/domain is the shared vocabulary — entities, roles, permissions. It must ' +
        'stay free of infrastructure so it can be reasoned about and tested in isolation.',
      from: { path: '^packages/domain/' },
      to: {
        path: ['^packages/(ports|adapters-firebase|crypto|forms|ui)/', '^apps/'],
      },
    },
    {
      name: 'ports-declare-only',
      severity: 'error',
      comment:
        'packages/ports declares interfaces. It may depend on domain vocabulary and nothing else.',
      from: { path: '^packages/ports/' },
      to: {
        path: ['^packages/(adapters-firebase|crypto|forms|ui)/', '^apps/'],
      },
    },
    {
      name: 'no-module-to-module-imports',
      severity: 'error',
      comment:
        'One module must never import another. In the reference, pages/portal/Home.jsx ' +
        'imported ptw/lib/permitStatus and admin/Maintenance.jsx imported ' +
        'loto/services/procedures — so removing a module meant surgery on unrelated ' +
        'features. Cross-module behaviour belongs in the module registry or the Action ' +
        'Tracker, both of which read modules as data.',
      from: { path: '^apps/web/src/modules/([^/]+)/' },
      to: {
        path: '^apps/web/src/modules/([^/]+)/',
        pathNot: '^apps/web/src/modules/$1/',
      },
    },
    {
      name: 'packages-never-import-the-app',
      severity: 'error',
      comment:
        'Shared packages must not reach into apps/. They are the reusable half; depending on a ' +
        'particular app makes them unreusable and creates an import cycle between the two. This ' +
        'rule also makes the `@/*` alias in tsconfig.base.json safe to declare — it exists so ' +
        'dependency-cruiser can resolve the app\'s own imports, not as an invitation.',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-orphans',
      severity: 'warn',
      comment: 'Unreferenced files are usually dead code left behind by a refactor.',
      from: {
        orphan: true,
        pathNot: [
          '\\.d\\.ts$',
          '(^|/)\\.[^/]+\\.(js|cjs|mjs|ts)$',
          '(^|/)(babel|webpack|next|tailwind|postcss|vitest|eslint)\\.config\\.[cm]?[jt]s$',
          '(^|/)index\\.ts$',
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // ── Why node_modules is NOT excluded here ────────────────────────────────
    //
    // It used to be, and that silently disabled the rule this file exists for.
    // `exclude` drops a module from the GRAPH, so an excluded dependency is not
    // merely unfollowed — the edge to it disappears, and no rule targeting a
    // published package can ever match. `depcruise --output-type json` on a file
    // importing firebase-admin reported `"dependencies": []`.
    //
    // `doNotFollow` below is the setting that was actually wanted: keep the edge,
    // do not traverse into the package's own files. Cost is graph size; the
    // benefit is that no-vendor-sdk-outside-adapters can see anything at all.
    //
    // This mattered more than a normal misconfiguration: the seam it guards is the
    // portability requirement, and every claim that it was "enforced by CI" was
    // false for as long as this line read otherwise.
    // Anchored deliberately. An unanchored 'dist' is a substring match against the
    // resolved path, so it also dropped node_modules/firebase/app/dist/index.cjs.js —
    // the client-SDK half of the rule above — for exactly the reason excluding
    // node_modules did. Only workspace build output belongs in this list.
    exclude: {
      path: [
        '(^|/)\\.next/',
        '^(apps|packages)/[^/]+/dist/',
        '(^|/)\\.turbo/',
        '\\.test\\.[jt]sx?$',
      ],
    },
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
}
