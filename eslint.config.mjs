// ─────────────────────────────────────────────────────────────────────────────
// ESLint — flat config, one pass over the whole monorepo.
//
// ── Why the rule list is short ───────────────────────────────────────────────
//
// The reference implementation had a lint step that emitted four figures of
// warnings, so nobody read the output and nobody noticed when a real one
// appeared. A lint run is only useful if its exit code means something, so
// everything here is an `error` except one rule whose suggested fix is
// sometimes wrong (react-hooks/exhaustive-deps, see below).
//
// The bar for adding a rule: it must catch a class of bug this codebase has
// actually hit or can plausibly hit, and it must not fire on correct code. Rules
// that only express taste are not here — Prettier owns formatting (`.prettierrc`,
// `npm run format:check`) and tsconfig.base.json owns type strictness. Anything
// the compiler already rejects is not repeated here; see the omissions at the
// bottom of this file, which are as deliberate as the inclusions.
//
// ── Why one root pass instead of `turbo run lint` ─────────────────────────────
//
// The type-aware rules need a TypeScript program. Building one program for the
// repo is cheaper than building one per workspace, and a single pass also covers
// the workspaces that have no `lint` script of their own, so a new package is
// linted the day it is created rather than the day someone remembers to add the
// script. The `lint` task still exists in turbo.json for per-workspace runs.
// ─────────────────────────────────────────────────────────────────────────────

import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

/**
 * Every datastore SDK entry point, as one anchored regex.
 *
 * A `group` of glob patterns is the obvious spelling and the wrong one: ESLint
 * matches those with gitignore semantics, where a pattern without a slash matches
 * any path segment — so plain `firebase` also flags `./firebase` and
 * `@/server/firebase`, which are this app's own modules and the very indirection
 * the boundary asks for. Anchoring at the start of the specifier is the whole
 * point, so the rule says so directly.
 */
const VENDOR_SDK_REGEX = '^(firebase|firebase-admin)(/|$)|^@(firebase|google-cloud)/'

/** The two places allowed to touch a datastore SDK, same exemptions as dependency-cruiser. */
const ADAPTER_PATHS = ['packages/adapters-firebase/**', 'apps/functions/**']

// The web app's two composition roots — one per runtime. Kept separate from
// ADAPTER_PATHS because the justification differs: the adapter exists to wrap the
// SDK, whereas these two exist to construct it once and hand back port types, so
// nothing else in apps/web ever imports it. Mirrors `from.pathNot` in
// .dependency-cruiser.cjs; the two lists must stay in step or one tool will
// contradict the other.
const COMPOSITION_ROOTS = [
  'apps/web/src/server/firebase.ts',
  'apps/web/src/lib/firebase-client.ts',
]

