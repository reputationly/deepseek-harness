# fork 功能回归清单（对齐上游必须逐项核对）

每次 merge／对齐上游 `dsh-v*` tag 后、合入主干前逐项确认。任何一项被上游重构或冲突解决覆盖，都必须先恢复 fork 行为并保留对应回归测试，再继续后续步骤；不能因为文件能编译就整块采用上游版本。逐项结果、实际运行的命令和需要手测的页面写进对齐提交或 PR。上游自有文件里的接缝最容易在重构中丢失，优先检查这些接缝，而不是只看 fork 独有文件是否存在。

## 1. 品牌与桌面壳

- [ ] `brand.json` 是唯一事实源：`productName=蒜狸小助手`、`homeDirName=.suanli-assistant`、`urlScheme=suanli-assistant`、`packageName=suanli-assistant`；`apps/desktop/scripts/desktop-brand.mjs` 继续拒绝与上游相同的值。
- [ ] 桌面窗口标题、菜单、安装包和可执行文件名、macOS Finder 本地化名称使用品牌值；安装器各语言文案中的产品名不得退回 DSH／DeepSeek Harness。
- [ ] `apps/desktop/src/main.ts` 仍保留：URL scheme 注册（`setAsDefaultProtocolClient`）、最小窗口宽度 400、宠物浮窗接线（`installPetWindow`）、保持唤醒接线（`DesktopKeepAwake`）、品牌网关 profile patch 写入、手动更新判断（`desktopManualUpdate`）、恢复模式排除可选组合包。
- [ ] `packages/client/ui-brand-suanli` 仍是 `web-app` 组合加载的品牌插件；`ui-brand-official` 保持上游原样。侧栏／首页蒜狸标志、白底、去掉鲸鱼动画、首页 slogan「蒜狸在手，算力无忧」、产品构建隐藏 Preview 标签都在。
- [ ] 空首页输入框下方仍由 `ui-brand-suanli` 在 `conversation.input.dock` 渲染六个等宽快捷入口（制作 PPT、汇报 Word、生图、生视频、生音乐、生对话）：点击展开两个示例请求并填入草稿；旧 `slide` 包的 PPT 独占入口不再注册；容器变窄时由 6 列折成 3 列、2 列。
- [ ] `scripts/client-build-environment.ts` 的产品构建变量仍生效：`DSH_CLIENT_ACCOUNT_ENTRY=hidden`、`DSH_CLIENT_INSTALL_NOTICE=hidden`、`DSH_CLIENT_MODEL_SEAT=hidden`、`DSH_CLIENT_HERO=product`；账号入口、插件安装提示、模型 seat 不会出现在产品界面。`DSH_CLIENT_BUILD_PROFILE` 仍区分 `local`／`official`。
- [ ] 欢迎页：两步令牌说明与截图、打开令牌页按钮、key 失败滚动到错误提示、提交 key 经 `brandGateway()` 探测并与账号菜单读取的语言／主题状态一致（`welcome-backend.ts`、`welcome-window.ts`、`client/WelcomePage.tsx`）。
- [ ] 设置→通用：隐藏更新渠道下拉但保留当前版本（显示发布版本）与隐藏五次点击解锁／渠道提示；保持电脑唤醒开关仍在（`keep-awake.ts` + `DesktopPowerRow`）；Windows 窄窗设置导航仍不挤压、可点击（`SettingsRoot.module.css` 的 fork 分支）。
- [ ] 未签名包仍走“下载安装包 + 手动安装”：`electron-builder-config.mjs` 的 `dshDesktopManualUpdate` 与 `apps/desktop/src/update-manual-install.ts`、更新协调器接线都在。
- [ ] 宠物：`apps/desktop/src/pet/*`、`preload-pet.ts`、主进程 `installPetWindow`、`preload-app.ts` 的 `dshPetHost`、`tsdown.config.ts` 的 preload 列表和打包文件列表都在；宠物双击／菜单仍能打开主界面。
- [ ] 系统提示词身份默认仍是 `You are an AI agent powered by 蒜狸小助手.`（`packages/core/system-prompt` 的 `identityBrand`）。

## 2. 网关、模型与设置

