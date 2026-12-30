import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'

const files = ['pnpm-workspace.yaml', 'pnpm-lock.yaml']
const name = '(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*'
const ver = '(?:0|[1-9]\\d*)(?:\\.(?:0|[1-9]\\d*)){2}(?:-[a-z0-9-]+(?:\\.[a-z0-9-]+)*)?(?:\\+[a-z0-9-]+(?:\\.[a-z0-9-]+)*)?'
const range = '[0-9.a-z~^<>=*| +\\-]+'
const selector = `${name}(?:@${range})?`
const bounded = new RegExp(`^(?:\\^|~|=)?(${ver})$`)
const quoted = s => `(?:${s}|'${s}'|"${s}")`
const unquote = s => s.replace(/^['"]|['"]$/g, '')
const lines = s => s.split('\n').filter(Boolean)
const track = v => v.split('.').slice(0, v.startsWith('0.') ? 2 : 1).join('.')
const section = (text, key) => text.match(new RegExp(`^${key}:[^\\n]*\\n(?:[ \\t][^\\n]*\\n|\\n)*`, 'gm')) ?? []
const without = (text, keys) => keys.flatMap(key => section(text, key)).reduce((s, block) => s.replace(block, ''), text)

export function read(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0 && stat.size <= 2 * 1024 * 1024, 'expected a bounded regular file')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
  // YAML also breaks lines at a lone \r, which the line checks would not see.
  assert(!text.includes('\r'), 'carriage return')
  return text
}

function overrides(text) {
  const blocks = section(text, 'overrides')
  assert(blocks.length <= 1 && (!blocks.length || blocks[0].startsWith('overrides:\n')), 'expected block overrides')
  const pairs = new Map()
  for (const line of lines(blocks[0] ?? '').slice(1)) {
    const row = line.match(new RegExp(`^  (${quoted(`${selector}(?:>${selector})?`)}): (${quoted(range)})$`))
    assert(row && /\d/.test(row[2]) && !pairs.has(unquote(row[1])), 'invalid override')
    pairs.set(unquote(row[1]), { key: row[1], value: unquote(row[2]), line })
  }
  return pairs
}

const lockKeys = ['overrides', 'importers', 'packages', 'snapshots']
const project = lock => lock.slice(lock.lastIndexOf('\n---\n') + 1)
const packageKey = new RegExp(`^(${name})@(${ver})$`)
function packages(lock) {
  const blocks = section(project(lock), 'packages')
  assert(blocks.length === 1 && blocks[0].startsWith('packages:\n'), 'expected project packages')
  const result = new Map()
  for (const line of lines(blocks[0]).filter(line => /^ {2}[^ ]/.test(line))) {
    const key = line.match(new RegExp(`^  (${quoted(`${name}@${ver}`)}):$`))
    assert(key, 'invalid package key')
    const [, pkg, version] = unquote(key[1]).match(packageKey)
    if (!result.has(pkg)) result.set(pkg, new Set())
    assert(!result.get(pkg).has(version), 'duplicate package key')
    result.get(pkg).add(version)
  }
  return result
}

// Prereleases and unknown tokens count as matched: that can only make a fix manual.
function matches(installed, constraint, unknown = true) {
  if (!constraint) return true
  if (!/^\d+\.\d+\.\d+$/.test(installed)) return unknown
  if (constraint === '*') return true
  const parts = installed.split('.').map(Number)
  return constraint.split('||').some(group => group.trim().replace(/([<>]=?|=)\s+/g, '$1').split(/\s+/).every(token => {
    const rule = token.match(/^(<=|>=|<|>|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/)
    if (!rule) return unknown
    const [, op = '=', ...target] = rule
    const delta = target.reduce((difference, n, i) => difference || (n === undefined ? 0 : parts[i] - Number(n)), 0)
    return ({ '<': delta < 0, '<=': delta <= 0, '>': delta > 0, '>=': delta >= 0, '=': delta === 0 })[op]
  }))
}

const parentSeparator = />(?=[a-z@])/
function target(key) {
  const leaf = key.split(parentSeparator).at(-1)
  return leaf.match(new RegExp(`^(${name})(?:@(.+))?$`)).slice(1)
}
const patchedVersion = row => row.value.match(bounded)?.[1]
const operator = row => row.value.match(/^[~^=]?/)[0]
const stable = v => /^\d+\.\d+\.\d+$/.test(v)
const rises = (old, next) => stable(old) && stable(next) && matches(next, `>${old}`)
function admits(row, v) {
  const base = patchedVersion(row)
  if (!stable(v) || !stable(base)) return false
  if (row.value.startsWith('~')) return v.split('.').slice(0, 2).join('.') === base.split('.').slice(0, 2).join('.') && matches(v, `>=${base}`)
  if (row.value.startsWith('^') && !base.startsWith('0.0.')) return track(v) === track(base) && matches(v, `>=${base}`)
  return v === base
}
// shortcut: a dependent with a range like `^7 || ^8` can still move between two majors that are both installed.
function jump(row, key, versions) {
  const [pkg, constraint] = target(key)
  const patched = patchedVersion(row)
  const hit = [...(versions.get(pkg) ?? [])].filter(v => matches(v, constraint))
  return !patched || !hit.length || hit.some(v => track(v) !== track(patched))
}
const changedOverrides = (before, after) => [...after].filter(([key, row]) => before.get(key)?.value !== row.value)

export function select(before, proposed, lock) {
  assert(without(before, ['overrides', 'minimumReleaseAgeExclude']) === without(proposed, ['overrides', 'minimumReleaseAgeExclude']), 'forbidden audit workspace change')
  const prior = overrides(before)
  const ages = text => new Set(section(text, 'minimumReleaseAgeExclude').flatMap(lines).slice(1).map(line => unquote(line.replace(/^ *- /, ''))))
  const existing = ages(before)
  // pnpm merges exclusions per package (`vite@8.3.8 || 8.3.9`): only the name matters.
  const young = new Set([...ages(proposed)].filter(id => !existing.has(id)).map(id => {
    const match = id.match(new RegExp(`^(${name})(?:@|$)`))
    assert(match, 'invalid release age exclusion')
    return match[1]
  }))
  // A patch is tied to an exact version, so moving its package fails the install.
  const patched = new Set(section(before, 'patchedDependencies').flatMap(lines).slice(1)
    .map(line => line.match(new RegExp(`^  ['"]?(${name})(?:@|['"]?:)`))?.[1]))
  const versions = packages(lock)
  // A parent-scoped pin beats the audit's override.
  const pinned = new Set([...prior.keys()].filter(k => parentSeparator.test(k)).map(k => target(k)[0]))
  const candidates = changedOverrides(prior, overrides(proposed)).filter(([key]) => {
    const [pkg, constraint] = target(key)
    const bare = prior.get(pkg)
    const base = bare && patchedVersion(bare)
    // A selector can win for some dependents while the bare pin still supplies vulnerable versions to others.
    const blocked = bare && (!base || matches(base, constraint) ||
      [...(versions.get(pkg) ?? [])].some(v => admits(bare, v) && matches(v, constraint)))
    // validate would reject these on every run and hold back the other fixes.
    const reason = patched.has(pkg) ? 'is patched' : pinned.has(pkg) ? 'has a parent-scoped pin' :
      blocked ? 'has a bare pin' :
      !versions.has(pkg) ? 'is not in the project lockfile' : ''
    if (reason) console.log(`::warning::${pkg} ${reason}, fix it by hand`)
    return !reason && !young.has(pkg)
  })
  const safe = candidates.filter(([key, row]) => !jump(row, key, versions))
  if (!candidates.length) return before
  const chosen = new Map(safe.length ? safe : candidates)
  for (const [key, row] of chosen) prior.set(key, row)
  const ordered = [...chosen].map(([key, row]) => [key, patchedVersion(row)]).filter(([, v]) => stable(v))
    .sort(([, a], [, b]) => rises(a, b) ? -1 : rises(b, a) ? 1 : 0)
  for (const [key, patched] of ordered) {
    const [pkg, constraint] = target(key)
    if (!constraint || parentSeparator.test(key)) continue
    for (const [oldKey, oldRow] of prior) {
      const [oldPkg, oldConstraint] = target(oldKey)
      if (oldPkg !== pkg || !oldConstraint || chosen.has(oldKey)) continue
      const old = patchedVersion(oldRow)
      if (!rises(old, patched) || track(old) !== track(patched)) continue
      const value = operator(oldRow) + patched
      if (![...versions.get(pkg)].some(v => admits(oldRow, v) && matches(v, constraint, false) && !admits({ value }, v))) continue
      const line = oldRow.line.replace(/: (['"]?).*$/, (_, quote) => `: ${quote}${value}${quote}`)
      prior.set(oldKey, { ...oldRow, value, line })
    }
  }
  const block = section(before, 'overrides')[0]
  const replacement = `overrides:\n${[...prior.values()].map(row => row.line).join('\n')}\n`
  return block ? before.replace(block, replacement + block.match(/\n*$/)[0].slice(1)) : before + replacement
}

export function validate([oldWorkspace, oldLock], [workspace, lock]) {
  assert(without(oldWorkspace, ['overrides']) === without(workspace, ['overrides']), 'forbidden workspace change')
  const oldProject = project(oldLock), nextProject = project(lock)
  assert(oldLock.slice(0, -oldProject.length) === lock.slice(0, -nextProject.length) &&
    without(oldProject, lockKeys) === without(nextProject, lockKeys), 'forbidden lockfile change')
  const oldLines = new Set(lines(oldLock))
  const patchHashes = /patch_hash=[^)\s'"]*/g
  const hashes = new Set(oldLock.match(patchHashes))
  for (const hash of lock.match(patchHashes) ?? []) assert(hashes.has(hash), 'new patch hash')
  for (const line of lines(nextProject).filter(line => !oldLines.has(line))) {
    if (/^ {4}resolution:/.test(line)) assert(/^    resolution: \{integrity: sha512-[A-Za-z0-9+/]+={0,2}\}$/.test(line), 'forbidden resolution')
  }
  for (const line of ['importers', 'snapshots'].flatMap(key => section(nextProject, key).flatMap(lines))) {
    if (oldLines.has(line)) continue
    const dep = line.match(/^(?: {8}['"]?(?:specifier|version)['"]?| {6}[^ :][^:]*): (.+)$/)?.[1]
    if (dep) assert(!/[:/\\]/.test(unquote(dep).replace(new RegExp(`${name}@`, 'g'), '')), 'forbidden dependency protocol')
  }
  // pnpm merges a snapshot entry into its package entry, so both sections are limited.
  for (const [part, keys] of [
    ['packages', 'resolution|engines|cpu|os|libc|hasBin|deprecated|peerDependencies|peerDependenciesMeta|bundledDependencies'],
    ['snapshots', 'dependencies|optionalDependencies|optional|transitivePeerDependencies'],
  ]) {
    const body = lines(section(nextProject, part)[0] ?? '').slice(1)
    body.forEach((line, i) => assert(/^  [^ ]+:(?: \{\})?$/.test(line) || new RegExp(`^    (?:${keys}):(?: |$)`).test(line) ||
      (/^      /.test(line) && !/^  [^ ]/.test(body[i - 1])), 'forbidden package field'))
  }
  const before = packages(oldLock), after = packages(lock)
  const prior = overrides(oldWorkspace)
  const nextOverrides = overrides(workspace)
  assert.deepEqual([...nextOverrides.keys()].filter(key => prior.has(key)), [...prior.keys()], 'removed or reordered overrides')
  const pending = changedOverrides(prior, nextOverrides)
  assert(pending.every(([, row]) => bounded.test(row.value)), 'unbounded override')
  let major = false
  for (const [key, row] of pending) {
    const [pkg, constraint] = target(key)
    const old = [...(before.get(pkg) ?? [])], next = [...(after.get(pkg) ?? [])]
    const previous = prior.get(key)
    const oldPatched = previous && patchedVersion(previous), patched = patchedVersion(row)
    // The selector matches requests, not the versions its old target put in the lockfile.
    const raised = constraint && !parentSeparator.test(key) && rises(oldPatched, patched) &&
      track(oldPatched) === track(patched) && operator(previous) === operator(row) &&
      old.some(v => !next.includes(v) && admits(previous, v) && !admits(row, v)) && next.some(v => admits(row, v))
    assert(raised || old.some(v => matches(v, constraint) && !next.includes(v)) ||
      next.some(v => !old.includes(v) && track(v) === track(patched)), `override changes no package version: ${key}`)
    major ||= !raised && ((previous && (!stable(oldPatched) || !stable(patched) || rises(patched, oldPatched))) || jump(row, key, before))
  }
  const changes = []
  for (const pkg of new Set([...before.keys(), ...after.keys()])) {
    const old = [...(before.get(pkg) ?? [])], next = [...(after.get(pkg) ?? [])]
    const added = next.filter(v => !old.includes(v)), removed = old.filter(v => !next.includes(v))
    if (!added.length && !removed.length) continue
    const breaking = added.some(v => !old.some(o => track(o) === track(v)))
    major ||= breaking
    const from = removed.length ? removed : old.filter(v => added.some(n => track(n) === track(v)))
    const to = added.length ? added : next.filter(v => removed.some(o => track(o) === track(v)))
    const note = !old.length ? ' (new package)' : breaking ? ' (major jump)' : ''
    changes.push(`${pkg}: ${from.join(', ') || 'none'} -> ${to.join(', ') || 'removed'}${note}`)
  }
  return { jump: major, body: [...changes, ...(major ? ['', 'manual merge required.'] : []), '', 'made by the audit fix workflow.'].join('\n') + '\n' }
}

function pnpm(...args) {
  const result = spawnSync('pnpm', args, { encoding: 'utf8', env: { ...process.env, CI: 'true', PNPM_CONFIG_MINIMUM_RELEASE_AGE_STRICT: 'true' } })
  if (result.error) throw result.error
  for (const text of [result.stdout, result.stderr]) for (const line of text.split(/\r\n?|\n/)) if (line) console.error(`pnpm | ${line}`)
  return result
}

if (import.meta.main) {
  const [, , command, dir, body] = process.argv
  const before = files.map(read)
  if (command === 'fix') {
    const manifest = read('package.json')
    assert.equal(pnpm('audit', '--fix=override').status, 0, 'pnpm audit failed')
    assert(read('package.json') === manifest && read(files[1]) === before[1], 'audit edited manifest or lockfile')
    const workspace = select(before[0], read(files[0]), before[1])
    writeFileSync(files[0], workspace)
    if (workspace !== before[0]) {
      const install = pnpm('install', '--lockfile-only', '--ignore-scripts', '--ignore-pnpmfile', '--no-frozen-lockfile')
      if (install.status !== 0 && /^Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION$/m.test(install.stderr)) {
        console.error('deferring remaining fixes until packages meet minimumReleaseAge')
        files.forEach((file, i) => writeFileSync(file, before[i]))
      } else assert.equal(install.status, 0, 'lockfile resolution failed')
    }
    assert(read('package.json') === manifest, 'lockfile resolution edited manifest')
    files.forEach(read)
  } else {
    assert.equal(command, 'validate')
    const after = files.map(file => read(`${dir}/${file}`))
    const result = validate(before, after)
    writeFileSync(body, result.body)
    files.forEach((file, i) => writeFileSync(file, after[i]))
    console.log(result.jump)
  }
}
