---
kind: upgrade-guide
description: "蒜狸 Web profile 不再随附并加载旧 IM 助手插件。"
---

# 旧 IM 助手已退役

[English](guide.md) | 中文

## 变更

蒜狸 Web profile 过去包含 `@michengai/dsh-im-connect`，安装包也随附该包。本分支现在移除这个包，并把它加入 `RETIRED_BUNDLES`，因此 app-boot 加载 profile 时会把它从每个 profile 中移除。新 profile 不再选中它。已有的机器人记录和聊天历史仍留在各自的数据目录里，但旧插件不会再加载。

## 迁移

1. 如果仍需 IM 自动化，请在插件管理器中安装 `@deepseek-ai/dsh-im-bundle` 并重新配置机器人。它使用新的 `@deepseek-ai/dsh-im` 数据模型，不读取已退役插件的机器人记录。
2. 打开插件页，确认旧 IM 助手已消失，且只列出了你选择的新组合包。如果使用新组合包，请在它的页面创建或重新连接一个机器人，并发送一条测试消息。
