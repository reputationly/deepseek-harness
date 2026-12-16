---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-15-wechat-message-source

English | [中文](2026-11-15-wechat-message-source.zh.md)

## Summary

Adds kind: wechat to merge-extensible message attribution, including persisted user/developer messages, inbox splices and title-request messages.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-15-wechat-message-source
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "c3dbce5055001cf3c47da2d0e72ee941dec6ccf2342900d5254c43ea8a006f09"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "8a0421da35e9bd4ef5c63e45cd1ef239b1ca6bed0125a4605ea894157abca154"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing source variants, message roles, content and Session headers remain unchanged. New readers accept the previous variants. The baseline packages/llm/llm/src/message.ts explicitly defines MessageSourceMap as merge-extensible and requires consumers to fall through unknown kinds. Its user/developer roles are independent of the attribution kind; packages/llm/llm/src/index.ts only interprets provider replay metadata for assistant-role messages, and agent-loop only special-cases runtime-context by its exact kind. Older readers therefore retain wechat as opaque attribution while preserving role/content; they do not reinterpret it as model, tool or runtime-context. The new variant contains only kind, so no credentials, routing addresses or transport state enter these records. Live WeChat delivery is owned by the separately loaded integration, not reconstructed from an unfamiliar source tag. These four added alternatives need no Session format version increase.

<a id="verification"></a>
## Verification

Read the baseline message-source contract and LLM projection with git show origin/master, and reviewed the JSONL parser and agent-loop discriminant handling. pnpm exec vitest run packages/llm/llm/tests/message.spec.ts packages/session/session-persistence-jsonl/tests/generation.spec.ts: 81 passed. Focused canvas, media and WeChat regression rerun: 108 passed, 1 POSIX-permission case skipped on Windows; that skip does not establish POSIX permission behavior.

<a id="dev-note"></a>
## Dev Note

None.
