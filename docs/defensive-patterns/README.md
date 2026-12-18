# Defensive patterns

Hard-won requirements this repository enforces in review. Each rule states what must hold, the defect it prevents, and its boundary. Read the relevant page before changing that kind of code.

## Why these rules

Five habits cover most of what follows:

- **Make correctness explicit.** Put it in the structure — named call points, explicit lifecycles, explicit conditions and types — instead of compensating with timing afterwards.
- **Keep one source of truth.** One read path for a piece of data, one home for a fact, one owner for shared state.
- **Extend through the registered seam.** A new capability registers; an existing carrier stops taking new logic instead of growing a branch inside it.
- **Keep the change face equal to the review face.** A change carries only the lines its stated behavior needs; a migration moves behavior rather than rewriting it; a performance-sensitive change carries its measurement.
- **Require evidence.** A claim is falsifiable and recomputable — measured before and after, or checked by a gate — rather than maintained by hand.

## Pages

| Changing | Read |
|---|---|
| Plugin lifecycle, timing, state, disposal, callbacks, subprocesses, paths, general contracts | [general.md](general.md) |
| Client components, props, stores, slots, layers, styling and UI verification | [client-components.md](client-components.md) |

Type definitions and per-subsystem semantics live in [subsystems/](../subsystems/README.md); this directory states the rules and the semantics pages state what the types mean. The coding-standard rules with stable `G.x`/`C.x` identifiers are separate and live in [core-guidelines/README.md](../core-guidelines/README.md). Test-tier counterparts (real entry path, world verification, resource ownership) are in [testing.md](../testing.md).
