import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { read, select, validate } from './audit-fix.mjs'

const workspace = `minimumReleaseAge: 360
overrides:
  vite: 8.3.8
minimumReleaseAgeExclude:
  - vite@8.3.8
`
const lock = `---
lockfileVersion: '9.0'
packages:
  pnpm@12.22.0: {}
---
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
importers:
  .:
    dependencies:
      hono:
        specifier: 4.13.19
        version: 4.13.19
packages:
  hono@4.13.19:
    resolution: {integrity: sha512-YQ==}
    engines: {node: '>=16'}
  parse5@7.3.0:
    resolution: {integrity: sha512-YQ==}
  sample@0.2.1:
    resolution: {integrity: sha512-YQ==}
snapshots:
  hono@4.13.19: {}
  parse5@7.3.0: {}
  sample@0.2.1: {}
`
const candidate = (...fixes) => workspace.replace('  vite: 8.3.8\n', `  vite: 8.3.8\n${fixes.map(f => `  ${f}\n`).join('')}`)
const validateChange = (after, policy = workspace, before = lock) => validate([workspace, before], [policy, after])
const safe = 'hono@<4.13.28: ^4.13.28'
const breaking = 'parse5@>=7.0.0 <8.1.1: ^8.1.1'

test('rejects changed workspace keys and locked settings outside editable sections', () => {
  for (const policy of [workspace.replace('360', '0'), workspace + 'allowBuilds: {}\n']) {
    assert.throws(() => validateChange(lock, policy), /forbidden workspace change/)
  }
  for (const changed of [lock.replace('12.22.0', '12.22.1'), lock.replace('autoInstallPeers: true', 'autoInstallPeers: false')]) {
    assert.throws(() => validateChange(changed), /forbidden lockfile change/)
  }
})

test('rejects a new tarball resolution', () => {
  assert.throws(() => validateChange(lock.replace('integrity: sha512-YQ==', 'tarball: https://example.test/p.tgz')), /forbidden resolution/)
})

test('rejects a new patch hash', () => {
  assert.throws(() => validateChange(lock.replace('version: 4.13.19', 'version: 4.13.19(patch_hash=1234)')), /new patch hash/)
})

test('rejects git and http dependencies', () => {
  for (const value of ['git+ssh://git@example.test/p', 'https://example.test/p.tgz', 'file:foo', '"file\\x3afoo"']) {
    assert.throws(() => validateChange(lock.replace('specifier: 4.13.19', `specifier: ${value}`)), /forbidden dependency protocol/)
  }
  assert.throws(() => validateChange(lock.replace('hono@4.13.19: {}', 'hono@4.13.19:\n    dependencies:\n      dep: user/repo')), /forbidden dependency protocol/)
})

test('rejects non-semver package keys', () => {
  assert.throws(() => validateChange(lock.replace('parse5@7.3.0:', 'parse5@latest:')), /invalid package key/)
})

test('rejects overrides with non-registry values', () => {
  assert.throws(() => validateChange(lock, candidate('hono@<4.13.28: npm:other@1.2.3')), /invalid override/)
})

test('the resolved lockfile independently detects a major jump', () => {
  assert.equal(validateChange(lock.replaceAll('7.3.0', '8.1.1')).jump, true)
  assert.equal(validateChange(lock.replaceAll('4.13.19', '4.13.28')).jump, false)
})

test('0.x is breaking at the minor, not the patch', () => {
  assert.equal(validateChange(lock.replaceAll('0.2.1', '0.3.0')).jump, true)
  assert.equal(validateChange(lock.replaceAll('0.2.1', '0.2.2')).jump, false)
})

test('a jump beside a safe fix writes only the safe override', () => {
  assert.equal(select(workspace, candidate(safe, breaking), lock), candidate(safe))
  assert.equal(select(workspace, candidate('sample@<0.3.0: ^0.3.0', safe), lock), candidate(safe))
})

