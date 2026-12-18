# Web styling

The Web and desktop Client is styled with CSS Modules and a shared semantic token system. This page is authoritative for styling boundaries; [packages/client/AGENTS.md](../packages/client/AGENTS.md) covers the surrounding component rules, and [ui-radius.md](ui-radius.md) covers corner geometry.

## Tokens and themes

Shared `--dsw-*` CSS custom properties and global sheets live in `packages/client/ui-theme/src/styles/`. Feature packages consume semantic tokens for color, typography, spacing, radius and motion; they must not use literal colors, Tailwind, or an external component library. The theme plugin owns light, dark and system appearance and emits compiled plugin CSS as ordered `<style data-plugin>` elements. Add a new token to the theme package's base/theme sheets, with a meaningful semantic name, and use it everywhere the role appears; a feature package must not reach into another package's private CSS.

Both light and dark themes must remain legible, including hover, selected, pressed, disabled, focus and error states. Since plugin styles are loaded through the Host module route, relative asset URLs are resolved and emitted by the package build; package assets belong under `src/client/assets/` and are referenced through exports as described in the client conventions.

## Component rules

1. **CSS Modules only.** Each feature component imports a local `*.module.css`; class names are composed with `clsx`. No inline color literals, no global selectors outside the owning stylesheet and no Tailwind.
2. **Tokens, not raw values.** Use semantic `--dsw-*` aliases for surfaces, text, borders, focus rings, spacing, radius and typography. Raw numeric values are acceptable only for layout geometry that has no semantic token (for example a component's measured width) and should be expressed through the owning component's variables.
3. **Stable state geometry.** Keep fills, strokes, borders and overlays geometrically stable across hover, selected, loading, disabled and error states; a state change must not shift layout. Focus visibility is required on every interactive element.
4. **Layered readable UI.** Use the shared tokens and surfaces for cards, dialogs, drawers and popovers; avoid stacking arbitrary shadows and literal transparency values. Use the theme's materials (for example the settings card/elevation surface) rather than recreating them locally.
5. **Locale-owned copy.** All user-visible strings, accessibility names, tooltips and placeholders come from typed locale dictionaries, never literal JSX text or template strings. The `pnpm run verify-client-ui-i18n` check enforces source ownership. Numbers and dates go through locale formatters.
6. **Slots and render runtime.** Components receive data and callbacks through the render runtime/inject face; they do not import Host services or use `ctx` directly. New extension points are declared as slots per the client conventions.

## Layout and responsiveness

Layouts use flex/grid and container-aware rules; test compact and wide breakpoints, long labels and both themes. Do not hardcode viewport assumptions into component CSS. Follow the client UI/UX skill for interaction states and visual verification; take real rendered screenshots of the affected pages at representative viewport sizes before handoff.

## Verification

- `pnpm run verify-client-ui-i18n` — strings owned by locale dictionaries.
- `pnpm run verify-css-selectors` / `verify-theme-attributes` — static styling checks.
- Component tests in `*.client.spec.tsx` under each package's `tests/` directory.
- Rendered inspection in an isolated Web UI at desktop and narrow widths, light and dark themes where color or surface tokens change.
