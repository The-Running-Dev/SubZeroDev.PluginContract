// Validates the contract's schemas under ajv strict mode against their positive and negative fixtures,
// then runs the shared corpora (version ranges, resolution, package verification, invocation) against
// a reference implementation of the rules in 05-app-extension-profile.md. The reference exists to
// prove the corpora are self-consistent; it is not a host. Exit code 0 when every case agrees.
import { readFileSync, readdirSync, statSync, lstatSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse as parseYaml } from 'yaml';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const failures = [];
const counts = {};
const tally = (group, ok, label, detail) => {
  counts[group] ??= { pass: 0, fail: 0 };
  if (ok) counts[group].pass++;
  else {
    counts[group].fail++;
    failures.push(`${group}: ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

// ---------------------------------------------------------------- schemas
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const schemaNames = [
  'plugin-manifest',
  'result-envelope',
  'app-profile-manifest',
  'extension-descriptor',
  'package-descriptor',
];
const validators = {};
for (const name of schemaNames) ajv.addSchema(readJson(join(repo, 'schemas', `${name}.schema.json`)));
for (const name of schemaNames) {
  const schema = readJson(join(repo, 'schemas', `${name}.schema.json`));
  validators[name] = ajv.getSchema(schema.$id);
  tally('schema-compile', !!validators[name], name);
}

const fixtureRoot = join(repo, 'fixtures', 'schemas');
for (const name of readdirSync(fixtureRoot)) {
  for (const expectation of ['valid', 'invalid']) {
    const dir = join(fixtureRoot, name, expectation);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const ok = validators[name](readJson(join(dir, file)));
      const group = expectation === 'valid' ? 'schema-positive' : 'schema-negative';
      tally(group, ok === (expectation === 'valid'), `${name}/${expectation}/${file}`,
        ok ? undefined : ajv.errorsText(validators[name].errors));
    }
  }
}

// The reference manifest is a baseline plugin. It must stay valid under 1.0.0 and, because two of its
// commands declare no input schema, it must not pass the app-extension profile: existing plugins keep
// the profile they were written for.
const example = parseYaml(readFileSync(join(repo, 'examples', 'plugin.yaml'), 'utf8'));
tally('schema-positive', validators['plugin-manifest'](example), 'examples/plugin.yaml (baseline)');
tally('schema-negative', !validators['app-profile-manifest'](example), 'examples/plugin.yaml (app profile)');

// ---------------------------------------------------------------- versions and ranges
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const COMPARATOR = /^(>=|<=|>|<|=)?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

function parseVersion(text) {
  const m = SEMVER.exec(text);
  if (!m) return null;
  return { major: BigInt(m[1]), minor: BigInt(m[2]), patch: BigInt(m[3]), pre: m[4] ? m[4].split('.') : [] };
}
function compareVersions(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const x = a.pre[i], y = b.pre[i];
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const d = BigInt(x) - BigInt(y); if (d) return d < 0n ? -1 : 1; }
    else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
function parseRange(text) {
  if (typeof text !== 'string' || text === '') return null;
  const comparators = [];
  for (const part of text.split(' ')) {
    const m = COMPARATOR.exec(part);
    if (!m) return null;
    comparators.push({ op: m[1] ?? '=', version: parseVersion(m[2]) });
  }
  return comparators;
}
function satisfies(versionText, range, allowPrerelease) {
  const v = typeof versionText === 'string' ? parseVersion(versionText) : versionText;
  if (v.pre.length && !allowPrerelease) return false;
  return range.every(({ op, version }) => {
    const c = compareVersions(v, version);
    return { '=': c === 0, '>': c > 0, '>=': c >= 0, '<': c < 0, '<=': c <= 0 }[op];
  });
}

const rangeCorpus = readJson(join(repo, 'fixtures', 'semver-range', 'cases.json'));
for (const c of rangeCorpus.matches) {
  const range = parseRange(c.range);
  const got = range ? satisfies(c.version, range, c.allowPrerelease) : 'unparsed';
  tally('range-match', got === c.expected, `${c.range} ∋ ${c.version} (prerelease ${c.allowPrerelease})`, `got ${got}`);
}
for (const r of rangeCorpus.invalidRanges) {
  tally('range-invalid', parseRange(r) === null, JSON.stringify(r), 'parsed');
  // The schema pattern and the parser must refuse the same strings.
  const viaSchema = validators['extension-descriptor']({
    schemaVersion: '1.0.0', pluginId: 'a', pluginVersion: '1.0.0',
    requires: { hostId: 'h', hostApi: r, pluginContractProfile: '1.0.0' },
    dependencies: [], contributions: [{ id: 'c', point: 'h.p', pointApi: '1.0.0', kind: 'command', command: 'c' }],
  });
  tally('range-invalid', !viaSchema, `${JSON.stringify(r)} refused by the schema`, 'schema accepted it');
}
const order = rangeCorpus.precedence.map(parseVersion);
for (let i = 1; i < order.length; i++)
  tally('range-precedence', compareVersions(order[i - 1], order[i]) < 0,
    `${rangeCorpus.precedence[i - 1]} < ${rangeCorpus.precedence[i]}`);

// ---------------------------------------------------------------- resolution
function resolve({ host, lock = {}, candidates }) {
  const key = (c) => `${c.pluginId}@${c.pluginVersion}`;
  const state = new Map(); // candidate index -> { state, reason?, disabled? }
  const reject = (i, reason) => state.set(i, { state: 'rejected', reason });
  const hostProfile = parseVersion(host.profile);
  const hostApi = parseVersion(host.hostApi);
  const points = new Map(host.points.map((p) => [p.id, p]));

  // Phase 1: per-candidate checks, first failure wins, in the order 05 lists them.
  const seen = new Map();
  candidates.forEach((c, i) => seen.set(key(c), (seen.get(key(c)) ?? 0) + 1));
  candidates.forEach((c, i) => {
    if (seen.get(key(c)) > 1) return reject(i, 'duplicate-identity');
    if (!descriptorConsistent(c)) return reject(i, 'descriptor-invalid');
    if (c.requires.hostId !== host.hostId) return reject(i, 'host-mismatch');
    const p = parseVersion(c.requires.pluginContractProfile);
    if (p.major !== hostProfile.major || p.minor > hostProfile.minor) return reject(i, 'profile-unsupported');
    if (!satisfies(hostApi, parseRange(c.requires.hostApi), true)) return reject(i, 'host-api-unsupported');
    if (parseVersion(c.pluginVersion).pre.length && !host.allowPrerelease) return reject(i, 'prerelease-refused');
    for (const k of c.contributions) {
      const point = points.get(k.point);
      if (!point) return reject(i, 'point-unknown');
      if (!satisfies(parseVersion(point.api), parseRange(k.pointApi), true)) return reject(i, 'point-api-unsupported');
      if (!point.kinds.includes(k.kind)) return reject(i, 'kind-not-allowed');
    }
  });

  // Phase 2: one version per ID. The lock entry if it names an acceptable candidate, else the highest.
  const selected = new Map(); // pluginId -> candidate index
  const byId = new Map();
  candidates.forEach((c, i) => { if (!state.has(i)) byId.set(c.pluginId, [...(byId.get(c.pluginId) ?? []), i]); });
  for (const [id, idx] of byId) {
    const locked = idx.find((i) => candidates[i].pluginVersion === lock[id]);
    const pick = locked ?? idx.reduce((a, b) =>
      compareVersions(parseVersion(candidates[a].pluginVersion), parseVersion(candidates[b].pluginVersion)) >= 0 ? a : b);
    selected.set(id, pick);
    for (const i of idx) if (i !== pick) state.set(i, { state: 'not-selected' });
  }
  const live = () => [...selected.values()].filter((i) => !state.has(i));
  const target = (d) => selected.get(d.id);
  const inRange = (d) => {
    const t = target(d);
    return t !== undefined && satisfies(candidates[t].pluginVersion, parseRange(d.range), host.allowPrerelease);
  };

  // Phase 3: required edges.
  for (const i of live()) {
    for (const d of candidates[i].dependencies.filter((d) => !d.optional)) {
      if (target(d) === undefined) { reject(i, 'dependency-missing'); break; }
      if (!inRange(d)) { reject(i, 'dependency-version-mismatch'); break; }
    }
  }

  // Phase 4: cycles over edges between live plugins (optional edges count when the target is in range).
  const alive = new Set(live());
  const edges = (i) => candidates[i].dependencies.filter((d) => inRange(d) && alive.has(target(d))).map(target);
  let index = 0; const idxOf = new Map(), low = new Map(), stack = [], onStack = new Set();
  const strong = (v) => {
    idxOf.set(v, index); low.set(v, index); index++; stack.push(v); onStack.add(v);
    for (const w of edges(v)) {
      if (!idxOf.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idxOf.get(w)));
    }
    if (low.get(v) === idxOf.get(v)) {
      const component = [];
      let w; do { w = stack.pop(); onStack.delete(w); component.push(w); } while (w !== v);
      if (component.length > 1) for (const m of component) reject(m, 'dependency-cycle');
    }
  };
  for (const v of alive) if (!idxOf.has(v)) strong(v);

  // Phase 5: a plugin whose required dependency is rejected is rejected, to a fixed point.
  for (let changed = true; changed;) {
    changed = false;
    for (const i of live()) {
      if (candidates[i].dependencies.some((d) => !d.optional && state.has(target(d)))) {
        reject(i, 'dependency-rejected'); changed = true;
      }
    }
  }

  // Resolved plugins disable contributions whose optional dependency is unavailable.
  for (const i of live()) {
    const c = candidates[i];
    const unavailable = new Set(c.dependencies.filter((d) => d.optional && (!inRange(d) || state.has(target(d)))).map((d) => d.id));
    const disabled = c.contributions.filter((k) => (k.dependsOn ?? []).some((id) => unavailable.has(id))).map((k) => k.id).sort();
    state.set(i, disabled.length ? { state: 'resolved', disabledContributions: disabled } : { state: 'resolved' });
  }
  const out = {};
  candidates.forEach((c, i) => { out[key(c)] = state.get(i); });
  return out;
}
function descriptorConsistent(c) {
  const ranges = [c.requires.hostApi, ...c.dependencies.map((d) => d.range), ...c.contributions.map((k) => k.pointApi)];
  if (ranges.some((r) => parseRange(r) === null)) return false;
  const depIds = c.dependencies.map((d) => d.id);
  if (new Set(depIds).size !== depIds.length || depIds.includes(c.pluginId)) return false;
  const contributionIds = c.contributions.map((k) => k.id);
  if (new Set(contributionIds).size !== contributionIds.length) return false;
  const optional = new Set(c.dependencies.filter((d) => d.optional).map((d) => d.id));
  for (const k of c.contributions) {
    if (k.kind === 'command' && !c.commands.includes(k.command)) return false;
    if ((k.dependsOn ?? []).some((id) => !optional.has(id))) return false;
  }
  return true;
}
const resolutionCorpus = readJson(join(repo, 'fixtures', 'resolution', 'cases.json'));
for (const c of resolutionCorpus.cases) {
  for (const k of c.candidates) {
    const { commands, ...descriptor } = k;
    tally('resolution-input', validators['extension-descriptor']({ schemaVersion: '1.0.0', ...descriptor }) ||
      c.id === 'R06-descriptor-cross-references', `${c.id} ${k.pluginId}@${k.pluginVersion} is schema-valid`,
      ajv.errorsText(validators['extension-descriptor'].errors));
  }
  const got = resolve(c);
  const same = JSON.stringify(sortKeys(got)) === JSON.stringify(sortKeys(c.expected));
  tally('resolution', same, c.id, same ? undefined : `got ${JSON.stringify(got)}`);
}

// ---------------------------------------------------------------- canonical JSON (RFC 8785)
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // UTF-16 code units
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
function sortKeys(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ---------------------------------------------------------------- package verification
const DESCRIPTOR = 'plugin-package.json';
const BUNDLE = 'plugin-package.sigstore.json';
function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error('link-refused');
    if (st.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).split(sep).join('/'));
  }
  return out;
}
function verifyPackage(dir, policy) {
  let descriptor;
  try { descriptor = readJson(join(dir, DESCRIPTOR)); } catch { return { outcome: 'schema-invalid' }; }
  if (!validators['package-descriptor'](descriptor)) return { outcome: 'schema-invalid' };
  if (descriptor.mode === 'development' && !policy.allowDevelopment) return { outcome: 'development-refused' };
  if (!descriptor.extension) return { outcome: 'descriptor-invalid' };
  if (descriptor.mode === 'release') {
    const paths = descriptor.files.map((f) => f.path);
    for (let i = 1; i < paths.length; i++) if (!(paths[i - 1] < paths[i])) return { outcome: 'descriptor-invalid' };
    if (!paths.includes(descriptor.manifest) || !paths.includes(descriptor.extension)) return { outcome: 'descriptor-invalid' };
    const folded = paths.map((p) => p.toLowerCase()); // ASCII-only paths, so this is exact in every language
    if (new Set(folded).size !== folded.length) return { outcome: 'path-collision' };
    if (!existsSync(join(dir, BUNDLE))) return { outcome: 'signature-missing' };
    let present;
    try { present = walk(dir).filter((p) => p !== DESCRIPTOR && p !== BUNDLE); } catch { return { outcome: 'link-refused' }; }
    if (paths.some((p) => !present.includes(p))) return { outcome: 'file-missing' };
    if (present.some((p) => !paths.includes(p))) return { outcome: 'unlisted-file' };
    for (const f of descriptor.files) {
      const bytes = readFileSync(join(dir, f.path));
      if (bytes.length !== f.size || sha256(bytes) !== f.sha256) return { outcome: 'digest-mismatch' };
    }
  }
  let manifest, extension;
  try {
    manifest = readJson(join(dir, descriptor.manifest));
    extension = readJson(join(dir, descriptor.extension));
  } catch { return { outcome: 'schema-invalid' }; }
  if (!validators['app-profile-manifest'](manifest) || !validators['extension-descriptor'](extension)) return { outcome: 'schema-invalid' };
  const ids = [descriptor.pluginId, manifest.id, extension.pluginId];
  const versions = [descriptor.pluginVersion, manifest.version, extension.pluginVersion];
  if (new Set(ids).size !== 1 || new Set(versions).size !== 1) return { outcome: 'identity-mismatch' };
  return {
    outcome: descriptor.mode === 'release' ? 'verified' : 'development',
    contentDigest: sha256(Buffer.from(canonical(descriptor), 'utf8')),
  };
}
const packageCorpus = readJson(join(repo, 'fixtures', 'packages', 'cases.json'));
for (const c of packageCorpus.cases) {
  const got = verifyPackage(join(repo, 'fixtures', 'packages', c.package), c.policy);
  const ok = got.outcome === c.expected && (c.contentDigest === undefined || c.contentDigest === got.contentDigest);
  tally('package', ok, c.id, `got ${JSON.stringify(got)}`);
}

// ---------------------------------------------------------------- invocation binding
const isAbsolute = (p) => /^\//.test(p) || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
function bindArgv({ entrypoint, command, config, input, dryRun }) {
  if (!entrypoint.length || input === undefined) return 'refused';
  for (const p of [config, input].filter((p) => p !== undefined))
    if (!isAbsolute(p) || p.includes('\u0000')) return 'refused';
  return [...entrypoint, command, '--output-format', 'json',
    ...(config !== undefined ? ['--config', config] : []), '--input', input, ...(dryRun ? ['--dry-run'] : [])];
}
const invocationCorpus = readJson(join(repo, 'fixtures', 'invocation', 'cases.json'));
for (const c of invocationCorpus.cases) {
  const got = bindArgv(c);
  tally('invocation', JSON.stringify(got) === JSON.stringify(c.expected), c.id, `got ${JSON.stringify(got)}`);
}

// ---------------------------------------------------------------- report
for (const [group, { pass, fail }] of Object.entries(counts)) console.log(`${group.padEnd(18)} ${pass} pass, ${fail} fail`);
if (failures.length) {
  console.error(`\n${failures.length} failure(s):`);
  for (const f of failures) console.error(`  ${f}`);
  process.exit(1);
}