test('a jump alone is written but stays manual, even with that major outside the selector', () => {
  assert.equal(select(workspace, candidate(breaking), lock), candidate(breaking))
  const multi = lock.replace('  parse5@7.3.0:\n', '  parse5@8.1.1:\n    resolution: {integrity: sha512-YQ==}\n  parse5@7.3.0:\n')
  const scoped = 'parse5@>=7 <8: ^8.1.1'
  assert.equal(select(workspace, candidate(scoped, safe), multi), candidate(safe))
  assert.equal(validateChange(multi.replace('  parse5@7.3.0:\n    resolution: {integrity: sha512-YQ==}\n', ''), candidate(scoped), multi).jump, true)
})

test('an override that matches nothing installed, or a prerelease on another major, is held back', () => {
  assert.equal(select(workspace, candidate('sample@<0.2.0: ^0.2.1', safe), lock), candidate(safe))
  const prerelease = lock.replace('  hono@4.13.19:\n', '  hono@3.0.0-rc.1:\n    resolution: {integrity: sha512-YQ==}\n  hono@4.13.19:\n')
  const other = 'sample@<0.2.2: ^0.2.2'
  assert.equal(select(workspace, candidate(safe, other), prerelease), candidate(other))
})

test('rejects an open override range', () => {
  assert.throws(() => validateChange(lock, candidate('sample@<0.2.2: ">=0.2.2"')), /unbounded override/)
})

test('allows engines and other registry metadata changes in a patch', () => {
  const patched = lock.replaceAll('4.13.19', '4.13.28').replace("engines: {node: '>=16'}", "engines: {node: '>=18'}\n    hasBin: true\n    deprecated: use a newer release")
  assert.equal(validateChange(patched, candidate(safe)).jump, false)
})

test('allows a new transitive package with an engines field', () => {
  const added = lock.replace('snapshots:', "  new-dep@1.0.0:\n    resolution: {integrity: sha512-YQ==}\n    engines: {node: '>=18'}\nsnapshots:")
    .replace('  hono@4.13.19: {}', '  hono@4.13.19:\n    dependencies:\n      new-dep: 1.0.0\n  new-dep@1.0.0: {}')
  const result = validateChange(added)
  assert.match(result.body, /new-dep: none -> 1\.0\.0 \(new package\)\n/)
  assert.equal(result.jump, true)
})

test('restores release age exclusions and keeps mature overrides', () => {
  const proposed = candidate(safe, breaking) + '  - hono@4.13.28\n'
  assert.equal(select(workspace, proposed, lock), candidate(breaking))
})

test('a merged release age exclusion still defers its package', () => {
  const merged = candidate('vite@<8.3.9: ^8.3.9', safe).replace('- vite@8.3.8', '- vite@8.3.8 || 8.3.9')
  const viteLock = lock.replace('  hono@4.13.19:\n', '  vite@8.3.8:\n    resolution: {integrity: sha512-YQ==}\n  hono@4.13.19:\n')
  assert.equal(select(workspace, merged, viteLock), candidate(safe))
  const unpinned = workspace.replace('  vite: 8.3.8\n', '')
  const young = merged.replace('  vite: 8.3.8\n', '')
  assert.equal(select(unpinned, young, viteLock), candidate(safe).replace('  vite: 8.3.8\n', ''))
})

const ajvLock = ['6.15.0', '8.18.0', '8.20.0'].reduce((text, v) =>
  text.replace('  hono@4.13.19:\n', `  ajv@${v}:\n    resolution: {integrity: sha512-YQ==}\n  hono@4.13.19:\n`), lock)
const ajv = 'ajv@<8.20.1: ^8.20.1'

test('select holds back an override that would move one installed major of several', () => {
  assert.equal(select(workspace, candidate(ajv, safe), ajvLock), candidate(safe))
})

test('validate keeps an override that moves one installed major of several manual', () => {
  const after = ajvLock.replace(/  ajv@(6\.15\.0|8\.18\.0):\n.*\n/g, '').replace('ajv@8.20.0', 'ajv@8.20.1')
  assert.equal(validateChange(after, candidate(ajv), ajvLock).jump, true)
})

