# Cookbook: adding a Session format version

Use this procedure when persisted Session data requires a new format generation. Read [Session format status](../session-format-status.md) first; the checkout writer is `SESSION_FORMAT_VERSION` in [packages/core/session/src/types.ts](../../packages/core/session/src/types.ts). Let N be the current writer and N+1 the target. A format bump changes the interpretation of persisted events or headers; additive changes that keep the accepted meaning of N stay on N. See [the package checklist](adding-a-package.md), the [format library](../../packages/session/session-format/README.md) and the [V3-to-V4 specification](../../packages/session/session-format-v3-to-v4/README.md) as the complete worked edge.

## 1. Decide whether a new format is required

Bump the generation only when an effective reader/writer discriminator cannot keep older readers safe. Structural changes to headers, event envelopes, event semantics, message roles or reconstruction rules require a new version; fixes that preserve the accepted meaning of N do not. Distinguish the Session format integer from package versions, SQLite schema versions, projection versions and protocol wrapper versions.

Released codecs preserve accepted interpretations. Do not broaden an older codec to accept a newer feature. Same-version logs can contain historical and newer record variants after resume, so readers must distinguish the variants they accept and the next outgoing migration must handle them. Keep the existing released artifacts unchanged when adding the next edge.

## 2. Add the adjacent migration package

Create a library package (not a mounted plugin) under `packages/session/session-format-vN-to-vN+1`. Follow the [package checklist](adding-a-package.md) and the layout of [packages/session/session-format-v3-to-v4/package.json](../../packages/session/session-format-v3-to-v4/package.json).

- Declare the edge in `package.json` under `dsh.sessionFormatMigration`: numeric `from` and `to`, the public `export` entry, and the exported names of the migration object, source codec, target codec, target-header validator and target-artifact restorer.
- Reuse the source codec exported by the preceding edge package; do not copy or redefine it. Export the target codec, target restorer and validators from the new package, and depend on the format machinery via `@hackdevcode/dsh-session-format`.
- Implement `SessionFormatMigration` from [packages/session/session-format/src/types.ts](../../packages/session/session-format/src/types.ts): `migrateHeader(header)`, `validateTargetHeader`, and `createStage(input)` returning an independent streaming stage with `transformEvent`, `transformRun` and `finish`. Emit outputs synchronously; a stage must handle run expansions without materializing a whole artifact. The caller and format chain own scheduling and error propagation.
- Record the conversion rules in the edge package's README: every converted header, event and payload field, exact rename and collision rules, preserved identities/references/inherited cuts, opaque-data policy, refusal cases, and unsupported or deferred behavior. Separate historical conversion rules from native target admission.

## 3. Advance the writer and catalog

1. Set `SESSION_FORMAT_VERSION` to N+1 in [packages/core/session/src/types.ts](../../packages/core/session/src/types.ts), updating the header and event type literals that are tied to `typeof SESSION_FORMAT_VERSION`.
2. Register the edge in [packages/session/session-format-catalog/src/generated.ts](../../packages/session/session-format-catalog/src/generated.ts): add the target codec and migration to the static catalog options, bump `currentVersion`, and update the `restoreCurrent` / `restoreCurrentHeader` / `restoreTransformedCurrent` wiring to the new target codec and validators. Keep the catalog build-static and independent of mounted plugins. Import the edge package directly so historical readability does not depend on Loader composition.
3. Update the catalog's package dependencies, tsconfig references and any child-evidence bindings required by the target edge (the V3-to-V4 `createSessionFormatCatalogWithChildren` path shows the pattern when restoration needs direct child logs).
4. Keep every earlier edge and generated artifact in place; every integer from zero to the new writer must have one adjacent package and one static codec entry.

## Stages and validation

<a id="stages-and-validation"></a>
Each stage invocation creates state for exactly one source artifact. Do not share mutable state between stages or Sessions. `transformEvent`/`transformRun` may emit zero, one or many outputs; `finish` returns the exact target inherited-event cut. An inherited cut is a logical event count, not a physical row count; when a preceding edge changes cardinality, derive the cut from validated seed markers rather than substituting zero. Test seeded multi-hop restoration through the complete chain, not only direct N input.

Implement and document these validation expectations for the new edge:

- **Conversion fidelity.** Replay recorded assistant messages, tool outputs and other inputs through the old and new writers, migrate old output, and compare it with a fresh target writer result before any format-normalizing helper. Mask only documented volatile fields.
- **Preservation.** Keep event ids, coordinates, surface references, message identity and fields outside the documented mapping; preserve ignorable plugin records best-effort under their namespace and state any record the target cannot carry.
- **Refusal.** Validate target semantics and reject malformed inputs, unknown required events and unsupported structural cases. A refused conversion must leave the source artifact intact and publish no partial successor.
- **Determinism and isolation.** Repeated restores produce identical output; concurrent stages with different inputs do not interfere; malformed rows fail at the right stage; the source path, bytes and inode remain unchanged when a historical Session is opened for read.
- **Publication.** Header-only reads validate and migrate metadata without reading bodies or publishing. Write open verifies and publishes the successor only through the persistence owner's exclusive verified publication path; a newer or invalid generation must never fall back to an older file.
- **Persistence acknowledgement.** Update every current-version consumer: Session creation/restoration, JSONL file selection and publication in [packages/session/session-persistence-jsonl/README.md](../../packages/session/session-persistence-jsonl/README.md), projection/cache generation identity, replay/snapshot normalization, SDK recordings and generated catalogs. The owner must accept the new generation, acknowledge migrated headers and records, and write only the new writer constant. Keep literal historical versions in released codecs and fixtures.

## 4. Verify the integrated change

Add focused tests in the new edge package and the catalog/session packages. Run the relevant direct checks from the repository root (substitute the new package path):

```sh
pnpm run typecheck
pnpm run lint
pnpm exec vitest run packages/session/session-format-vN-to-vN+1/tests packages/session/session-format-catalog/tests packages/session/session-format/tests
pnpm run doc-sync
pnpm run test:docs
```

Also run the persistence and JSONL tests that select the current generation, plus replay and snapshot tests affected by the diff. Update [docs/session-format-status.md](../session-format-status.md) and [docs/persistence-catalog.md](../persistence-catalog.md) through their owners; do not advance the published release record until a product release actually ships the new writer and its tag is verified. Leave the previous generation's snapshots and historical fixtures intact.
