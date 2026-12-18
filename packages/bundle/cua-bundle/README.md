---
description: "Enable optional Computer Use on macOS and Windows with its permission page."
kind: "package-bundle"
---

# @hackdevcode/dsh-cua-bundle

## Summary

Enable Computer Use from Plugins on macOS, Windows and Linux. PTC uses the `cua` binding through `run_code`; other presets receive `cua_run_code`. It ships switched off in Experimental plugins. Each Host loads one matching provider and permission page: native macOS on macOS, and the cross-platform Cua Driver native provider (window-targeted and `desktop_*` tools) on Windows and Linux. Browser Use attaches to a signed-in website session bound to a Chrome profile when present, otherwise it launches a persistent Chrome. The Windows provider row stays defined but disabled; never load both. Disabled profiles prepare no native components, tools or guidance.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

On macOS, Windows or Linux, open **Plugins → More** and switch on **Computer use** in the Experimental plugins list. An enabled bundle also appears in the main plugin list; switching it off returns it to the Experimental plugins list only. Once enabled, the details show usage guidance below the preview and above the settings. Windows and Linux use the Cua Driver native runtime and its platform requirements; Linux whole-desktop tools need X11 utilities or a Wayland setup described in the provider README.

On macOS, the bundle ships with DSH and updates with it, so enabling it downloads nothing. Published packages contain the signed and notarized helper; users need no compiler. Source Web and development Desktop prepare an ad-hoc helper when enabled. Grant Accessibility and Screen Recording to `DSH Computer Use.app`.

Native preparation and access requirements belong to the [macOS provider](../../computer-use/cua-macos/README.md), the [Cua Driver native provider](../../computer-use/computer-use-cua-driver-native/README.md) and the opt-in [Windows provider](../../experimental/cua-windows/README.md). For source Web, run these commands from the repository root:

```sh
pnpm run build
pnpm dsh web
```

For the source Desktop launcher and its separate development profile, follow [Desktop development](../../../apps/desktop/README.md). Enable Computer Use in each profile that needs it.

The switch saves bundle selection in the profile’s `package.json`. PTC sessions receive the raw `cua` binding; other Agents, with or without a preset, receive `cua_run_code` with an automatically initialized `cua` object and separate persistent state. Enabling through its card or detail page offers setup guidance when system permissions need attention. Native preparation runs when the provider loads and reuses the source-hashed executable when available.

Disabling unloads the provider and withdraws CUA tools from its Agent scopes. Runtime configuration, the new-session default and saved grants remain.

The bundle supports macOS, Windows and Linux DSH Hosts; it does not enable Windows Computer Use from WSL. Native providers are optional dependencies, and each Host loads only its matching provider; shared CUA and Client packages remain in the installation. Other Hosts hide the bundle from default plugin lists and model recommendations and refuse enablement before saving settings. Explicit profile dependencies and saved selections remain visible for management. An already selected bundle is skipped at startup with a diagnostic and remains available for deselection; saved user settings remain. A browser on another operating system can connect to a supported DSH Host.

If preparation fails, the saved selection remains and CUA operations stay unavailable. Refresh or reopen the plugin page to read the component diagnostic, correct its cause, then restart DSH.

Explicit activation runs a read-only permission check, which may start a helper without opening a system dialog. Open the [permission page](../../computer-use/cua/README.md) for system requests, settings navigation and automatic refresh. Tasks ask separately before accessing an application. Saved application decisions use profile-scoped domain storage. Conversation decisions survive turns, connections, DSH restarts and Computer Use disablement without applying to another conversation. Revoke access on the same page.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details</summary>

The bundle patch mounts the provider registry, one platform runner and the permission UI with `agentPreset: ptc`. Using the exported `cordis.patch.yml` directly as an overlay bypasses bundle admission; its row-level conditions load the macOS provider (`@hackdevcode/dsh-cua-macos`) only on Darwin and the cross-platform provider (`@hackdevcode/dsh-computer-use-cua-driver-native`) only away from Darwin. The older `@hackdevcode/dsh-cua-windows` row is disabled so a second provider can never register beside it; the registry rejects a second registration anyway. Shared entries alone do not provide computer control. Existing Agent scopes register the tools without changing preset documents. [CUA](../../computer-use/cua/README.md) owns registration and disposal.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Computer use](../../../docs/subsystems/computer-use.md)

-----

<a id="model-experience"></a>
## Model Experience

### Computer Use across presets

#### What the model sees

Existing and new PTC sessions receive `cua` through the generated SDK and `run_code`, plus CUA guidance. Other Agents receive `cua_run_code` and the same operation guidance. Disabling withdraws these contributions and disposes the dedicated CUA runtime. [CUA](../../computer-use/cua/README.md) and [PTC](../../ptc-runtime/ptc-runtime-node/README.md#persistent-repl) own the interfaces and output semantics.

#### Token effect

CUA activation adds its tool schema and guidance for the selected preset. Disabling removes those contributions; existing PTC execution instructions remain.

#### KV Cache effect

CUA activation and removal change tool schemas and system guidance; subsequent requests use the updated prefix. PTC keeps its top-level `run_code` transport.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Windows npm installations require a separate native helper. Configure `helperPath` for the matching architecture as described in [Windows setup](../../experimental/cua-windows/README.md#setup-and-configuration).
- The default Windows and Linux provider is Cua Driver native, not the old opt-in native Windows helper; Linux whole-desktop features need desktop utilities or Wayland helpers documented in the provider README.
- System permissions require the user’s approval in macOS; enabling the bundle does not grant them.
- PTC execution is shared by the profile and configured independently of the CUA provider's program runtime. A Host without HMR applies saved changes at restart.

<a id="dev-note"></a>
### Dev Note

None.
