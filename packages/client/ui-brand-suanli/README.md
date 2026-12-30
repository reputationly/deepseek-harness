---
description: "This product's sidebar brand mark, wordmark with gateway light, blank-home mark, and six creation shortcuts under the composer."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-brand-suanli

English | [中文](README.zh.md)

## Summary

Supplies the product identity: the mark, the wordmark with its gateway connection light, and the hero mark. It also fills the blank home's composer dock with six creation shortcuts: Slides, Word report, Image, Video, Music, and Dialogue; each opens two starter requests that fill the draft. It occupies the same three brand slots as the upstream brand package, so a deployment composes one row in `packages/bundle/web-app/cordis.patch.yml`.

The wordmark reads `DSH_CLIENT_TITLE` at build time. The connection light polls `gatewayStatus` every 30 s while connected, every 3 s while disconnected, and never while the sidebar is collapsed.

## Table of Contents

- [Occupied slots](#occupied-slots)
- [Model Experience](#model-experience)

## Occupied slots

| Slot | Component |
|---|---|
| `sidebar.brand.mark` | the product mark at the size the sidebar requests |
| `sidebar.brand.name` | the wordmark, followed by the gateway connection light |
| `conversation.hero.brand.mark` | the mark on the blank home |
| `conversation.input.dock` | six equal creation shortcuts under the blank-home composer; each opens two starter requests and fills the draft with the chosen one, wrapping from six columns to three and then two as the composer narrows |
| `settings.models.footer` | the catalog-refresh row: syncs the picker's models from this deployment's gateway |
| `tool.call.toolview` (`generate_image`, `generate_video`, `generate_music`, `generate_speech`) | the chat generation cards: images through the attachment gallery, with 「Refine in Creative」 handing them to the `suanliCreative` Client service as image-to-image references; the button shows only while the creative workbench is switched on; videos and music read from the Session workspace window by window when the user presses play, then shown in the native player |

The blank home's `conversation.hero.frame` layer stays free, so no decoration is drawn behind the mark.

## Model Experience

None, as this package renders browser presentation only and contributes no prompt, tool schema, or tool result.

#### KV Cache effect

None: nothing this package renders is part of a model request.

## Known Limitations and Deferred Work

- The wordmark uses the Ma Shan Zheng subset ui-theme ships, which covers the current five-character product name only; renaming needs a new subset, or missing glyphs fall back to the system font.

### Dev Note

`ui-sidebar` declares `sidebar.brand.mark` and `sidebar.brand.name`, and ui-conversation declares `conversation.hero.brand.mark` and `conversation.input.dock`; this package fills these slots, and the wordmark row stretches so the connection light lands on the same right edge as the New Session button. The shortcut row uses flex order to sit below the composer card and a container query to keep its six entries evenly spaced.