export default tseslint.config(
  {
    // Generated, vendored or compiled output. `firestore.rules` and friends are not
    // JS at all; `.next/` is rewritten constantly and would make every run differ.
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/dist/**',
      '**/out/**',
      '**/coverage/**',
      '**/next-env.d.ts',
    ],
  },

  // ── Type-aware core ─────────────────────────────────────────────────────────
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // `projectService` finds the tsconfig.json that owns each file instead of
        // us maintaining a second list of projects that drifts from the first.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      // Async correctness. This is the reason type-aware linting is worth its cost
      // here: almost every operation in this system is a promise (Firestore reads,
      // session verification, crypto), and a dropped one does not throw — it
      // returns early with a half-written result and a green test.
      //
      // A floating promise in a route handler means the response is sent before the
      // write lands. In a `'use server'` action it means the redirect fires while
      // the document is still unwritten. Neither shows up as a failure anywhere.
      '@typescript-eslint/no-floating-promises': 'error',

      // The same bug from the other side: an async function passed where a
      // void-returning one is expected. Nothing awaits it, so its rejection becomes
      // an unhandled rejection and the user sees a form that silently did nothing.
      // `onSubmit={async () => …}` is the common shape; the fix is to keep the
      // handler sync and mark the call `void`, or to catch inside it.
      '@typescript-eslint/no-misused-promises': 'error',

      // Cheap, and has no false positives: `await` on a non-thenable means someone
      // dropped the call parentheses, or a function stopped being async and its
      // callers were not revisited.
      '@typescript-eslint/await-thenable': 'error',

      // `==` against anything but null is a coercion nobody intended. Cheap to obey
      // and it removes a whole category of "why is '0' truthy here" questions.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  // ── The architecture boundary, restated where it is seen soonest ─────────────
  {
    // dependency-cruiser states the same boundary (`no-vendor-sdk-outside-adapters`)
    // and is the better tool for it, because it sees transitive edges that ESLint,
    // which only ever looks at one file, cannot. This rule was added for latency
    // rather than coverage: depcruise runs in `npm run verify` and in CI, minutes
    // or hours after the import was written, while ESLint underlines the specifier
    // in the editor as it is typed — the moment the decision is still cheap.
    //
    // As it turns out, coverage too. At the time of writing `npm run arch` reports
    // "no dependency violations found" while apps/web imports firebase-admin and
    // firebase directly in eight places, which this rule flags. The reason is in
    // .dependency-cruiser.cjs: `options.exclude.path` lists `node_modules`, which
    // drops external modules from the graph entirely, so no rule whose `to` is a
    // published package can ever match — `doNotFollow` is the setting that means
    // "keep the edge, don't traverse into it". That file is not this file's to fix,
    // but the two rules should agree, so: when depcruise starts reporting those
    // eight, that is the fix landing, not a regression.
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: VENDOR_SDK_REGEX,
              message:
                'Only packages/adapters-firebase may import a datastore SDK. Go through a port ' +
                '(packages/ports) so that "hostable on another database" stays a bounded task. ' +
                'See no-vendor-sdk-outside-adapters in .dependency-cruiser.cjs.',
            },
          ],
        },
      ],
    },
  },
  {
    // The adapter exists to import the SDK, and apps/functions runs inside Google's
    // own runtime where firebase-admin is the platform, not a dependency choice.
    files: ADAPTER_PATHS,
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // See COMPOSITION_ROOTS above.
    files: COMPOSITION_ROOTS,
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // Tests are outside the boundary for the same reason dependency-cruiser puts
    // them there (`npm run arch` cruises only packages/ and apps/, and excludes
    // `*.test.*`): tests/rules exercises the security rules through
    // @firebase/rules-unit-testing, and tests/integration exists to prove the
    // adapter's SDK wiring works. Forbidding the SDK in the suites that test the
    // SDK would only teach people to write disable comments.
    files: ['tests/**', '**/*.test.ts', '**/*.test.tsx'],
    rules: { 'no-restricted-imports': 'off' },
  },

  // ── Client components ───────────────────────────────────────────────────────
  {
    // Applied to `.ts` as well as `.tsx`: a custom hook extracted into a plain
    // module is exactly where a conditional `useState` hides, and it is the file
    // least likely to be re-read.
    files: ['apps/web/src/**/*.ts', 'apps/web/src/**/*.tsx', 'packages/ui/**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // Not a style rule. Hooks called conditionally corrupt React's internal hook
      // order, and the symptom is state belonging to the wrong component several
      // renders later — a bug that never reproduces on the machine that reports it.
      'react-hooks/rules-of-hooks': 'error',

      // The one warning in this config. A missing dependency is usually a stale
      // closure bug, so it is worth surfacing; but the rule's suggested fix is
      // sometimes wrong (adding a dependency that should have been a ref, or
      // re-running an effect that must run once), and an error here would push
      // developers toward silencing it rather than reading it.
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // Debug logging that shipped. `console.log` in a server component or a route
    // handler goes to the production process log, where it sits next to real
    // diagnostics and, in this system, risks printing the very medical and
    // identity fields packages/crypto exists to keep out of plaintext.
    //
    // `error` and `warn` are allowed because deliberate server-side logging is a
    // real need — apps/web/src/server/http.ts reports unhandled route errors that
    // way, and that call should not need a disable comment. If a server module
    // ever needs structured stdout output beyond that, narrow this with an
    // override for that file rather than widening the allow list here.
    files: ['apps/web/src/**/*.ts', 'apps/web/src/**/*.tsx'],
    rules: { 'no-console': ['error', { allow: ['warn', 'error'] }] },
  },

  // ── Files outside every tsconfig ────────────────────────────────────────────
  {
    // `tests/` (the emulator-backed suites), the build and seed scripts, and the
    // root config files are not in any tsconfig.json's `include`, so the type-aware
    // rules above have no program to consult and would fail to parse them. They are
    // linted without type information instead.
    //
    // The cost is real: `tests/rules/*.test.ts` is precisely where a floating
    // promise hides, because `assertFails(…)` without `await` passes vacuously. If a
    // `tests/tsconfig.json` ever appears, delete this block and the typed rules
    // start covering it.
    files: [
      'tests/**/*.ts',
      'scripts/**/*.mjs',
      '*.mjs',
      '*.cjs',
      '*.config.ts',
      'apps/*/*.config.ts',
    ],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: false, project: false },
    },
  },

  // ── Rules considered and deliberately left out ───────────────────────────────
  //
  // @typescript-eslint/no-unnecessary-condition — the tempting one, and the answer
  //   is no. `noUncheckedIndexedAccess` is not what breaks it (that setting makes
  //   indexed access `T | undefined`, so guarding it is genuinely necessary and the
  //   rule stays quiet). What breaks it is where this codebase's data comes from:
  //   Firestore documents, request bodies and env vars arrive as `unknown` and are
  //   narrowed by a schema or an assertion, after which the declared type says
  //   "always present" while the wire says otherwise. The rule flags every
  //   defensive check on those values — the checks most worth keeping — and it
  //   flags them once per occurrence, which is the four-figure warning count this
  //   config is built to avoid. `exactOptionalPropertyTypes` plus the strict flags
  //   already reject the unsound accesses that matter.
  //
  // @typescript-eslint/no-unused-vars — tsc already errors via `noUnusedLocals`
  //   and `noUnusedParameters`. Two tools reporting one problem trains people to
  //   read neither.
  //
  // @typescript-eslint/require-await — an async function with no `await` is
  //   normal here: `'use server'` actions must be async whether or not they
  //   await, and a port implementation must match its interface's promise return
  //   even when the local answer is synchronous. All noise, no signal.
  //
  // @typescript-eslint/no-explicit-any and the no-unsafe-* family — the honest
  //   version of this is `strict` in tsconfig.base.json, which is already on. As
  //   lint rules they fire hardest at trust boundaries, where `any` is the correct
  //   input type and the narrowing on the next line is the actual safety.
  //
  // switch-exhaustiveness-check — worth revisiting once the workflow state unions
  //   settle. Left out for now because a switch over a string from a request body
  //   is not the same thing as a switch over a domain union, and the rule cannot
  //   tell them apart.
  //
  // Stylistic and import-ordering rules — Prettier and code review. A diff that
  //   is mostly reordered imports hides the change that mattered.
)
