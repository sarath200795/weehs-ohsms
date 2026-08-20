#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Assembles rules/*.rules into a single firestore.rules.
//
// Why fragments: firestore.rules is one file that every module needs to touch,
// which makes it the worst possible contention point when several people (or
// several agents) build modules in parallel. Each module owns
// rules/NN-<module>.rules and this script concatenates them in filename order.
//
// The generated firestore.rules is gitignored. It is a build artefact — editing
// it directly would be silently overwritten, so the script stamps a header
// saying so.
// ─────────────────────────────────────────────────────────────────────────────

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const rulesDir = join(root, 'rules')
const outFile = join(root, 'firestore.rules')

const names = (await readdir(rulesDir)).filter((f) => f.endsWith('.rules')).sort()

if (names.length === 0) {
  console.error('build-rules: no .rules fragments found in rules/')
  process.exit(1)
}

// A fragment must declare its position so a missing header or footer fails here
// rather than producing a syntactically invalid rules file that only the
// emulator rejects, several minutes later.
const first = names[0]
const last = names[names.length - 1]
if (!first.includes('header')) {
  console.error(`build-rules: first fragment must be the header, got ${first}`)
  process.exit(1)
}
if (!last.includes('footer')) {
  console.error(`build-rules: last fragment must be the footer, got ${last}`)
  process.exit(1)
}

const parts = []
for (const name of names) {
  const body = await readFile(join(rulesDir, name), 'utf8')
  parts.push(`// ─── ${name} ${'─'.repeat(Math.max(0, 66 - name.length))}\n${body.trimEnd()}\n`)
}

const banner = `// GENERATED FILE — DO NOT EDIT.
// Assembled from rules/*.rules by scripts/build-rules.mjs.
// Edit the fragment that owns the collection you care about, then run:
//   npm run rules:build
`

await writeFile(outFile, `${banner}\n${parts.join('\n')}`, 'utf8')

const lines = parts.join('\n').split('\n').length
console.log(`build-rules: wrote firestore.rules from ${names.length} fragments (${lines} lines)`)
