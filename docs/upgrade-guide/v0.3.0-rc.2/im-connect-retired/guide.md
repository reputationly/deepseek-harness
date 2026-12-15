---
kind: upgrade-guide
description: "The Suanli Web profile stops shipping and loading the old IM assistant plugin."
---

# The old IM assistant is retired

English | [中文](guide.zh.md)

## Change

The Suanli Web profile used to include `@michengai/dsh-im-connect` and the installation carried that package. This fork now removes the package and adds it to `RETIRED_BUNDLES`, so app-boot removes it from every profile when the profile loads. New profiles do not select it. Existing bot records and chat history remain in their data directories, but the old plugin no longer loads.

## Migration

1. If you still need IM automation, install `@deepseek-ai/dsh-im-bundle` from the plugin manager and configure its bots again. The replacement uses the new `@deepseek-ai/dsh-im` data model and does not read the retired plugin's bot records.
2. Open Plugins and confirm that the old IM assistant is absent and that only the replacement bundle you chose is listed. If you use the replacement, create or reconnect a bot on its page and send one test message.
