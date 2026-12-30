---
description: "Creative workbench: image, video, music, voice, infinite canvas, gallery and templates in one bundled workspace package."
kind: "package-bundle"
---

# @deepseek-ai/dsh-imagegen-video

English | [中文](README.zh.md)

## Summary

The creative workbench provides the 「创作」 sidebar entry and a full studio for image generation and editing, video, music, voice, infinite canvas, gallery and templates. It mounts its Host routes and browser UI through the official bundle and resolves models, credentials and media transport from the host's gateway services. History, gallery and generated files live in the host data directory. The package owns the whole studio, its templates, skills, and its standalone test scripts.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The Web profile mounts this bundle by default. Its patch inserts the root plugin and the independent feature rows; the browser half is delivered as the `./client` module and the token, amount and route settings remain local to the host.

```yaml
- id: imagegen
  name: "@deepseek-ai/dsh-imagegen-video"
```

The generated history, gallery and canvases are written under the host data root (`~/.dsh/dsh-imagegen/` by default). A local path can be configured through the plugin's settings card.

## Understand the implementation

- The Host entry provides the shared component registry and route service. Feature modules register their routes and mount their parts of the studio.
- Generation, music, speech and upscaling read the host gateway catalog; secrets stay behind host credential references.
- The client is built from `src/client/index.ts`; the DOM shell registers the sidebar entry and the keyed `imagegen` main seat.
- `src/protocol.ts`, `src/routes.ts` and `src/components.ts` define the route family and shared terms used by both halves.

## Further Exploration

See the package's `src/` modules for the route families, component registry, and browser surfaces. This package intentionally carries no separate product manual; its launcher entry and settings card explain normal use.

## Model Experience

Indirectly, through the canvas and media tools that this package registers for its enabled feature rows.

#### KV Cache effect

The tool schemas and system-prompt section are stable while the plugin stays mounted; they enter the model context only when the corresponding feature rows are enabled. Configuration changes that rewrite those rows may invalidate cached prefixes.

## Known Limitations and Deferred Work

- The studio depends on the host gateway catalog and credentials; without a configured gateway it reports `not-configured` and cannot generate media.
- Video, music, speech and image upscaling use long-running host tasks, so availability and duration depend on the host's gateway and local ffmpeg.
- The package keeps its original custom Node test scripts rather than the host's Vitest and per-file coverage suite; test migration is deferred while source and behavior are moved.
- The original extended product documentation remained in the standalone plugin repository; this README covers the host-facing package contract only.

### Dev Note

The workbench keeps its feature rows independent through `cordis.patch.yml`; the package owns its templates, skills and test scripts, so feature changes stay inside this package instead of the Web bundle.
