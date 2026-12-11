# App-Extension Profile

| Field           | Value                                                                 |
| --------------- | --------------------------------------------------------------------- |
| Profile version | 1.1.0                                                                 |
| Status          | Accepted — see `adr/ADR-005` and, for 1.1, `adr/ADR-006`              |
| Applies to      | A plugin that extends a desktop or service application through a host |
| Schemas         | `app-profile-manifest`, `extension-descriptor`, `package-descriptor`  |

`04-plugin-contract.md` was written for one kind of host: an automation runner that invokes a
plugin, collects an envelope, and moves on. An application that loads plugins needs more than that.
It needs to know which version of _its own_ API a plugin was written against, where in the
application each plugin contributes, which other plugins it needs, and whether the bytes on disk are
the bytes that were released. This profile adds those, and nothing else.

A profile is a set of additional rules a host evaluates on top of the baseline contract. It is
opt-in per plugin and per host: **a plugin without an `extension.json` is a baseline plugin, and
nothing in this document applies to it.** The reference manifest in `examples/plugin.yaml` is such a
plugin, and it stays valid.

Everything in `04` still holds. Where this document says nothing, `04` is the rule.

## What the profile adds

| Need                                     | Where it lives                                                     |
| ---------------------------------------- | ------------------------------------------------------------------ |
| Compatibility with the application's API | `extension.json` `requires`, in place of `minimumAutomatorVersion` |
| Contributions to extension points        | `extension.json` `contributions`                                   |
| Plugin dependencies                      | `extension.json` `dependencies`                                    |
| Declared input and output per command    | `schemas/app-profile-manifest.schema.json`                         |
| How a host passes input to a process     | `04-plugin-contract.md`, Invocation                                |
| Verifying a package that is not an image | `plugin-package.json`, below                                       |

## Manifest requirements

A manifest under this profile validates against `schemas/app-profile-manifest.schema.json`: the
baseline `plugin-manifest` 1.0.0 schema, plus **every command declares `inputSchema` and
`outputSchema`**.

The baseline leaves both optional, and it stays that way. Requiring them in `plugin-manifest` would
make existing valid manifests invalid, which is a major version under the compatibility rules in
`04`. A profile can require them because no existing plugin is under it.

`compatibility.minimumAutomatorVersion` is neither required nor evaluated by an application host. It
names one host; `requires.hostApi` names whichever host the plugin extends. The manifest schema's
`compatibility` object is closed, so the profile does not add a key to it.

## Extension descriptor

Normative definition: `schemas/extension-descriptor.schema.json`. The file is `extension.json`, next
to the manifest.

```json
{
  "schemaVersion": "1.0.0",
  "pluginId": "sample.report-tools",
  "pluginVersion": "1.2.0",
  "requires": {
    "hostId": "sample",
    "hostApi": ">=1.0.0 <2.0.0",
    "pluginContractProfile": "1.0.0"
  },
  "dependencies": [{ "id": "sample.charts", "range": ">=1.0.0", "optional": true }],
  "contributions": [
    {
      "id": "summary",
      "point": "sample.report",
      "pointApi": ">=1.0.0 <2.0.0",
      "kind": "command",
      "command": "summarize"
    },
    {
      "id": "chart-summary",
      "point": "sample.report",
      "pointApi": ">=1.0.0 <2.0.0",
      "kind": "command",
      "command": "chart",
      "dependsOn": ["sample.charts"]
    }
  ]
}
```

**Every object except `metadata` is closed.** In the manifest, an unknown descriptive field is
ignored so old hosts keep working. Nothing in this descriptor is descriptive: each field changes
whether a plugin activates or what it is allowed to contribute, so an ignored field would be a
silently wrong decision. That is the reasoning behind refusing unknown fields under `capabilities`,
applied to the whole document. The cost is that a new field needs a new descriptor minor and hosts
that understand it.

### Identity

