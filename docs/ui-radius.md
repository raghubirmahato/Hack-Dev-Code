# UI radius standard

Corner radius in the Client is a semantic design token, not a per-component choice. The scale is defined in `packages/client/ui-theme/src/styles/base.css`; components consume the tokens through semantic aliases. This page owns the scale and its nested-shape rules.

<a id="radius-scale"></a>
## Radius scale

| Token | Value | Typical role |
|---|---|---|
| `--dsw-radius-xs` | 6px | Small inline controls, chips, swatches and dense indicators |
| `--dsw-radius-sm` | 10px | Inputs, compact buttons and small contained cards |
| `--dsw-radius-md` | 14px | Standard buttons, list rows and fields |
| `--dsw-radius-lg` | 18px | Cards, menus and grouped panels |
| `--dsw-radius-xl` | 22px | Large cards and prominent surfaces |
| `--dsw-radius-panel` | 28px | Dialogs, sheets and top-level panels |

Choose the component's **role** first, then its size variant, then its container relationship. Equal radius numbers alone do not make two shapes coherent: height, curvature, inset and material together determine how a component reads. Expanding a component or wrapping it in a larger box does not by itself justify moving up a tier. Use the smallest tier that fits the role; a pill shape is a deliberate component variant, not an automatic choice for every control.

<a id="settings-cards"></a>
## Settings cards and elevation materials

Settings surfaces use the theme's card/elevation material tokens, which already include neutral hairline borders and shadows. Do not draw a second neutral border or a custom shadow on top of a material. Semantic state borders (focus, selected, error) may replace the neutral stroke visually without doubling its geometry. Keep fills and strokes stable across hover, selected, disabled and loading states; the outer silhouette must not shift.

<a id="nested-hover"></a>
## Nested geometry and hover fills

- **Concentric inset:** when an inner shape sits flush inside an outer rounded shape with uniform padding, derive the inner radius from the outer curve and the inset. Radius subtraction is exact for concentric circular arcs; for superellipses or non-circular corners treat it as a sizing guide and inspect diagonal whitespace as well as the side gap.
- **Flush fill:** a hover/selected fill inside a parent should follow the inner curve of the content area where the parent clips it, not the outer radius. Clipped rows and hover fills must not show a corner gap against their container.
- **Independent child:** a child card or group that is visually independent (its own material, border and spacing) uses its own role/size tier. Do not force it to equal the parent radius minus every padding value.
- **Overlays:** popovers, menus and tooltips are panels at their own tier; they do not inherit the radius of the trigger or the page behind them. Keep arrow/notch geometry aligned with the panel curvature where applicable.

Inspect nested shapes at actual size in light and dark themes and in the states they share (default, hover, selected, focus, disabled). Consult [UI design review cases](ui-design-review-cases.md#geometry) for examples; those examples are evidence, not universal constants.
