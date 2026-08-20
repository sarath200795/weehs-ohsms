#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Runs the Firestore rules tests against the emulator.
//
// ── Why this wrapper exists ──────────────────────────────────────────────────
//
// firebase-tools requires a JDK at 21 or above. This machine has both 17 and 21
// installed, and 17 is the default: JAVA_HOME and PATH both resolve to it,
// because other tooling may depend on that and repointing a machine-wide
// JAVA_HOME to satisfy one project is the kind of change that breaks something
// unrelated a month later.
//
// So the JDK is selected here, for this command only. The parent environment is
// untouched. If a suitable JDK cannot be found the script says exactly what is
// wrong and what to install, rather than surfacing firebase-tools' error about a
// Java version the caller never chose.
// ─────────────────────────────────────────────────────────────────────────────

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const MIN_MAJOR = 21

/** Candidate JDK homes, most explicit first. */
function candidates() {
  const out = []
  if (process.env.WEEHS_JAVA_HOME) out.push(process.env.WEEHS_JAVA_HOME)
  if (process.env.JAVA_HOME) out.push(process.env.JAVA_HOME)

  const roots = [
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    '/usr/lib/jvm',
    '/Library/Java/JavaVirtualMachines',
  ]
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root)) {
      out.push(join(root, entry))
      // macOS nests the home one level down.
      out.push(join(root, entry, 'Contents', 'Home'))
    }
  }
  return out
}

function majorVersionOf(javaHome) {
  const bin = join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  if (!existsSync(bin)) return null
  const probe = spawnSync(bin, ['-version'], { encoding: 'utf8' })
  const text = `${probe.stdout ?? ''}${probe.stderr ?? ''}`
  const match = text.match(/version "(\d+)/)
  return match ? Number(match[1]) : null
}

let chosen = null
for (const candidate of candidates()) {
  const major = majorVersionOf(candidate)
  if (major !== null && major >= MIN_MAJOR) {
    chosen = { home: candidate, major }
    break
  }
}

if (!chosen) {
  console.error(
    [
      `rules-test: no JDK ${MIN_MAJOR}+ found, which firebase-tools requires to run the`,
      'Firestore emulator.',
      '',
      'Install one:',
      '  winget install --id Microsoft.OpenJDK.21 --exact   (Windows)',
      '  brew install openjdk@21                            (macOS)',
      '  apt install openjdk-21-jdk                         (Debian/Ubuntu)',
      '',
      'Or point WEEHS_JAVA_HOME at an existing install.',
    ].join('\n'),
  )
  process.exit(1)
}

console.log(`rules-test: using JDK ${chosen.major} at ${chosen.home}`)

const env = {
  ...process.env,
  JAVA_HOME: chosen.home,
  PATH: `${join(chosen.home, 'bin')}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
}

// A single quoted string, not an argv array: `emulators:exec` takes the script to
// run as ONE argument, and with shell:true an argv array is re-joined on spaces,
// which splits that argument into five and fails with "Too many arguments".
const inner = 'npx vitest run --config vitest.rules.config.ts'
const command =
  `npx firebase emulators:exec --only firestore --project demo-weehs-rules "${inner}"`

const result = spawnSync(command, { stdio: 'inherit', env, shell: true })

process.exit(result.status ?? 1)
