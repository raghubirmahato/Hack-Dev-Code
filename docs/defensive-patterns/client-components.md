# Defensive patterns: client components

Rules for React components and browser-side plugin code in the Web Client. The visual standards are in [web-styling.md](../web-styling.md) and [ui-radius.md](../ui-radius.md); package boundaries and the slot/render model are in [packages/client/AGENTS.md](../../packages/client/AGENTS.md), [web-client.md](../subsystems/web-client.md) and [slots.md](../subsystems/slots.md).

## Components are props-only

A client component receives plain, typed props and renders from them. It does not read `ctx`, a Cordis context, a store singleton or a module-level mutable value. Avoid `React.createContext` for dependency passing: props are explicit, inspectable and testable without a provider hierarchy. If a component needs behavior from a service, a host or model adapter passes the data or a narrow callback in props; keep that boundary typed at the package that owns the service.

Components do not subscribe to services or emit domain mutations directly. Data and actions arrive through props or through the package's own typed hooks that read the declared model inputs and dispatch declared actions. When a component needs a new capability, extend the owning model or slot contract rather than importing another feature's internals.

## Data and state ownership

- Each piece of state has one owner: a store, a service or a declared component-local concern. Do not mirror store state into component state; derive displayed values during render.
- Live streaming data and durable session data have separate inputs. Final records come from `session/event`; transient updates come from the live stream. Do not persist transient frames or assume they replay.
- A component with local UI state (open/closed, draft text, focus) keeps it local and resets explicitly when its identity changes. Do not copy server or store data into local state as a cache.
- Actions are explicit functions/callbacks; components never construct wire envelopes or call transport APIs directly.

## Effects and lifecycle

An effect synchronizes with an external system; it is not a way to sequence derived state or wait for a render. Conform to the timing rule in [general.md](general.md#timing-does-not-carry-correctness): if correctness depends on "that callback ran", name the call point or state explicitly. Clean up subscriptions, observers and timers in the effect cleanup, and keep cleanup idempotent. Guard against updating after unmount where the operation outlives the component.

## Slots, layers and imports

- Extend a feature through its **declared slot** and keyed contribution, not by importing internals of a sibling UI package. A slot's contract owns its key type, ordering and fallback.
- Page-specific components belong to their feature package; reusable primitives belong to the shared component library. Do not put business logic in a primitive or shared visual chrome in a feature.
- Keep model/state code React-free where the package structure separates it; a component imports types and models, never Node-only or Host-only modules. The browser bundle must not pull in server code.
- Follow the layering rules in [web-client.md](../subsystems/web-client.md) and [packages/client/AGENTS.md](../../packages/client/AGENTS.md); moving a component across layers is a contract change, not a path-only edit.

## Styling, layout and copy

Use CSS Modules and the design tokens described in [web-styling.md](../web-styling.md); do not hardcode colors, spacing, radii or shadows when a token exists. Use the radius scale and nesting rules in [ui-radius.md](../ui-radius.md), and use the shared visual foundation primitives for alignment, icons and controls rather than ad-hoc CSS. Layouts must survive narrow viewports and long localized strings; do not rely on fixed pixel widths where content can grow.

All user-visible strings come from locale dictionaries via the package's translation helper, never from untranslated literals in JSX. Keep sentence punctuation, placeholders and product/API names consistent with [the prose standard](../../.agents/skills/dsh-prose-standard/SKILL.md). User-facing copy is sentence case and explains behavior; developer-only diagnostics stay in code.

## Accessibility and interaction

Use native controls and semantic elements before ARIA; every interactive element is keyboard reachable with a visible focus state and an accessible name. Do not remove default outlines without a replacement. Respect reduced motion for non-essential animation, and ensure dialogs and popovers manage focus and Escape consistently with the surrounding UI library. The [dsh-client-ui-ux skill](../../.agents/skills/dsh-client-ui-ux/SKILL.md) is the review entry point for visual and interaction quality.

## Verification

Client component tests live next to the package as `*.client.spec.tsx` under jsdom; follow [testing.md](../testing.md). Cover meaningful behavior and keyboard interaction, not snapshots alone. For user-visible visual or layout changes, verify the rendered result (screenshots as described in [reviewing-ui-design.md](../cookbook/reviewing-ui-design.md)) rather than relying only on DOM assertions. Every plugin contribution, slot entry and locale addition must load through the real registration path in at least one test.
