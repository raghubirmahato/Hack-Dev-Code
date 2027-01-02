---
kind: upgrade-guide
description: "Cordis renames the Plugin type and namespace to Component, and IM core re-exports the Cordis Component type."
---

# Cordis Component type

English | [中文](guide.zh.md)

## Change

`@hackdevcode/cordis` exports `Component` where it previously exported `Plugin`. The namespace members keep their names: `Component.Function`, `Component.Constructor`, `Component.Object`, `Component.Base`, `Component.Transform`, and `Component.Runtime` replace the `Plugin.*` types. `Plugin` is no longer exported. This type rename does not affect `ctx.use()` or the deprecated `ctx.plugin()` alias.

This affects TypeScript consumers that import the Cordis entrypoint type or annotate plugin values with `Plugin` or `Plugin.*`.

`@hackdevcode/cordis-plugin-im-core` now re-exports Cordis's `Component` type where it previously re-exported the JSX `Component` type from `@hackdevcode/satori-element`. Code that imports a JSX `Component<Props>` from IM core must use `@hackdevcode/satori-element` instead.

## Migration

1. Replace type imports from `@hackdevcode/cordis`: `import type { Plugin } from '@hackdevcode/cordis'` becomes `import type { Component } from '@hackdevcode/cordis'`.
2. Replace qualified types such as `Plugin.Object<Config>` and `Plugin.Runtime` with `Component.Object<Config>` and `Component.Runtime`.
3. If you import the JSX `Component` type from `@hackdevcode/cordis-plugin-im-core`, import it from `@hackdevcode/satori-element` instead.
4. Run your type check. No runtime or configuration change is required.
