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
function matches(installed, constraint) {
  if (!constraint) return true
  if (!/^\d+\.\d+\.\d+$/.test(installed)) return true
  if (constraint === '*') return true
  const parts = installed.split('.').map(Number)
  return constraint.split('||').some(group => group.trim().replace(/([<>]=?|=)\s+/g, '$1').split(/\s+/).every(token => {
    const rule = token.match(/^(<=|>=|<|>|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/)
    if (!rule) return true
    const [, op = '=', ...target] = rule
    const delta = target.reduce((difference, n, i) => difference || (n === undefined ? 0 : parts[i] - Number(n)), 0)
    return ({ '<': delta < 0, '<=': delta <= 0, '>': delta > 0, '>=': delta >= 0, '=': delta === 0 })[op]
  }))
}

function target(key) {
  const leaf = key.split(/>(?=[a-z@])/).at(-1)
  return leaf.match(new RegExp(`^(${name})(?:@(.+))?$`)).slice(1)
}
const patchedVersion = row => row.value.match(bounded)?.[1]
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
  const pinned = new Set([...prior.keys()].filter(k => />(?=[a-z@])/.test(k)).map(k => target(k)[0]))
  const candidates = changedOverrides(prior, overrides(proposed)).filter(([key]) => {
    const [pkg] = target(key)
    // validate would reject these on every run and hold back the other fixes.
    const reason = patched.has(pkg) ? 'is patched' : pinned.has(pkg) ? 'has a parent-scoped pin' :
      !versions.has(pkg) ? 'is not in the project lockfile' : ''
    if (reason) console.log(`::warning::${pkg} ${reason}, fix it by hand`)
    return !reason && !young.has(pkg)
  })
  const safe = candidates.filter(([key, row]) => !jump(row, key, versions))
  if (!candidates.length) return before
  for (const [key, row] of safe.length ? safe : candidates) prior.set(key, row)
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
  const pending = changedOverrides(overrides(oldWorkspace), overrides(workspace))
  assert(pending.every(([, row]) => bounded.test(row.value)), 'unbounded override')
  for (const [key, row] of pending) {
    const [pkg, constraint] = target(key)
    const old = [...(before.get(pkg) ?? [])], next = [...(after.get(pkg) ?? [])]
    assert(old.some(v => matches(v, constraint) && !next.includes(v)) ||
      next.some(v => !old.includes(v) && track(v) === track(patchedVersion(row))), `override changes no package version: ${key}`)
  }
  let major = pending.some(([key, row]) => jump(row, key, before))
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
