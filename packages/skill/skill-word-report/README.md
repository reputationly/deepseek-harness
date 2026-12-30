---
description: "One progressively loaded Word report skill with structure, typography, helper-script, verification, and delivery guidance for producing polished .docx reports."
kind: "package-reference"
---

# @deepseek-ai/dsh-skill-word-report

English | [中文](README.zh.md)

## Summary

The catalog lists one `word-report` skill for producing polished `.docx` work reports, project reports, research reports, proposals, and summaries. Its on-demand instructions cover requirement clarification, source checks, structure, typography, a bundled `python-docx` report builder, rendering review, and delivery. The Web application mounts the provider by default; Python and `python-docx` must exist in the environment the model selects.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider beside the skill registry and `dsh-tool-skill`. The provider lists only `word-report`; the model discovers it through the skill catalog and loads the complete workflow by calling `skill("word-report")`, or a user invokes `/word-report`.

```yaml
- name: '@deepseek-ai/dsh-skill'
- name: '@deepseek-ai/dsh-skill-word-report'
```

| Field | Default | Meaning |
|---|---|---|
| `assetRoot` | Packaged `assets/` | Absolute directory containing the `word-report` skill folder with `SKILL.md`, `scripts/`, and `references/`. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-skill-word-report) lists this provider's accepted field. The [Web application](../../bundle/web-app/README.md) mounts the provider by default; other compositions mount the row themselves.

The provider reads `word-report/SKILL.md` during catalog discovery and loading. A missing or invalid skill file omits the skill from a complete catalog with one warning per distinct failure; a file that disappears after discovery fails the load and removes the skill from the catalog. Other read errors, such as a locked file, leave discovery incomplete so the registry retries it. A relative `assetRoot` rejects registration. Loading the skill prepares no Python environment and registers no tools.

The skill body directs the model to the packaged `assets/word-report/scripts/build_report.py` helper and the `references/` files. The provider never runs the helper; the model chooses a Python environment, checks that `python-docx` imports, runs the script, inspects the result, and delivers the `.docx` file. The [Web application](../../bundle/web-app/README.md) has no bundled Python unless the Desktop primary runtime is present, so the skill tells the model to check the available environment and report a missing dependency honestly.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider reads the description during catalog discovery and the body on demand. Registry precedence, scope, and invocation permissions apply to the skill, so a higher-precedence skill named `word-report` replaces the bundled instructions. The loaded skill reports its resource directory as `resourceBase`, and the model resolves `scripts/` and `references/` against that directory. The default asset path uses `new URL('../assets/', import.meta.url)`, which resolves to the package root both from `src/index.ts` tests and from the built `lib/index.js`.

The provider turns missing files and invalid frontmatter into persistent failures, so an omitted skill stays omitted until the plugin reloads; other read errors return an incomplete observation. Disposal unregisters the candidate and invalidates the catalog. The provider registers no tools, prompt sections, or session events, and the helper script is only a packaged resource.

| File | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | Provider registration, frontmatter parsing, `SKILL.md` reads, failure tracking, and disposal through the registry effect. |
| [`assets/word-report/SKILL.md`](assets/word-report/SKILL.md) | On-demand workflow for clarification, sources, structure, generation, rendering review, and delivery. |
| [`assets/word-report/scripts/build_report.py`](assets/word-report/scripts/build_report.py) | `python-docx` generator for covers, headings, tables, callouts, images, fields, styles, and output validation. |
| [`assets/word-report/references/`](assets/word-report/references/) | Typography and structure details plus the complete JSON input reference for the helper. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Skill registry](../skill/README.md) — provider discovery, precedence, and loading.
- [Skill tool](../tool-skill/README.md) — session catalog, `skill` tool, and `/word-report` invocation.
- [Office skills](../skill-office/README.md) — Word, PowerPoint, and Excel file workflows and tool activation.
- [File delivery](../../deliverables/tool-present/README.md) — `present` declarations for final `.docx` files.
- [Office tools](../../document/tool-document/README.md) — `document_render` and format conversion.

-----

<a id="model-experience"></a>
## Model Experience

### `word-report` skill

#### What the model sees

`dsh-tool-skill` renders one catalog line with the skill name and the description copied from `assets/word-report/SKILL.md`; the provider contributes no other request content while the skill is unloaded. After `skill("word-report")` or a user `/word-report` invocation, the model receives the complete instruction body and the resource directory used to resolve `scripts/build_report.py` and `references/*.md`.

##### Packaged skill description

```markdown
生成可交付的 Word 汇报与报告（.docx）：当用户要求「汇报 Word」、工作汇报、项目报告、调研报告、方案或总结并交付 Word 文档时使用。覆盖需求澄清、事实核对、文档结构、专业排版、python-docx 生成与渲染校验。
```

#### Token effect

While the provider is mounted, the catalog entry costs at most 117 characters, or 30 tokens by the `ceil(characters / 4)` estimate. Loading the skill appends the 4,499-character body, about 1,125 tokens, to the skill tool result and session history. The helper script and reference files are read only when the model chooses; their contents are not sent with the catalog or the loaded body.

#### KV Cache effect

The session catalog is a durable user-role message appended after the existing reusable prefix by `dsh-tool-skill`; this provider adds nothing before the skill loads. Loading appends the instruction body as ordinary tool history, so earlier reusable tokens stay intact, and the loaded text remains after the operation finishes. Changing or removing `SKILL.md`, or disabling or reloading this provider, changes the catalog and can append a replacement catalog, which may invalidate prefix reuse from that message onward. Skill wrappers and other skills are separate costs.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The provider does not install Python or `python-docx`; Web compositions without the Desktop primary runtime depend on a user Python and must report a missing library.
- Visual verification depends on `document_render` or another available renderer such as LibreOffice; otherwise only structural validation runs.
- The helper inserts a Word table-of-contents field; Word updates it on open (or with F9), and other viewers may show the placeholder until fields update.
- Native editable Word charts, forms, tracked changes, comments, and arbitrary existing-document edits are outside the helper; charts use generated images or styled tables.
- Fonts must exist on the viewer's machine; missing fonts fall back to local substitutes.
- A skill whose `SKILL.md` is missing or whose metadata is invalid counts as a persistent failure, so the catalog is cached without it until the application restarts or the plugin reloads.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
