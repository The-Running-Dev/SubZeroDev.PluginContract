# ADR-005: An App-Extension Profile Beside the Baseline Contract

## Status

Accepted

## Context

The contract was written for one host, the Automator, which invokes a plugin, reads an envelope, and
moves on. Applications now want to load plugins too — the first is a desktop disk cleaner that
becomes a shell over bundled plugins and data packs — and the contract leaves five things an
application needs undefined:

1. **Compatibility.** `compatibility.minimumAutomatorVersion` is required and names one host. An
   application has its own API version and its own extension points, and nothing in the manifest can
   say which of them a plugin was written for.
2. **Contributions and dependencies.** There is no way to say where in an application a plugin
   contributes, or which other plugins it needs.
3. **Input.** "All inputs normalize into one command input object", but how that object reaches a
   process is not specified, so every host would invent an argument shape.
4. **Distribution outside OCI.** ADR-004 verifies an image by digest and a signed manifest
   attestation. A plugin shipped as a directory — inside an installer, a NuGet package, an npm
   package — has no digest and no registry, so nothing binds the bytes on disk to what was signed.
5. **Declared schemas.** `inputSchema` and `outputSchema` are optional. An application that renders
   a command's input and output cannot work with a command that declares neither.

Every fix that changes `plugin-manifest` breaks something. Requiring the schemas makes valid
manifests invalid; replacing `minimumAutomatorVersion` breaks the Automator; adding a key under
`compatibility` is refused by its closed schema. Each is a major version of a contract that every
existing plugin pins.

## Decision

### A profile, not a new manifest version

Add an **app-extension profile**, versioned on its own (1.0.0), and specified in
`05-app-extension-profile.md`. It adds rules on top of the baseline; it removes none. A plugin opts
in by shipping an `extension.json`, and a host opts in by implementing the profile. A plugin without
`extension.json` is a baseline plugin and is unaffected.

The profile's manifest schema is the baseline schema plus one constraint — every command declares
`inputSchema` and `outputSchema` — expressed as `allOf` over a reference to `plugin-manifest` 1.0.0.
The baseline schema is not edited.

### A sidecar descriptor

`extension.json` carries what the manifest cannot: the host ID, a range over the host's API, the
profile version, plugin dependencies, and contributions to extension points. It refers to manifest
commands by ID and never restates their schemas, so the two cannot disagree.

**It is closed everywhere except `metadata`.** Every field in it decides whether a plugin activates
or what it may contribute; an ignored field would be a silently wrong activation decision.

### One range grammar

Space-separated comparators over release versions: `>=`, `>`, `<=`, `<`, `=`, or a bare version. No
caret, tilde, wildcard, hyphen range, or `||`. Prerelease versions match only where the host opts
in.

### Deterministic resolution without search

One version per plugin ID: the version the lock names, if acceptable, otherwise the highest
acceptable. Rejections carry one reason code, chosen by a normative evaluation order, so two hosts
report the same reason for the same set. A required dependency that is missing, out of range,
rejected, or in a cycle rejects its dependents; an optional one disables only the contributions that
name it.

### A signed package descriptor for directory distribution

A package root holds `plugin-package.json`, listing every file with its size and SHA-256, and a
release carries a cosign bundle beside it. The content digest is the SHA-256 of the descriptor's
canonical JSON, which this decision defines as RFC 8785. Verification is offline against a pinned
trusted root — ADR-004's trust model applied to a directory instead of an image. Development mode is
declared in the descriptor, skips file and signature checks, records that it did, and can be refused
by policy.

### Shared corpora

Ranges, resolution, package verification, and invocation each get a fixture corpus under `fixtures/`
with expected outcomes. Every host implementation runs the same corpora, and a reference
implementation in `build/contract-check` runs them in this repository's CI so the corpora and the
prose cannot drift.

## Consequences

- An application can host plugins without the Automator and without a private loader, and the
  Automator is untouched.
- Existing manifests, plugins, and hosts keep working unchanged; nothing in the baseline moves.
- The contract now has two documents a host may implement. A host must state which profile versions
  it supports, and a plugin under the profile is checked against both.
- **Closed documents cost a version for every new field.** Adding a contribution kind or a
  descriptor field is a profile minor, and hosts that do not know it refuse plugins that use it.
  That is the intended direction of failure, but it is friction.
- **No backtracking means some satisfiable sets are rejected.** If the highest version of a library
  is out of range for one dependent, that dependent is rejected even though a lower version would
  have worked. The operator resolves it with a lock entry. The trade is predictability for
  completeness.
- Package verification reads every file at install. Large packages pay for that once; activation
  compares the content digest with the lock instead of rehashing.
- `signature-invalid` cannot be covered by a committed fixture, because a real Sigstore bundle needs
  a live signing identity. Each host tests it against bundles it signs itself.

## Alternatives considered

**Extend `compatibility` in the manifest.** The obvious place for a host API range. Rejected: the
object is closed and `minimumAutomatorVersion` is required, so either change is a major version of
the baseline for a feature most plugins do not use.

**Caret and tilde ranges.** Familiar from npm. Rejected: their meaning below 1.0.0 differs between
ecosystems, and the profile exists so that a .NET host and a Node.js host make the same decision
about the same plugin. Explicit comparators say the same thing with nothing to interpret.

**Schema paths in the sidecar.** Let `extension.json` name each contribution's input and output
schema directly. Rejected: the manifest already declares them, and two declarations of one fact
eventually disagree.

**Open documents with ignored unknown fields.** Matches the baseline's forward compatibility for
descriptive metadata. Rejected: nothing in `extension.json` is descriptive, and the baseline already
refuses unknown fields where a misunderstanding is a security failure.

**A backtracking solver.** Finds a solution whenever one exists. Rejected for version 1: its answer
depends on search order, it is hard to explain in a rejection message, and two implementations of it
agree only if they share the solver. A lock covers the cases it would solve.