test('rejects an override that changes no package version', () => {
  assert.throws(() => validateChange(lock, candidate(safe)), /override changes no package version: hono@<4\.13\.28/)
})

const auditRows = [
  "'minimatch@>=7 <11.0.10': ^11.0.10",
  '"tar@<8.0.2": "^8.0.2"',
  "'minimatch@<7': ^5.1.9",
]
const auditFixes = ["'minimatch@>=11.0.0 <11.0.25': ^11.0.25", "'tar@<=8.2.0': ^8.2.1"]
const raisedRows = [auditRows[0].replace('^11.0.10', '^11.0.25'), auditRows[1].replace('^8.0.2', '^8.2.1'), auditRows[2]]
const auditLock = lock.replace('snapshots:', `  minimatch@11.0.13:
  minimatch@5.1.9:
  tar@8.1.8:
  tar@8.2.3:
snapshots:`)
const fixedLock = auditLock.replace('minimatch@11.0.13', 'minimatch@11.0.31').replace('  tar@8.1.8:\n', '')

test('raises the older same-track minimatch and tar overrides that hide audit fixes', () => {
  assert.equal(select(candidate(...auditRows), candidate(...auditRows, ...auditFixes), auditLock),
    candidate(...raisedRows, ...auditFixes))
})

test('validates raised overrides without a jump, even when tar converges on an installed version', () => {
  const before = [candidate(...auditRows), auditLock]
  assert.equal(validate(before, [candidate(...raisedRows, ...auditFixes), fixedLock]).jump, false)
  assert.throws(() => validate(before, [candidate(...raisedRows, ...auditFixes), auditLock]), /override changes no package version/)
  assert.throws(() => validate(before, [candidate(...raisedRows), fixedLock.replace('  tar@8.2.3:\n', '')]),
    /override changes no package version: tar/)
  assert.equal(validate(before, [candidate(...raisedRows), fixedLock.replace('minimatch@11.0.31', 'minimatch@11.0.20')]).jump, true)
})

test('raises a legacy override through consecutive advisories in either input order', () => {
  const legacy = 'p@<2: 2.0.0'
  const before = candidate(legacy)
  const twoVersions = lock.replace('snapshots:', '  p@2.0.0:\n  p@2.0.1:\nsnapshots:')
  const fixed = twoVersions.replace('  p@2.0.0:\n  p@2.0.1:\n', '  p@2.0.2:\n')
  const fixes = ['p@<2.0.1: ^2.0.1', "'p@>=2.0.1 <2.0.2': ^2.0.2"]
  for (const rows of [fixes, [...fixes].reverse()]) {
    const after = select(before, candidate(legacy, ...rows), twoVersions)
    assert.equal(after, candidate('p@<2: 2.0.2', ...rows))
    assert.equal(validate([before, twoVersions], [after, fixed]).jump, false)
  }
})

test('accepts a same-key edit with the original selector evidence but no raised-target evidence', () => {
  const installed = lock.replace('snapshots:', '  p@2.0.1:\nsnapshots:')
  assert.equal(validate([candidate('p@<2.0.2: 2.0.0'), installed],
    [candidate('p@<2.0.2: 2.0.2'), installed.replace('p@2.0.1', 'p@2.0.2')]).jump, false)
})

test('keeps raised overrides across tracks, lowered overrides and unknown old values manual', () => {
  const before = candidate("'hono@<4.13.10': ^4.13.19")
  const multi = lock.replace('  hono@4.13.19:\n', '  hono@5.0.1:\n  hono@4.13.19:\n')
  const raised = multi.replaceAll('4.13.19', '5.0.2')
  assert.equal(validate([before, multi], [before.replace('^4.13.19', '^5.0.2'), raised]).jump, true)
  const matching = candidate('hono@<4.13.28: ^4.13.19')
  const lowered = matching.replace('^4.13.19', '^4.13.18')
  assert.equal(validate([matching, lock], [lowered, lock.replaceAll('4.13.19', '4.13.18')]).jump, true)
  const unknown = matching.replace('^4.13.19', '">=4.13.19"')
  assert.equal(validate([unknown, lock], [matching.replace('^4.13.19', '^4.13.28'), lock.replaceAll('4.13.19', '4.13.28')]).jump, true)
})

