---
description: "Codex pet companion: an in-page pet overlay with multi-session notifications, pet settings, and skill-based custom pets."
kind: "package-bundle"
---

# @deepseek-ai/dsh-codex-pet

English | [中文](README.zh.md)

## Summary

The bundled Codex pet overlays a companion on the DSH workspace, shows running, completed, errored, and pending-request sessions in its notification tray, and lets the person open the related conversation or answer supported requests. It serves pet assets and settings through Host routes, stores custom pets under the Host home, and ships the `hatch-pet` skill for creating companions through a DSH task.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The default Web composition loads this bundle. **Settings → Pets** selects a companion, adjusts its size, and opens the custom-pet folder; the pet's right-click menu opens the same settings, collapses or restores the pet, and acts on notifications. The multi-language user guides live under `docs/` (`README.en.md`, `README.zh-CN.md`, and six more locales) and are served by the plugin detail page.

<a id="understand-the-implementation"></a>
## Understand the implementation

- The Host entry registers pet asset and configuration routes on `webServer`, rejects untrusted Host and write origins, and stores custom pets and settings under `codex-pet/` in the Host home.
- The browser entry mounts the global overlay, notification tray, and settings section through client slots and observes Session state through shared client services.
- Bundled sprites under `assets/` and the `hatch-pet` skill under `skills/` supply the built-in pets and the custom-pet workflow.

<a id="further-exploration"></a>
## Further Exploration

Read the guides under `docs/` for installation, supported DSH versions, usage, and custom-pet creation. `src/` contains the Host and browser entry points; `assets/` contains the pet library and screenshots.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Floating desktop pets need a desktop app that packages the pet window; DSH Web renders the in-page companion.
- Creating custom pets needs `hatch-pet` and the deployment's configured image-generation tool.
- The package keeps its original build and Node test scripts instead of the host's shared Vitest setup.

<a id="dev-note"></a>
## Dev Note

The package came from the standalone Codex Pet plugin. Its full multi-language user guides remain under `docs/` for the plugin detail page; this README follows the host package README contract.
