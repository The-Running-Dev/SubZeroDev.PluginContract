# ADR-006: `@` in Package Paths

## Status

Accepted

## Context

The package descriptor in `05-app-extension-profile.md` lists every file in a package, and each path
must match `packagePath`: segments of letters, digits, and `. _ + -`. The alphabet is narrow on
purpose. Every character in it is ASCII and has no case variant beyond A–Z, and none is special to
Windows, so a case-collision check and a containment check give the same answer in .NET, Node.js,
and on every file system.

The first Node.js plugin built under the profile could not list its own dependencies. npm installs a
scoped package at `node_modules/@scope/name`, and the kit that plugins are written with is itself
scoped. The workaround was to install the kit under an unscoped alias, or to bundle it, and either
one has to be explained to every plugin author and repeated for every other scoped dependency they
use. The restriction was protecting nothing in this case: `@` is ASCII, has no case variant, and is
legal in a file name on Windows, macOS, and Linux.

## Decision

Add `@` to the `packagePath` alphabet, anywhere in a segment, in package descriptor schema 1.1.0 and
app-extension profile 1.1.0. Every other rule stays: no leading or trailing slash, no segment ending
in a dot, no Windows device name, no two paths equal after ASCII case folding.

The schema's `$id` moves to `package-descriptor/1.1.0/…`, so a reference pinned to 1.0.0 still names
the 1.0.0 rules.

A descriptor that lists a path containing `@` declares `schemaVersion` 1.1.0 or later. The schema
refuses `@` in a descriptor that declares 1.0.x, so a 1.0.x descriptor gets the same answer from a
1.0 host and a 1.1 host.

## Consequences

- A Node.js plugin ships its installed `node_modules` as it is, scoped packages included, with no
  alias and no bundler.
- **A 1.0 host refuses a package that uses `@`,** with `schema-invalid` when it verifies the
  package, not `host-mismatch` when it compares profiles. ADR-005 meant a host to refuse what a
  minor it does not know adds, and it still does, but the descriptor's `schemaVersion` carries the
  signal, not `pluginContractProfile`. A 1.0 host accepts a 1.1.0 descriptor with no `@`, since its
  pattern admits any 1.x, and the two schemas agree on such a descriptor.
- **`@` at the start of an argument means something to some tools.** `dotnet`, `javac`, `gcc` and
  others read `@file` as a response file. The paths a host passes itself, `--config` and `--input`,
  are absolute, so they never start with `@`. An `entrypoint` element is passed as declared, and one
  starting with `@` was already possible under 1.0; the profile now says so, and leaves it to the
  plugin.
- The extension descriptor and the manifest schemas are unchanged at 1.0.0. A plugin does not have
  to declare `pluginContractProfile` 1.1.0 to use `@` paths, because the descriptor's own version
  carries the change.
- The shared corpora gain a schema-valid descriptor with a scoped path, four schema-invalid ones
  (`@` under 1.0 in a file path and in `manifest`, a segment ending in a dot after `@`, and `#`,
  which is still refused), and two packages: one that verifies with a scoped directory and one
  refused for declaring 1.0.0.

## Alternatives considered

**Keep the alphabet and document the alias.** No contract change. Rejected: every Node.js plugin
author meets it, and the alias covers only the kit, not the author's other scoped dependencies.

**Allow `@` only as the first character of a segment.** Matches npm's use exactly. Rejected: the
narrower rule protects against nothing the wider one exposes, since `@` has no meaning to a file
system anywhere in a name, and it makes the pattern harder to read and to implement identically.

**Widen the 1.0.0 schema in place.** No new version. Rejected: the `$id` is version-pathed so that a
published schema never changes under a pinned reference, and a 1.0 host would refuse what a host on
the edited schema accepts, for the same declared version.

**Percent-encode or escape `@` in the descriptor.** Keeps the alphabet. Rejected: the listed path
would no longer be the path on disk, and every host would need the same decoder, which is a second
way to disagree.