- [ ] `brand-gateway` 生成的 desktop profile patch 仍启用并配置：`gateway-status`、`suanli-model-catalog`、`suanli-media-tasks`、`suanli-media-tools`、`assistant-feedback`；`baseURL` 和 `apiKeyEnv` 来自 `brand.json`（当前为 `https://maas.ovaijisuan.com/v1`、`AURORA_API_KEY`）。对应行仍在 `packages/bundle/base/cordis.patch.yml`／`web-app` 中存在。
- [ ] 侧栏连接灯仍读 `gateway-status`，正常时显示“已连接”；它由 `ui-brand-suanli` 在 `sidebar.brand.name` 槽随文字标注册（此前的连接灯并入文字标变更把原 `ui-gateway-status` 行并入品牌包；`ui-gateway-status` 包保留，但不随默认组合装载）。
- [ ] 设置→模型：`LOCKED_MODEL_SETTINGS` 仍锁定模型配置（`ui-settings-models`）；`ui-brand-suanli` 仍为 `llm-deepseek` 注册 `LockedKeyCard`，可打开网关令牌页 `/console/token`，只有校验通过的 key 才保存。
- [ ] 模型角色仍展示目录选择结果、thinking effort 与自动审核开关（`ModelRolesRow` + `ui-brand-suanli` 注册）；按角色手选与目录手动刷新是在“锁定模型设置”时有意移除的，不要因看到缺失而恢复旧行为。
- [ ] 对话图片／视频／音乐／语音卡片仍由 `ui-brand-suanli` 注册（`generate_image`、`generate_video`、`generate_music`、`generate_speech` 的 toolview、`readProgress`、`saveGeneratedMedia` 与「拿去精修」handoff）。

## 3. 反馈与赞／踩

- [ ] 账号菜单“意见反馈”在 `feedbackUi` 存在时打开站内通用反馈弹窗（`feedbackUi.openGeneral()`），不得退回打开飞书问卷；只有未挂载 `feedbackUi` 时才回退问卷。回归测试 `packages/client/ui-settings-account/tests/apply.client.spec.ts` 的 “opens the in-app feedback dialog from the account menu when the deployment ships it” 必须存在并通过。
- [ ] 点赞／点踩仍将 `channel: rating`、`rating: like|dislike` 经 `remote:assistantFeedback.submit` 上报；会话与通用反馈仍为 `channel: general`；`assistant-feedback` 行仍由 desktop patch 启用。
- [ ] 网关响应头 `x-oneapi-request-id` 仍被捕获并写入助手消息的 `providerRequestId`，反馈提交带 `request_id`（`packages/llm/llm-deepseek/src/adapter.ts`、`translate.ts`、`packages/feedback/assistant-feedback`）。
- [ ] `/feedback` 命令与会话头部入口仍打开同一套反馈弹窗；分类、详情、提交、失败提示仍可用（`ui-message-feedback`、`session-log-export`）。

## 4. 默认组合与扩展