test('keeps bare and parent-scoped pins on a multi-track lock manual', () => {
  const multi = lock.replace('  hono@4.13.19:\n', '  hono@3.0.0:\n  hono@4.13.19:\n')
  for (const key of ['hono', 'a>hono', 'a>hono@<4.13.28']) {
    const before = candidate(`${key}: 4.13.19`)
    assert.equal(validate([before, multi], [before.replace(`${key}: 4.13.19`, `${key}: 4.13.28`),
      multi.replaceAll('4.13.19', '4.13.28')]).jump, true)
  }
})

test('an operator change does not qualify for the non-jump exception', () => {
  const before = candidate('hono@<4.13.10: ^4.13.19')
  for (const value of ['~4.13.28', '4.13.28']) {
    assert.equal(validate([before, lock], [before.replace('^4.13.19', value), lock.replaceAll('4.13.19', '4.13.28')]).jump, true)
  }
})

test('raises only active overrides with a covered installed version and preserves their operator', () => {
  const inactive = 'hono@<4: 4.13.18'
  const active = 'hono@<4.13.10: ~4.13.18'
  const other = 'sample@<0.2.2: ^0.2.2'
  const before = candidate(inactive, active)
  const after = select(before, candidate(inactive, active, safe, other), lock)
  assert.equal(after, candidate(inactive, 'hono@<4.13.10: ~4.13.28', safe, other))
  assert.equal(validate([before, lock], [after, lock.replaceAll('4.13.19', '4.13.28').replaceAll('0.2.1', '0.2.2')]).jump, false)
  const unknown = 'hono@~4.14.0: ^4.14.1'
  assert.equal(select(candidate(active), candidate(active, unknown), lock), candidate(active, unknown))
})

test('rejects removed or reordered prior overrides but allows additions and requoting', () => {
  const prior = 'parse5@<7: ^7.3.0'
  const before = candidate(prior)
  const fixed = lock.replaceAll('4.13.19', '4.13.28')
  assert.throws(() => validate([before, lock], [candidate(safe), fixed]), /removed or reordered overrides/)
  const reordered = candidate(prior, safe).replace('  vite: 8.3.8\n', '').replace(`  ${prior}\n`, `  ${prior}\n  vite: 8.3.8\n`)
  assert.throws(() => validate([before, lock], [reordered, fixed]), /removed or reordered overrides/)
  const requoted = candidate(prior, safe).replace(prior, "'parse5@<7': \"^7.3.0\"")
  assert.equal(validate([before, lock], [requoted, fixed]).jump, false)
})

test('warns about a vulnerable bare pin without holding back other fixes', t => {
  const log = t.mock.method(console, 'log', () => {})
  const pin = 'minimatch: 11.0.13'
  const before = candidate(pin)
  const after = select(before, candidate(pin, ...auditFixes), auditLock)
  assert.equal(after, candidate(pin, auditFixes[1]))
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['::warning::minimatch has a bare pin, fix it by hand']])
  assert.equal(validate([before, auditLock], [after, auditLock.replace('  tar@8.1.8:\n', '')]).jump, false)
  const safePin = 'minimatch: 11.0.31'
  assert.equal(select(candidate(safePin), candidate(safePin, ...auditFixes), auditLock), candidate(safePin, ...auditFixes))
})

test('rejects a hidden version field and an escaped resolution key', () => {
  for (const field of ['version: 9.9.9', '"\\x72esolution": {tarball: https://example.test/p.tgz}']) {
    const changed = lock.replace('  parse5@7.3.0:\n', `  parse5@7.3.0:\n    ${field}\n`)
    assert.throws(() => validateChange(changed), /forbidden package field/)
  }
})

