# Session format version and release status

## Summary

This page separates the current checkout writer from the published format generations. The code constant is authoritative; package versions, codec export names and fixture filenames are not.

- **Checkout writer:** `SESSION_FORMAT_VERSION = 4` in [packages/core/session/src/types.ts](../packages/core/session/src/types.ts). Every new Session header and canonical event written by this checkout is format version 4.
- **Published generations checked:** tags `dsh-v0.2.0-rc.2`, `dsh-v0.2.2-rc.5`, `dsh-v0.2.3-alpha.3` and `dsh-v0.3.0-rc.1` each contain `SESSION_FORMAT_VERSION = 4` in the same source file. Alpha, beta, and release-candidate product tags are published artifacts, so their persisted format is a compatibility obligation; a GitHub prerelease flag does not make Session data disposable.
- **V4 compatibility:** V4 is the current finalized generation. Additive changes that preserve the accepted V4 meaning may remain on V4 when downstream readers and tests tolerate them; a schema change that alters interpretation requires a new header version and an adjacent conversion package rather than reusing the V4 transition. See [adding a session format version](cookbook/adding-a-session-format-version.md) for the change sequence.

<a id="finalization-record"></a>
## Finalization record

```yaml session-format-finalization
latestFinalizedVersion: 4
```

The accepted V4 baseline is the format written by this checkout. The historical V3 vocabulary is documented by the V3-to-V4 transition package linked below and must not be changed by V4 additions. When a format bump is implemented, update the writer constant and its adjacent codec/catalog packages together; do not advance this finalization record before the implementation and its compatibility proof are complete.

## Related packages and documentation

- [packages/core/session/src/types.ts](../packages/core/session/src/types.ts) — owns `SESSION_FORMAT_VERSION` and the Session event/header types.
- [packages/core/session/README.md](../packages/core/session/README.md) — Session service, log replay and persistence behavior.
- [packages/session/session-format-catalog/README.md](../packages/session/session-format-catalog/README.md) — static first-party format codec and migration catalog.
- [packages/session/session-format/README.md](../packages/session/session-format/README.md) — adjacent Session format migration machinery.
- [packages/session/session-format-v3-to-v4/README.md](../packages/session/session-format-v3-to-v4/README.md) — V3 to V4 streaming migration and validation.
- [docs/persistence-catalog.md](persistence-catalog.md) — generated durable event catalog.
- [docs/subsystems/session.md](subsystems/session.md) — Session subsystem reference.

## Updating the record

When a format bump is implemented, change `SESSION_FORMAT_VERSION`, add the adjacent conversion package and register it with the catalog, and update the affected persistence documentation in the same change. Advance the published record only after verifying that a product release actually ships the new writer and checking the tag's value of `SESSION_FORMAT_VERSION`. Never lower the record on the development trunk.
