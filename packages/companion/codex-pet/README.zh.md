---
description: "Codex 宠物陪伴：页内宠物浮层、多会话通知、宠物设置与基于技能的自定义宠物。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-codex-pet

[English](README.md) | 中文

## 概述

随包提供的 Codex 宠物覆盖在 DSH 工作区上，在通知栏显示运行中、已完成、出错和待处理请求的会话，并允许用户打开相关对话或处理受支持的请求。它通过 Host 路由提供宠物资源与设置，把自定义宠物保存在 Host 主目录下，并随包提供 `hatch-pet` 技能，通过 DSH 任务创建宠物。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

默认 Web 组合会加载本组合包。在**设置 → 宠物**中选择伙伴、调整大小并打开自定义宠物目录；宠物的右键菜单可打开同一设置、收起或恢复宠物，并对通知执行操作。多语言使用指南位于 `docs/`（`README.en.md`、`README.zh-CN.md` 及其他六种语言），由插件详情页展示。

<a id="understand-the-implementation"></a>
## 理解实现

- Host 入口在 `webServer` 上注册宠物资源与配置路由，拒绝不可信的 Host 与写入来源，并把自定义宠物和设置保存在 Host 主目录的 `codex-pet/` 下。
- 浏览器入口通过客户端插槽挂载全局浮层、通知栏与设置分区，并通过共享客户端服务观察 Session 状态。
- `assets/` 下的内置精灵资源与 `skills/` 下的 `hatch-pet` 技能提供内置宠物和自定义宠物流程。

<a id="further-exploration"></a>
## 延伸阅读

阅读 `docs/` 下的指南了解安装、支持的 DSH 版本、使用与自定义宠物创建。`src/` 包含 Host 与浏览器入口；`assets/` 包含宠物库和截图。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 桌面悬浮宠物需要打包宠物窗口的桌面端；DSH Web 只渲染页内伙伴。
- 创建自定义宠物需要 `hatch-pet` 与部署中已配置的生图工具。
- 本包保留原有构建与 Node 测试脚本，不接入宿主共享的 Vitest 套件。

<a id="dev-note"></a>
## 开发备注

本包来自独立的 Codex Pet 插件。完整的多语言使用指南仍放在 `docs/` 下供插件详情页展示；本 README 遵循宿主包 README 契约。