A plugin is identified by `pluginId`, `pluginVersion`, and its verified content digest (see
[Package descriptor](#package-descriptor)). A contribution is identified by `pluginId/id`.

`pluginId` and `pluginVersion` must equal the manifest's `id` and `version`. A disagreement is
`identity-mismatch`, found when the package is verified, so resolution never sees one.

### Requirements

- `hostId` names the application. A host with another ID rejects the plugin.
- `hostApi` is a [version range](#version-ranges) over the host's own API version.
- `pluginContractProfile` is the version of this profile. A host supports a plugin's profile when
  the majors are equal and the plugin's minor is no higher than the host's. Patch is ignored.
  Profile 1.1 changed only the package descriptor, whose own `schemaVersion` carries the change, so
  a plugin may keep declaring 1.0.0 here. A 1.0 host refuses a package that needs 1.1 when it
  verifies the package, with `schema-invalid`, before it compares profiles.

### Contributions

A contribution places one thing at one extension point. The host registers each point with an ID, an
API version, and the kinds it accepts; the plugin names the point, a range over its API, and a kind.

| Kind      | Field     | Meaning                                                                                                                                                                |
| --------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command` | `command` | A manifest command ID. Its input and output schemas are the manifest's; the descriptor never restates a schema path, so the two cannot disagree.                       |
| `data`    | `data`    | A JSON document in the package, validated against the schema the host registered for the point. No plugin code runs, and the document carries no authority of its own. |

The set of kinds is closed. A host cannot handle a kind it does not know, so an unknown kind is
refused, the same rule as an unknown runtime type. A user-interface contribution in this version is
a `data` contribution to a point the host defines: a descriptor the host renders, never plugin code
running in the host's process.

Point IDs have at least two dot-separated segments, the first naming the host: `sample.report`.

### Dependencies

A dependency is another plugin: `id`, `range`, and `optional` (default `false`). Libraries a runtime
loads privately are a different graph and never appear here.

An optional dependency never makes a plugin unavailable. A contribution that needs one names it in
`dependsOn`, and only that contribution is disabled when the dependency is unavailable. A
contribution that names a required dependency, or an ID that is not a declared optional dependency,
makes the descriptor invalid: an unconditional contribution cannot depend on something optional.

## Version ranges

One grammar, shared by `hostApi`, `pointApi`, and `dependencies[].range`, so that every host
implementation matches the same strings the same way:

```text
range      = comparator *( " " comparator )
comparator = [ ">=" / "<=" / ">" / "<" / "=" ] release
release    = major "." minor "." patch        ; SemVer 2.0.0 numeric identifiers
```

- All comparators must hold. A bare version means `=`.
- Comparator versions are release versions: no prerelease and no build metadata.
- There is no caret, tilde, wildcard, hyphen range, or `||`. Each has a meaning that differs between
  ecosystems, and a host written in .NET and one written in Node.js must not disagree about whether
  a plugin loads.
- Precedence is SemVer 2.0.0 section 11. Build metadata is ignored.
- **A prerelease version matches nothing unless the host has opted in**, per host, by policy. With
  opt-in, it is compared by plain precedence, so `<2.0.0` admits `2.0.0-rc.1`. That is the reason
  opt-in is explicit.
- A range that matches nothing, such as `>2.0.0 <1.0.0`, is valid and matches nothing.

The schema pattern and this grammar accept exactly the same strings. `fixtures/semver-range/` is the
shared corpus: matches, precedence order, and strings the grammar refuses.

## Resolution

A host resolves the whole discovered set before any plugin code runs. Resolution is deterministic:
the same set, lock, and host produce the same result in every implementation.

### States

Every discovered candidate ends in one of three states:

| State          | Meaning                                                             |
| -------------- | ------------------------------------------------------------------- |
| `resolved`     | Selected and activatable. May list contributions it disabled.       |
| `not-selected` | Acceptable, but another version of the same ID was selected.        |
| `rejected`     | Not activatable, with exactly one reason code from the table below. |

A rejection affects only the rejected plugin and plugins that require it. Everything else resolves.

### Order of evaluation

A candidate is rejected for the **first** failing rule in this order. The order is normative,
because two hosts that report different reasons for the same set disagree about the contract.

1. **Per candidate**, in this order: `duplicate-identity`, `descriptor-invalid`, `host-mismatch`,
   `profile-unsupported`, `host-api-unsupported`, `prerelease-refused`, then for each contribution
   in order `point-unknown`, `point-api-unsupported`, `kind-not-allowed`.
2. **Selection.** One version per ID among the candidates that passed step 1: the version the lock
   names, if it is one of them; otherwise the highest. The others are `not-selected`.
3. **Required dependencies**, in declared order: `dependency-missing` when no version of the ID is
   selected, `dependency-version-mismatch` when the selected version is outside the range.
4. **Cycles.** Among plugins not yet rejected, with an edge for every dependency whose selected
   version is in range and not rejected — optional edges included, because they order activation —
   every member of a cycle is rejected `dependency-cycle`.
5. **Propagation.** A plugin with a required dependency that is rejected is rejected
   `dependency-rejected`, repeated until nothing changes.

A resolved plugin then disables each contribution whose `dependsOn` names an optional dependency
that is missing, out of range, or rejected.

**Selection does not search.** The highest acceptable version is selected even if a lower one would
satisfy a dependent, and the dependent is rejected. A solver that backtracks finds more solutions
and reports them less predictably; a lock entry is how an operator pins the lower version. See
ADR-005.

### Reason codes

| Code                          | Meaning                                                             |
| ----------------------------- | ------------------------------------------------------------------- |
| `duplicate-identity`          | Two packages claim the same ID and version. Both are rejected.      |
| `descriptor-invalid`          | A rule in [Descriptor consistency](#descriptor-consistency) fails.  |
| `host-mismatch`               | `requires.hostId` is another application.                           |
| `profile-unsupported`         | The host does not support `requires.pluginContractProfile`.         |
| `host-api-unsupported`        | The host's API version is outside `requires.hostApi`.               |
| `prerelease-refused`          | A prerelease plugin, and the host has not opted in.                 |
| `point-unknown`               | A contribution names a point the host has not registered.           |
| `point-api-unsupported`       | The point's API version is outside the contribution's `pointApi`.   |
| `kind-not-allowed`            | The point does not accept the contribution's kind.                  |
| `dependency-missing`          | No version of a required dependency is selected.                    |
| `dependency-version-mismatch` | The selected version of a required dependency is outside its range. |
| `dependency-cycle`            | The plugin is a member of a dependency cycle.                       |
| `dependency-rejected`         | A required dependency is rejected.                                  |

Package verification has its own codes, in [Package verification](#package-verification).

### Descriptor consistency

Rules the schema cannot express, all `descriptor-invalid`:

- Every range parses under the grammar above.
- Contribution IDs are unique, and dependency IDs are unique.
- A plugin does not depend on itself.
- A `command` contribution names a command the manifest declares.
- Every `dependsOn` entry names a declared optional dependency.

`fixtures/resolution/` is the shared corpus. Each case is a host, an optional lock, a set of
candidates, and the state and reason a conforming host reports for each.

### Lock

The host records each resolution in a lock: for every resolved plugin, its exact version, content
digest, selected runtime, and granted capabilities. Activation reads the lock, not the directory, so
an install that has not been committed to the lock is never loaded. The lock file's format belongs
to the host; its content is the contract.

## Package descriptor

Normative definition: `schemas/package-descriptor.schema.json`. The file is `plugin-package.json` at
the package root, and a release package carries its Sigstore bundle beside it as
`plugin-package.sigstore.json`.

This is the non-OCI counterpart of an image digest and manifest attestation in `adr/ADR-004`. An
image is addressed by digest, and the registry guarantees the bytes; a directory has neither, so the
descriptor lists every file with its size and SHA-256, and the signature covers the descriptor.

```json
{
  "schemaVersion": "1.0.0",
  "pluginId": "sample.report-tools",
  "pluginVersion": "1.2.0",
  "mode": "release",
  "manifest": "plugin.json",
  "extension": "extension.json",
  "files": [
    { "path": "bin/report-tools", "size": 52, "sha256": "…" },
    { "path": "extension.json", "size": 384, "sha256": "…" },
    { "path": "plugin.json", "size": 610, "sha256": "…" }
  ]
}
```

- `files` lists **every regular file** in the package except the descriptor and its bundle, sorted
  by path in ordinal order, with no two paths equal after ASCII case folding. A file that is present
  and unlisted is as much a failure as one that is listed and absent.
- Paths are a portable ASCII subset with forward slashes — the schema's `packagePath` — so that a
  case-collision check and a containment check give the same answer in every language and on every
  file system. A segment is letters, digits, and `. _ + - @`, and does not end in a dot.
- `@` arrived in descriptor schema 1.1.0, so a package can carry a scoped npm dependency at
  `node_modules/@scope/name` (see `adr/ADR-006`). A descriptor that lists a path containing `@`
  declares `schemaVersion` 1.1.0 or later, and the schema refuses one that declares 1.0.x, so a 1.0
  host and a 1.1 host give the same answer for every 1.0 descriptor. Some tools read an argument
  that starts with `@` as a response file. The paths a host passes itself, `--config` and `--input`,
  are absolute (see `04-plugin-contract.md`), so they never start with `@`. An `entrypoint` element
  is passed as declared, so a plugin that writes one starting with `@` gets its runtime's reading of
  it.
- The manifest is JSON in a package. YAML is an authoring format; two YAML parsers can disagree, and
  the verified bytes must be the ones the host reads.
- The **content digest** is the SHA-256 of the descriptor's canonical JSON. Identity is ID, version,
  and content digest; the lock records the digest, and a host checks it again at run time.
- **The descriptor never states a trust level.** Trust is established by verification against the
  operator's policy. A `trustLevel` in `metadata` is ignored, and one anywhere else fails the
  schema.

### Canonical JSON

Canonical JSON in this contract is RFC 8785, the JSON Canonicalization Scheme: object members sorted
by UTF-16 code units, no insignificant whitespace, ECMAScript number and string serialization. It is
what `04` means by "canonical-JSON manifest", and it is the form that is hashed and signed here.

### Signing

The release workflow signs the descriptor's canonical JSON with cosign, keyless by default, and
writes the bundle beside it. The bundle carries the certificate and the transparency-log inclusion
proof, so a host verifies it **offline** against its pinned Sigstore trusted root. The air-gapped
key pair from ADR-004 works the same way, with the public key pinned in its place.

Trust levels, the allowlist, revocation, and when verification runs are ADR-004's, unchanged.

### Development mode

`mode: "development"` is a package an operator points a host at while building it. It is stated in
the descriptor, never inferred from a path or a missing file, so a development package cannot be
mistaken for a verified release.

- `files` is optional, and file and signature verification are skipped and **recorded as skipped**,
  as the development-local trust level in ADR-004 requires.
- Schema validation, descriptor consistency, and identity checks still run.
- A host may refuse development packages by policy — for example in a production or elevated session
  — and reports `development-refused`.

### Package verification

A host verifies a package at install, and at activation by comparing its content digest with the
lock. A failure is reported with the first failing code, in this order:

| Code                  | Meaning                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `schema-invalid`      | The descriptor fails its schema.                                                         |
| `development-refused` | A development package, and policy refuses them.                                          |
| `descriptor-invalid`  | No `extension`; or, in a release, `files` unsorted or missing the manifest or extension. |
| `path-collision`      | Two listed paths are equal after ASCII case folding.                                     |
| `signature-missing`   | A release package without `plugin-package.sigstore.json`.                                |
| `link-refused`        | The package contains a symbolic link, junction, or hard-linked file.                     |
| `file-missing`        | A listed file is absent.                                                                 |
| `unlisted-file`       | A file is present and not listed.                                                        |
| `digest-mismatch`     | A file's size or SHA-256 differs from its entry.                                         |
| `schema-invalid`      | The manifest fails `app-profile-manifest`, or the extension descriptor fails its schema. |
| `identity-mismatch`   | Descriptor, manifest, and extension descriptor disagree on ID or version.                |
| `signature-invalid`   | The bundle does not verify, or the signer is not allowed by policy.                      |

Enumeration is bounded and passive: the host walks the package directory without following links,
without executing anything, and without reading a file larger than its entry says. A path that
resolves outside the package after canonicalization is `link-refused`, whatever the file system
calls it.

`fixtures/packages/` is the shared corpus for the structural part. Real Sigstore material cannot be
committed as a fixture without a live signing identity, so `signature-invalid` is tested by each
host against bundles it produces, and the corpus reports it as outside its scope.

## Installation

A host installs a verified package into an **immutable, versioned directory** and makes it active by
atomically replacing the lock, never by changing files in place. A failed install leaves the
previous lock, and therefore the previous active set, untouched. A development package is recorded
in the lock as development, with its path, so it is never confused with an installed release.

## Conformance

`17-conformance.md` specifies the app-profile checks on packages and the shared corpora every host
must pass. `build/contract-check` runs the corpora against a reference implementation of these
rules, which is what shows the corpora are consistent with this document.
