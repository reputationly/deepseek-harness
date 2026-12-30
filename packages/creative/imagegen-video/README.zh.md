---
description: "创作工作台：生图、视频、音乐、语音、无限画布、画廊与模板，作为一个随宿主发行的工作区包。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-imagegen-video

[English](README.md) | 中文

## 概述

创作工作台提供侧栏「创作」入口，以及生图、图片编辑、视频、音乐、语音、无限画布、画廊和模板的完整工作台。它通过官方组合包挂载宿主路由与浏览器界面，模型、凭据和媒体传输从宿主网关服务解析。历史、画廊与成品保存在宿主数据目录。本包负责完整工作室、模板、技能及自身测试脚本。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

## 使用本包 <a id="use-this-package"></a>

Web 配置默认挂载本组合包。它的 patch 会插入根插件与独立功能行；浏览器半侧通过 `./client` 模块提供，设置与路由保持宿主本地。

```yaml
- id: imagegen
  name: "@deepseek-ai/dsh-imagegen-video"
```

历史、画廊与画布默认写入宿主数据根目录（`~/.dsh/dsh-imagegen/`），也可在设置卡片中填写本地路径。

## 理解实现 <a id="understand-the-implementation"></a>

- Host 入口提供共享组件注册表与路由服务；功能模块注册各自的路由并挂载工作室的一部分。
- 生图、音乐、语音与视频超分读取宿主网关目录；密钥仍由宿主凭据引用持有。
- 浏览器半侧由 `src/client/index.ts` 构建，DOM 外壳注册侧栏入口与键控的 `imagegen` 主面板座位。
- `src/protocol.ts`、`src/routes.ts`、`src/components.ts` 定义两半共享的路由族与术语。

## 延伸阅读 <a id="further-exploration"></a>

可查看包的 `src/` 模块了解路由族、组件注册表和浏览器界面。本包刻意不另带产品手册；正常使用由入口和设置卡片说明。

## 模型体验 <a id="model-experience"></a>

通过本包为已启用功能行注册的画布与媒体工具间接提供模型上下文。

#### KV Cache effect

插件挂载期间工具 schema 与系统提示段落保持稳定，只在对应功能行启用时进入模型上下文。重写这些行的配置变更会令已缓存前缀失效。

## 已知限制与后续工作 <a id="known-limitations-and-deferred-work"></a>

- 工作室依赖宿主网关目录与凭据；没有配置网关时状态为 `not-configured`，无法生成媒体。
- 视频、音乐、语音与图片超分使用宿主长任务，可用性与时长取决于宿主网关和本机 ffmpeg。
- 本包目前保留原有自定义 Node 测试脚本，尚未迁移到宿主的 Vitest 与逐文件覆盖率套件；测试迁移随源码与行为迁入延后处理。
- 原独立插件仓库中的扩展产品文档未迁入；本 README 只覆盖宿主侧包契约。

### 开发备注

<a id="dev-note"></a>

工作台通过 `cordis.patch.yml` 保持各功能行独立；模板、技能与测试脚本归本包所有，功能变更留在本包内，不进入 Web 组合包。