- [ ] `packages/util/official-bundles/src/bundles.ts` 的 `PROFILE_TEMPLATES.web.bundles` 仍包含：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-codex-pet`、`@deepseek-ai/dsh-imagegen-video`、`@deepseek-ai/dsh-experimental-session-search`、`@deepseek-ai/dsh-timeline`、`@deepseek-ai/dsh-client-ui-connectors`、`@deepseek-ai/dsh-experimental-voice-input-bundle`、`@deepseek-ai/dsh-slide`、`@deepseek-ai/dsh-office-frame-forwarding-bundle`。
- [ ] `OPTIONAL_BUNDLES` 仍包含 `@deepseek-ai/dsh-codex-pet`、`@deepseek-ai/dsh-imagegen-video`；`RETIRED_BUNDLES` 仍移除 `@michengai/dsh-im-connect` 与 `@suanli/dsh-slide`（上游新增退役项时同步保留）。
- [ ] 语音输入：bundle 默认仍是本地 SenseVoice（`defaultProvider: sensevoice-local`，不回落云端 DeepSeek ASR）；`timestamps` 开关仍能传到 SenseVoice；输入默认选中该 bundle。
- [ ] Office 只读预览默认选中；CUA（自动电脑操作）默认开启（`packages/computer-use/cua` 的 `enabled` 默认 `true`，若上游已同样默认则保持）。
- [ ] 语音输入、会话搜索、时间线、连接器、宠物、创作工作台、Slide、Office 预览的默认 bundle 均已随安装包提供且可在插件管理切换。
- [ ] 汇报 Word 的 `word-report` skill 随 `web-app` 默认装载（`skill-word-report` 行），可从技能目录发现和加载；随包的 `build_report.py` 与 references 仍在 `packages/skill/skill-word-report/assets/`。

## 5. 创作、媒体与本地服务

- [ ] `packages/creative/imagegen-video`（对外入口「创作」）、`packages/companion/codex-pet`、`packages/llm/suanli-model-catalog`、`packages/llm/suanli-media-tasks`、`packages/llm/suanli-media-tools`、`packages/document/slide` 都在构建与默认组合中。
- [ ] 对话 `generate_image`／视频／音乐／语音工具仍可用，参数缺失时仍弹用户问题卡；生成参数仍会记忆（`suanli-media-tools/src/parameter-preferences.ts`、`common.ts` 的 `preferences.remember`）；结果卡、排队进度、取消与失败提示仍在。
- [ ] 生成媒体通过 workspace 分块读取并显示（`ui-brand-suanli/src/client/index.ts` 的 `readWhole`）；下载优先走 Desktop `fileActions.save`，Web 回退 anchor 下载。
- [ ] `suanli-model-catalog` 仍读网关 Hilo 能力目录，媒体目录仍提供图像／视频／音乐／语音模型与默认角色；`suanli-media-tasks` 仍提交／轮询／取消／下载任务。

## 6. 有意下线，不要误恢复

- [ ] 微信／ClawBot（`packages/experimental/wechat*`）已删除，保持删除。
- [ ] 旧画布、`tool-media`、`timeline-compositor`、`ui-sidebar-canvas` 已下线，由创作工作台 `dsh-imagegen-video` 替代。
- [ ] 外部 `@suanli/dsh-slide` 退役，使用仓内 `@deepseek-ai/dsh-slide`。
- [ ] IM 助理 `@michengai/dsh-im-connect` 退役。
- [ ] 模型目录手动刷新与按角色手选已被模型设置锁定取代，`ui-brand-suanli/src/client/CatalogSyncRow.*` 属遗留死文件（可清理，不要重新注册）。
- [ ] `ui-brand-official` 的鲸鱼动画等文件在 fork 中保持上游版本，不要重新加入品牌差异。

## 7. 最小验证

自动检查：

```sh
corepack pnpm run typecheck
corepack pnpm exec vitest run \
  packages/client/ui-settings-account/tests/apply.client.spec.ts \
  packages/client/ui-message-feedback/tests/browser-plugin.client.spec.tsx \
  packages/feedback/assistant-feedback/tests/submit.spec.ts \
  apps/desktop/tests/brand-gateway.spec.ts \
  apps/desktop/tests/brand-identity.spec.ts \
  apps/desktop/tests/keep-awake.spec.ts \
  apps/desktop/tests/pet-window-policy.spec.ts \
  packages/client/ui-brand-suanli/tests/brand.client.spec.tsx \
  packages/client/ui-brand-suanli/tests/ComposerQuickActions.client.spec.tsx \
  packages/client/ui-brand-suanli/tests/LockedKeyCard.client.spec.tsx \
  packages/skill/skill-word-report/tests/skill-word-report.spec.ts
corepack pnpm exec tsx scripts/fork-drift.ts --check
```

对齐上游时仍按 SOP 第 4 步依次运行 `typecheck`、`test`、`build`（本清单是最低额外要求，不替代完整门禁）。`fork-drift --check` 若因本轮品牌／模型改动超基线，先复核是否新增了上游自有文件改动，再按 SOP 更新基线。

手测（必须隔离 home，禁止使用 `~/.suanli-assistant` 或 `~/.dsh`）：

```sh
DSH_HOME=$(mktemp -d /tmp/suanli-XXXXXX) corepack pnpm run dev:desktop
```

- [ ] 首次启动按要求填网关 key，通过并进入工作区；侧栏显示“蒜狸小助手”和“已连接”。
- [ ] 左下方“更多”→ 设置：有“保持电脑唤醒”和“当前版本”，没有“更新渠道”下拉；模型设置被锁定且令牌页链接可打开。
- [ ] “更多”→ 意见反馈：打开站内“提交反馈”弹窗，不跳转飞书；点赞／点踩按钮出现，点击打开同一套反馈弹窗并可保存。
- [ ] 侧栏有“插件”“自动化任务”“创作”“更多”；插件页不显示账号入口或安装引导提示；功能页有创作工作台，宠物可见且可打开主界面。
- [ ] 首页显示 slogan 与蒜狸标志、没有 Preview 标签；主题／图标为蒜狸品牌而非上游 DeepSeek Harness。

## 8. 维护规则

- 新增或修改任一 fork 功能时，同步更新本清单中的对应项和验证方式；改到上游文件的接缝按 `SKILL.md`「改动该放哪」优先迁入 fork 独有包或组合层。
- 对齐提交或 PR 必须引用本清单，说明每项结果；任何被覆盖项都要带恢复后的代码和回归测试一起提交。
- 清单项如果确实要下线，先在对应提交里写明原因并更新本清单及 SOP，不能在对齐冲突时静默删掉。
