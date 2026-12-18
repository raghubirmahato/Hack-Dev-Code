# Documentation standards

This directory and the package READMEs are the repository's current-state documentation. Follow these rules when writing, moving, or reviewing Markdown; the [dsh-prose-standard skill](../.agents/skills/dsh-prose-standard/SKILL.md) owns detailed coverage requirements, and [defensive-patterns](defensive-patterns/README.md) and [core-guidelines](core-guidelines/README.md) own review standards for code and prose.

## Ownership and one home

- Every fact has one owning document. An owning package README defines its package's configuration, service API, failures and model-visible effects; `docs/subsystems/*.md` carry generated Cordis API, type signatures and subsystem semantics; `docs/architecture.md` owns the system map and extension-point routing; `docs/development.md` and `docs/testing.md` own contributor workflow and test policy.
- Other documents link to the owner instead of copying its tables or schemas. A short local summary may repeat an essential contract fact, but it must not become a second source of truth.
- Reference pages describe the checkout's current behavior. Do not leave stale alternatives, speculative futures, or "by default" claims that no longer match the code. Put incident history in `docs/postmortem/` and durable decision history in Agent Notes, which are linked rather than duplicated.
- A new package gets a README and, when it contributes a subsystem surface or notable architecture rule, an owning subsystem page or architecture entry. Use [the package checklist](cookbook/adding-a-package.md) and the [subsystem index](subsystems/README.md).

## Writing rules

- **Lightweight routine path.** For a routine edit, change the owning source or document directly, preserve every factual proposition (actor, condition, ordering, modality, negative guarantee and consequence), update affected generated derivatives from their source, and run the relevant checks. Do not create a planning record for an ordinary clarification or link fix.
- **Write for the reader who must act.** State what must hold, who owns it, the failure mode and the boundary. Prefer concrete names, commands and type anchors over adjectives. Remove repetition and narration only when every factual clause survives.
- **English only.** Code, comments, UI text, documentation and test data are written in English. Use ASCII punctuation where practical; match surrounding typography.
- **Code blocks carry a language.** Use `ts`, `tsx`, `json`, `yaml`, `sh`, `text` or `mermaid` as appropriate. Mark illustrative pseudo-code `ts ignore-check` so documentation type-checking skips it where that convention is used.
- **Type declarations are copied verbatim.** Subsystem pages quote generated or `ts type-equiv` declarations from the owning source; never paraphrase a type signature or hand-edit between generated markers. Fix the source JSDoc/type and regenerate the affected catalog or subsystem section.
- **Commands must exist.** Before adding a command, verify it in the root `package.json` or workspace script list, and state only what it actually checks. Do not cite removed scripts or assume a verifier exists because a similar one is mentioned elsewhere.
- **No dormant names.** Name packages, exports, files and commands as they exist in this checkout. When a historical document referenced an absent artifact, describe the concept or link the current owner instead of preserving a dead path.

## Generated files and catalogs

Generated regions are maintained from their owning source. Edit the source (JSDoc, schema, package manifest, config type or plugin registration), regenerate, and include the resulting files:

| Artifact | Source / command |
|---|---|
| `docs/tool-catalog.md` | Tool definitions and descriptions; `pnpm run gen-tool-catalog`, checked by `pnpm run verify-tool-catalog` |
| `docs/config-catalog.md` | Package `Config` schemas and JSDoc; `pnpm run gen-config-catalog`, checked by `pnpm run verify-config-catalog` |
| `docs/persistence-catalog.md` | Durable Session event declarations; `pnpm run gen-persistence-catalog`, checked by `pnpm run verify-persistence-catalog` |
| `docs/subsystems/*.md` Cordis API regions | `pnpm run gen-cordis-catalog`, checked by `pnpm run verify-cordis-catalog` |
| `tsconfig.base.json` package aliases | `pnpm run gen-tsconfig-paths` |
| CLI help and client/plugin catalogs | `pnpm run gen-cli-help`, `pnpm run gen-client-catalog`, `pnpm run gen-plugin-packages` as applicable |

Use `pnpm run doc-sync` for the documentation synchronization gates and `pnpm run test:docs` for the documentation test profile. `pnpm run doc-typecheck` type-checks referenced documentation projects. Package README shape is enforced by `pnpm run verify-package-meta`, `pnpm run verify-package-readme-summaries`, `pnpm run verify-package-readme-model-experience`, `pnpm run verify-package-readme-limitations` and `pnpm run verify-package-paths`; see [development.md](development.md) and [testing.md](testing.md). Do not hand-edit generated sections or silently omit a regenerated file whose diff belongs to your change.

## Links and anchors

- Use relative Markdown links for repository files and pages, and verify that the target path exists. Link the owning file for a symbol instead of reproducing its implementation.
- Link an anchor only when the heading or explicit `<a id="...">` exists in the target. Preserve explicit anchors that external notes or subsystem references cite, even when a heading changes.
- Do not link to absent `.agents/notes/**` or `.agents/skills/**` targets; state the rule directly or link the owning current document. Never invent an Agent Note or skill to satisfy a link.
- External URLs are allowed in prose when they are the owning reference, but internal guidance should resolve inside the repository. Keep local paths relative to the document's directory.
- No bare "see above/below" for important contracts; name the section or link its heading.

## Moving and deleting documentation

When a document moves, update inbound links to the new path and leave a redirect only if the old path is a public entry point. When behavior is removed, delete or rewrite the stale documentation in the same change; do not leave a historical appendix in a current-state reference. Archived or incident content belongs in postmortems or Agent Notes with its status stated at the top.