test('rejects a carriage return', t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'))
  t.after(() => rmSync(dir, { recursive: true }))
  writeFileSync(join(dir, 'file'), 'a: 1\rb: 2\n')
  assert.throws(() => read(join(dir, 'file')), /carriage return/)
})

test('leaves a patched package out and warns by name only', t => {
  const before = `${workspace}patchedDependencies:\n  hono@4.13.19: patches/hono.patch\n`
  const log = t.mock.method(console, 'log', () => {})
  const proposed = before.replace('  vite: 8.3.8\n', `  vite: 8.3.8\n  ${safe}\n  sample@<0.2.2: ^0.2.2\n`)
  assert.equal(select(before, proposed, lock), before.replace('  vite: 8.3.8\n', '  vite: 8.3.8\n  sample@<0.2.2: ^0.2.2\n'))
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['::warning::hono is patched, fix it by hand']])
})

test('leaves out a package with a parent-scoped pin', t => {
  const before = candidate('a@1.0.0>hono: 4.13.19')
  const fix = 'sample@<0.2.2: ^0.2.2'
  const log = t.mock.method(console, 'log', () => {})
  const add = (...rows) => before.replace('minimumReleaseAgeExclude', `${rows.map(r => `  ${r}\n`).join('')}minimumReleaseAgeExclude`)
  assert.equal(select(before, add(safe, fix), lock), add(fix))
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['::warning::hono has a parent-scoped pin, fix it by hand']])
})

test('leaves out a package that is not in the project lockfile', t => {
  const log = t.mock.method(console, 'log', () => {})
  assert.equal(select(workspace, candidate('pnpm@<12.23.0: ^12.23.0', safe), lock), candidate(safe))
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['::warning::pnpm is not in the project lockfile, fix it by hand']])
})

test('rejects hidden fields in snapshots', () => {
  for (const changed of [
    lock.replace('  hono@4.13.19: {}\n', '  hono@4.13.19:\n    version: 5.0.0\n'),
    lock.replace('  hono@4.13.19: {}\n', '  hono@4.13.29: {version: 5.0.0}\n'),
  ]) assert.throws(() => validateChange(changed), /forbidden package field/)
})

test('resolution in free text is accepted, a tarball resolution is not', () => {
  const add = line => lock.replace('  parse5@7.3.0:\n', `  parse5@7.3.0:\n${line}\n`)
  assert.equal(validateChange(add("    deprecated: 'Broken, resolution: use foo'")).jump, false)
  const tarball = '{tarball: https://example.test/p.tgz}'
  assert.throws(() => validateChange(add(`    resolution: ${tarball}`)), /forbidden resolution/)
  for (const changed of [add(`    "resolution": ${tarball}`), add(`    "\\x72esolution": ${tarball}`),
    lock.replace('  hono@4.13.19:\n', `  evil@1.0.0: {resolution: ${tarball}}\n  hono@4.13.19:\n`)]) {
    assert.throws(() => validateChange(changed), /forbidden package field/)
  }
})

test('puts both files back when a version is too young', t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const original = { 'package.json': '{}\n', 'pnpm-workspace.yaml': workspace, 'pnpm-lock.yaml': lock }
  for (const [file, text] of Object.entries(original)) writeFileSync(join(dir, file), text)
  writeFileSync(join(dir, 'pnpm'), `#!/usr/bin/env node
const fs = require('node:fs')
if (process.argv[2] === 'audit') fs.writeFileSync('pnpm-workspace.yaml', ${JSON.stringify(candidate(safe))})
else {
  fs.writeFileSync('pnpm-lock.yaml', 'partial\\n')
  console.error('Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION')
  process.exit(1)
}
`)
  chmodSync(join(dir, 'pnpm'), 0o755)
  const script = fileURLToPath(new URL('./audit-fix.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [script, 'fix'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stderr, /deferring remaining fixes/)
  for (const [file, text] of Object.entries(original)) assert.equal(readFileSync(join(dir, file), 'utf8'), text)
})
