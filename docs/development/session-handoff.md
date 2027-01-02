# 开发会话交接

更新于 2027-01-02。开始任务前以当前分支、工作区和代码核对本页。按当前请求和相关待办确定下一步。编写本页时检出为 `main`，HEAD `f6945d9f`（2026-12-21 09:49:11 +0800）。开始前再复核当前提交。

## 开始顺序

1. 读取仓库 `AGENTS.md` 和本机 `nine-rings-development` skill，检查 `git status --short`、当前分支和最近提交。保留用户未提交内容。
2. 按任务查阅[统一文档工作区](../architecture/unified-document-workspace.md)、[内容权威模型](../architecture/editor-authority-and-workspace.md)或[Cross 待办](../planning/cross-followups.md)。裸文档名先用 `rg --files docs` 定位。
3. 确认受影响宿主、来源、视图和权限，以及既有持久化与测试入口。无需重新读取整段历史聊天或把所有旧待办重新执行。
4. 先实现用户指定任务；提交／推送以当前授权为准。本文不授权远端写入、发布、备份清理或真实用户数据操作。

## 最近交付

### 2027-01-02 Editor 默认面板位置与文件树拖动

- 独立 Editor 的阅读面板默认在右侧（`src/lib/workspace-layout.ts` 的 `setDefaultPanelsSide`），文件树默认在左侧。`src/apps/cross/useStandaloneTreeDock.tsx` 在没有文档控制器时接管文件树换边。见[架构决策](../architecture-decisions.md)。
- 当日验证：布局单元测试 11 项、Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 14 项通过，新增用例覆盖经典与 calm 风格。未做 WebKit 和安装版验收。

### 2027-01-02 macOS 选屏误判窗口下移

- `native/cross/src-tauri/src/capture/picker.m` 的 `displayPickerShiftedFrom` 与选屏前记录的窗口位置比较，`waitForLayout` 最多等待 1.5 秒后交付最近一帧。见[截屏决策](../decisions/011-cross-screenshots.md)。
- 当日验证：`native/cross/src-tauri/tests/picker-lifecycle.m` 在 macOS 27.0 上用合成布局和画面通过。未做安装版验收，也未在 macOS 14 上复跑。

### 2027-01-02 删除前自动关闭干净标签与独立源码字号

- `src/apps/cross/trash-tabs.ts` 与 `native/cross/src-tauri/src/editor_window/occupants.rs` 的 `workbench_editor_release_tabs` 在 Editor 文件树删除前释放当前窗口的干净标签。跨窗口和有修改的标签尚未支持。
- `src/apps/cross/typography.ts` 新增 `source_font_size`，默认 14 px。两项见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 当日验证：相关单元测试 17 项、Rust 占用测试 2 项、Cross 模拟 Tauri 桥接的 Chromium E2E 219 项通过，覆盖经典与 calm 风格。未做安装版验收。

### 2027-01-02 查找浮层避让

- `src/lib/search-scroll.ts` 与 `src/lib/floating-document-tool.ts` 让完整渲染编辑区的当前命中避开查找浮层，九环与 Cross 共用。源码查找浮层未接入。见 [Markdown 编辑说明](../features/markdown-editing-plan.md#查找浮层避让)。
- 当日验证：单元测试 6 项、Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 17 项通过；九环相关 Chromium E2E 203 项中 202 项通过，另 1 项在准备阶段因页面重载失败，复跑通过。覆盖经典与 calm 风格。未做安装版验收。

### 2027-01-02 清空文本块后的输入法提交

- 渲染编辑中顶层段落、标题和列表保持 `position: static`，当前块高亮由 `src/components/ActiveBlockWash.tsx` 在编辑区外绘制，折叠按钮改用静态位置加负外边距。九环与 Cross 共用。见 [Markdown 编辑说明](../features/markdown-editing-plan.md)。
- 当日验证：离屏 WKWebView 中模拟组词，清空后的标题、列表项和段落均在原块内提交，折叠按钮可命中；九环 Chromium 定向 E2E 56 项、Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 4 项通过，覆盖经典与 calm 风格。未做安装版真实五笔验收。

### 2027-01-02 Cross 分组文件信息

- `src/components/FileInfoCard.tsx` 按内容、常规、时间和权限展示，`src/lib/local-files/file-info-format.ts` 统一大小、时间和权限的格式。`BrowserPreview` 通过可选的 `format` 携带原始编码和换行符。固定面板打开时，目录统计和无法预览文件的详情只在面板中显示。见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 当日验证：相关单元测试 227 项、Cross Chromium 定向 E2E 9 项通过，覆盖经典深色、calm 与 yugen 风格。未做安装版验收。

### 2027-01-02 Cross 空白目录标签与设置分组

- 空白标签上的「＋」直接选择目录；网页版通过 `sessionRoots` 与 `resetSessionBrowserTabs` 在启动时清理失效标签。浏览窗口设置改名为「Cross 设置」，在 `src/apps/cross/Palette.tsx` 中分为「外观」和「集成」。
- 当日验证：标签相关单元测试 6 项、Cross Chromium 定向 E2E 35 项通过，设置界面覆盖经典浅色与 calm 深色。未做安装版验收。

### 2027-01-02 Cross 可固定、可复制的预览文件信息

- `src/components/FileBrowserPreviewInfo.tsx` 提供弹层操作和停靠面板，`src/lib/local-files/preview-info-pin.ts` 保存固定状态。仅 Cross 通过 `pinnableInfo` 启用。见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 当日验证：相关单元测试 38 项、Cross Chromium 定向 E2E 11 项通过，覆盖默认风格与 calm 风格；九环快速预览定向 E2E 2 项通过。未做安装版验收。
- 侧边面板随后移至标题栏下方，调整后复跑 Cross Chromium 定向 E2E 5 项通过。

### 2027-01-02 Cross 路径输入展开 ~

- `workbench_home_directory` 提供规范化主目录，`src/lib/local-files/browser-preferences.ts` 的 `homeForDirectoryInput` 与 `resolveBrowserDirectoryInput` 负责展开。见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 当日验证：路径偏好单元测试 10 项、Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 4 项通过，`cross-files` 编译检查通过。未做安装版验收。

### 2027-01-02 Cross 图片与 PDF 元数据

- 快速预览和整页预览的「文件信息」追加图片 EXIF 与 PDF 元数据。入口为 `src/lib/local-files/media-metadata.ts` 和 `src/components/FileBrowserFileDetails.tsx`。对象 URL 对应的字节由 `src/lib/local-files/image-object-url.ts` 保留，同时修复 `7227284b` 在桌面 CSP 下无法读取 Markdown 相对图片的问题。契约见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 当日验证：Vitest 315 个文件、3081 项通过；Cross 定向 Chromium E2E 12 项通过，其中新增用例模拟禁止读取 blob 地址；九环图片库 Chromium E2E 30 项通过。未做安装版验收。

### 2027-01-02 标题折叠按钮层级与 Editor 文件树目录点击

- 当前块位于标题时，`src/styles/editor-content.css` 将该标题提升到折叠按钮的层级，自绘光标位于其上。九环与 Cross 共用此样式。见 [Markdown 编辑说明](../features/markdown-editing-plan.md)。
- `src/apps/cross/EditorDirectoryTree.tsx` 中点击目录始终切换展开状态，目录改名使用 F2 或右键菜单。文件行与双栏文件浏览沿用 `src/hooks/useInlineFileRename.ts`。
- 当日验证：Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 50 项中 49 项通过，修正仅 WebKit 绘制自绘光标的测试假设后，复跑相关 2 项通过；九环折叠、块号栏与光标的 Chromium 定向 E2E 两批分别 44 项、10 项通过；离屏 WKWebView 中确认折叠按钮可命中，自绘光标位于被提升的标题之上。未做安装版验收。

### 2027-01-02 Cross 队列恢复与标题输入诊断

- Nine Rings 的 GitHub CI 已暂停，Cross 检查保留。恢复方法见 [Tauri 构建说明](./TAURI_BUILD.md)。
- Cross 队列通过 `src/lib/local-files/browser-queue-core.ts` 的可选 `releaseIdlePause` 避免单项保护拒绝后滞留后续操作，并在 `cross:file-browser-results:` 下保存纯文本历史。契约见[共享 Cross 决策](../decisions/003-shared-cross.md)。
- 渲染编辑的标题快捷输入由 `src/extensions/DeferredHeadingInput.ts` 协调，诊断记录在 `src/lib/heading-input-trace.ts`。见 [Markdown 编辑说明](../features/markdown-editing-plan.md)。
- 当日验证：Vitest 314 个文件、3070 项通过；Cross 模拟 Tauri 桥接的 Chromium 定向 E2E 23 项通过；九环 `deferred-heading-input` 与 `file-browser-operations` 的 Chromium E2E 16 项通过；离屏 WKWebView 中用 `NSTextInputClient` 模拟组词，确认提交中文后转换、仅留下编码字母时暂缓转换。
- 未解决：macOS 五笔在 `## ` 后残留编码字母的问题尚未复现，根因未确认。下一步在安装版复现并从「编辑器设置 → 编辑行为 → 标题输入诊断」取得记录。

### 2026-12-21 共享编辑器、Cross 文件浏览与截屏

以下覆盖上次交接提交 `383f78ac` 之后、截至 `f6945d9f` 的 19 个提交。行为以当前源码和既有契约为准。测试数量来自 2026-12-21 写入提交或[验证记录](../validation/e2e-repair-progress.md)的当时证据，本次交接更新未复跑。未列出通过数量的条目，表示提交说明和该记录没有给出该项数字。不要把各批定向结果相加当作当前全量通过。针对性 E2E、模拟 Tauri 桥接和安装版验收分开看。原生输入法、系统截屏选择器、不同应用的滚动节奏，以及 Windows／Linux 安装版仍需实机验收。

- `fa5e5b58`：macOS 14 及以上未长期授权时，全屏、区域、快速框选、长截图续接和冻结选窗在选屏前通过 `native/cross/src-tauri/src/capture/picker.m` 的 `excludedBundleIDs` 排除 `com.apple.controlcenter`。系统单窗和已授权直接截屏不受影响。见[截屏决策](../decisions/011-cross-screenshots.md)。`native/cross/src-tauri/tests/picker-lifecycle.m` 覆盖两种选屏入口的排除项和单窗边界。决策记录当时用静止纯色区域核对第一帧；未覆盖正式安装版或其它 macOS 版本。
- `325b95b5`：Cross 未命名文档仅在打开与关闭时正文都为空字符串时免保存确认。空格、换行和恢复的非空草稿仍按未保存处理。首次手动保存允许空文件。关闭确认由活动标签接收；未命名文档仍在加载时等该标签读完再判断，超时保留记录。入口在 `src/apps/cross/buffer-documents.ts` 的 `hasUnsavedSource` 和 `src/apps/cross/native-lifecycle.ts` 的 `waitForCloseRequest`。契约见[共享 Cross 决策](../decisions/003-shared-cross.md)和[用户手册](../features/cross-user-manual.md)。提交含 `tests/unit/workbench-buffer-documents.test.ts`、`workbench-native-lifecycle.test.ts` 和 Cross 定向用例；通过数量未写入验证记录。Cross 浏览器用例使用模拟 Tauri 桥接。
- `14a05f92`：切换编辑文件时，已打开和收藏共用固定的左上角与宽度，搜索时也不跳动。入口在 `src/components/FileBrowserCommandPalette.tsx` 和 `src/styles/file-browser-command-palette.css`。提交含 Cross 定向用例，通过数量未写入验证记录。
- `ce5af3cb`：双栏「显示列」按钮只占表头，末列可用到右侧边距。入口在 `src/components/FileBrowserColumnHeaders.tsx` 和 `src/lib/local-files/browser-preferences.ts` 的 `BROWSER_LAST_HEADER_INSET`。提交含 `tests/unit/file-browser-preferences.test.ts` 和 Cross 定向用例，通过数量未写入验证记录。
- `d0138224`：选中文件或目录后再双击仍会打开。慢速二次点击才进入改名，等待在 `src/hooks/useInlineFileRename.ts`。Editor 文件树改名和取消时由 `src/apps/cross/EditorDirectoryTree.tsx` 的 `treeScroll` 保留滚动位置。提交含 Cross 定向用例，通过数量未写入验证记录。
- `4f5a8bad`：Cross Editor 设置按用途分成「外观与排版」「文件标签」「保存」「面板与布局」「编辑行为」和桌面版「集成」。首页可搜索并直接修改选项，Esc 返回分类。入口在 `src/apps/cross/EditorSettings.tsx` 和共享的 `src/components/EditorSettingsGroups.tsx`。九环设置页仍使用分组跳转和搜索。提交含 Cross 定向用例，通过数量未写入验证记录。
- `51a5f7fc`、`42b90ba8`：排版回归改用兼容 Firefox 的粘贴事件。九环和 Cross 的排版预览共用一份 Markdown 示例，用单个按钮在渲染与源码间切换。入口在 `src/components/EditorAppearancePanel.tsx` 和 `src/components/EditorAppearancePreview.tsx`。提交含 `e2e/helpers/appearance-preview.ts` 和相关用例，通过数量未写入验证记录。
- `ebbe777a`：框选后可直接准备长截图。连续接拍识别固定栏，按原图比例检查接缝，支持重拍本段和调整重叠。入口在 `src/apps/cross/capture/stitch.ts`、`alignment.ts` 和 `StitchControls.tsx`。决策记录回归使用带固定栏、动态区域和滚动条的合成图；真实系统选择器与不同应用的滚动节奏另行验收。提交含 `tests/unit/cross-capture-stitch.test.ts` 和 Cross 定向用例，通过数量未写入验证记录。Cross 生产预览使用模拟 Tauri 桥接。
- `4b84f52c`：源码一次组词提交可与前次编辑分开撤销。`src/lib/source-composition-history.ts` 的 `sourceCompositionHistory` 由 `MarkdownSourceEditor` 装配。`e2e/editor/source-selection-theme.spec.ts` 用模拟 `CompositionEvent` 覆盖。这不能代替 macOS 原生输入法和 iOS 真机键盘验收。通过数量未写入验证记录。
- `c60cdce3`：截屏标注缩放中心按可见画布计算，并覆盖占位滚动条。当时 GitHub Linux Chromium 两次报告约 10.9 像素偏差；按可见区域中心计算后，最大化前后误差为 0.5 像素，仍要求小于 3 像素。Cross 生产预览使用模拟 Tauri 桥接，三种浏览器各重复 3 次 3 个用例，当时 27 项通过。见[验证记录](../validation/e2e-repair-progress.md)。
- `7e411181`：只读折叠测试改用共享的跨浏览器粘贴准备正文，并保留只读编辑器阻止默认粘贴的断言。当时同一组局部阅读、标题折叠、触摸和专注模式回归 87 项通过；另跑粘贴、排版与共享工具栏 128 项通过，22 项依赖原生剪贴板权限的用例按浏览器能力跳过。见[验证记录](../validation/e2e-repair-progress.md)。
- `6e521c9e`：语法缩进和折叠测试等待 CodeMirror 发布完整语法树。辅助方法在 `tests/helpers/parsed-source-state.ts`。当时两个单测文件 9 项和三引擎缩进回归 39 项通过，并记录全量 `npm run check`（306 个文件、3019 项 Vitest）通过。见[验证记录](../validation/e2e-repair-progress.md)。
- `e671329c`：Nine Rings 与 Cross Editor 按用途整理渲染、源码、选区和块工具栏。源码剪贴板命令复核文档、选区和编辑权限，入口在 `src/lib/source-selection-clipboard.ts` 和 `src/components/SourceClipboardControls.tsx`。桌面目录入口在 `src/components/RenderedOutlineButton.tsx`，首个标题出现时源码按钮保持原位。当时记录：源码剪贴板 17 个单元用例，该模块语句、分支、函数及行覆盖率 100%；全量 `npm run check` 通过，含 306 个文件的 3019 项 Vitest；两套前端生产构建通过。Cross 生产预览使用模拟 Tauri 桥接，Chromium 和 WebKit 分别通过当时完整的 476 项。九环三引擎工具栏定向回归当时 544 项通过，另 2 项系统剪贴板检查按既有规则在 Firefox 和 WebKit 跳过，对应检查在 Chromium 通过。见[验证记录](../validation/e2e-repair-progress.md)。未替代安装版 GUI。
- `217c932b`：目录索引就绪后，若鼠标仍悬停则恢复预览；新索引启用前清理旧面板定时器。Firefox 下文档树名称默认不可选，重命名输入框仍可选。入口在 `RenderedOutlineButton.tsx` 和 `src/hooks/useDesktopDocumentPanels.ts`。当时三引擎导航、停靠和菜单回归 132 项通过；3 个失败场景及新增标题索引回归在 Chromium 各重复 5 次，共 20 项通过。Cross 生产预览模拟 Tauri 桥接，三引擎面板与工具栏定向回归当时 39 项通过。见[验证记录](../validation/e2e-repair-progress.md)。
- `68481b66`：全局行号按钮改为「显示所有代码块的行号」或「隐藏所有代码块的行号」，入口在 `src/components/EditorToolbarContents.tsx`。悬停底色不再盖住源码折叠按钮的选中状态。当时核对经典和八个非经典样式，三引擎相关用例 117 项通过；补充样式检查后的四个失败用例在三个引擎复跑 12 项通过。见[验证记录](../validation/e2e-repair-progress.md)。
- `735d1543`：同一表格内拖过多个单元格后松手，保留整格高亮，下一次可正常选字。`src/extensions/ReleasedCellSelection.ts` 由 `ContentSizedTable` 装配。当时九环表格、工具栏、选区与导航组合回归在三引擎共 198 项通过；Cross 生产构建使用模拟 Tauri 桥，覆盖可编辑与只读等场景，当时 48 项通过。`ReleasedCellSelection` 单元测试当时记录该模块语句、分支、函数和行覆盖率 100%。见[验证记录](../validation/e2e-repair-progress.md)。
- `cf29db49`：块间距检查改用工具栏命令定位代码块，避免模糊查找误命中。手机抽屉等待实际可点击宽度后再操作。Cross WebKit 目录快照改为核验同名活动标签和目标文件，而不是只等 input 事件。当时上述两项在三个引擎各重复 5 次，30 项通过；三引擎相关用例 87 项通过。见[验证记录](../validation/e2e-repair-progress.md)。
- `f6945d9f`：有序列表用网格排列编号与正文。单段列表项与无序列表项行高一致，首行和块号对齐，多段列表项仍保留段间距。入口在 `src/styles/editor-lists.css`，契约见[Markdown 编辑说明](../features/markdown-editing-plan.md)。提交含 `e2e/editor/list-spacing.spec.ts` 及相关用例，通过数量未写入验证记录。

后续顺序见 [Cross 下一阶段](../planning/cross-followups.md#下一阶段2026-12-17)。磁盘 Markdown 的局部阅读门槛见 `src/lib/readonly-rendering.ts` 的 `shouldWindowLocalReading` 和[首屏测量](../features/large-document-performance.md)。单个大块仍整块挂载。系统剪贴板、打印和读屏软件保留安装版验收。Cross 已接入[多窗口分组恢复](../decisions/008-cross-editor-windows.md)，外接屏热插拔和其它桌面系统的定位仍需实测。保留云盘、远端挂载、Linux 监听配额和系统异常退出的实机验收。[打开文件跨卷移动](../planning/cross-open-file-cross-volume.md)仍是设计稿，当前需先保存并关闭标签。

Cross Editor 在 `src/apps/cross/useEditorDraftCheckpoint.ts` 处理连续输入、窗口隐藏与撤销回原文。恢复仅保证读取最后成功写入的草稿。模拟 Tauri 桥接并读取真实 IndexedDB 的回归覆盖跳过正常关闭流程后重开，尚未实测系统关机或进程崩溃。2026-12-17 本轮三浏览器定向回归中，Cross 生产包 255 项通过，九环开发包 166 项通过，另 2 项因鼠标侧键模拟依赖 Chromium 的 CDP 而跳过。

| 提交 | 已完成内容 |
| --- | --- |
| `08089eec` | [Windows 运行器](https://github.com/erocpil/nine-rings/actions/runs/50205645344/job/154837369447)通过 83 项文件宿主测试，含 4 项 NTFS 专项，另有远程保存及传输回归。新目标允许逐项相同的继承授权副本，备份与发布前仍精确比较。 |
| `1083db2c` | 共享 Windows 覆盖保存核验文件身份、DACL 和命名流。Windows GNU 目标下文件服务及测试通过交叉编译和 Clippy。该提交在 Windows 运行器发现自动继承导致保存误报，后续修复见上。macOS Rust 工作区和九环共 311 项通过，另 1 项私人备份演练按配置跳过。三浏览器保存相关定向回归 Cross 174 项、九环 84 项通过。 |
| `4e92d45a` | [本地复制](../decisions/010-native-copy.md)支持按传输编号停止和独立的当前文件进度。macOS 原生临时文件核验复制中断与扩展属性，跨卷边界注入错误。三浏览器复制相关定向回归 Cross 123 项、九环 42 项通过。浏览器模拟 Tauri，定向批次存在交集。 |
| `c6594247` | 修正九环局部阅读的流程编号测试。滚动到底后先核对末行，再定位回第三阶段检查全局编号。此前 GitHub Test 在 `f6df9cd5` 的失败已本地复现，修正后三浏览器通过，[远端 Test](https://github.com/erocpil/nine-rings/actions/runs/50093223814) 在 `7e256930` 复验通过。 |
| `5f62ba7d`、`69a512d0` | Cross 与九环的共享监听在失联后重试并保留轮询。自动核验遇到系统报告需下载的文件时等其恢复后再读正文。macOS 临时文件实测创建和原子替换，云占位和监听配额用模拟桥接验证。 |
| `10c122f5`、`31156e1f` | 九环长文档测试复用跨浏览器粘贴。Cross 和九环局部阅读覆盖多张表格及多段代码，修正贴底和章节定位。三浏览器定向回归中 Cross 生产包 198 项通过，九环开发包 220 项通过，另 2 项只在 Chromium 使用 CDP。 |
| `dde65e00`、`ddd8c54e`、`e0c8c3b5` | Cross 保存、关闭与全选按活动窗口和视图分发。两款编辑器的隐藏 Markdown 视图解除全选监听。三浏览器测试覆盖模拟输入法、非拉丁键盘和剪贴板事件。原生输入法及系统菜单仍需实机验收。 |
| `8adc6860`、`9d23af46` | 两款编辑器撤销到最近投影的 Markdown 源码。新增和批量删除可唯一匹配的顶层块时保留无关原文。两宿主的三浏览器定向测试覆盖模拟磁盘保存，未替代安装版实测。 |
| `10ac1dd7` | 托盘右键可直接显示最近使用的 Cross Editor，没有窗口时恢复标签或打开空窗口。 |
| `da4a5d03`、`cbb648b4` | 两款编辑器在块模式下可确认删除当前块并单步撤销。磁盘 Markdown 可保留明确定位的单块删除周围的原文。 |
| `6e35d962` | Cross 在目录比较中支持本机与 SSH 文件传输、单向更新、可恢复镜像和双向同步。 |
| `7cea6fca` | 关闭清单可逐篇保存、留草稿或放弃，支持未命名文档集中保存、冲突比较、定位占用标签及同卷移动。 |
| `d66df3e8`、`48e0327d` | 本地和新版 SSH 服务支持保留 UTF-16 与 GB18030 编码。磁盘 Markdown 多块编辑保留未修改原文和交错定义。 |
| `84081ebc` | PDF 增加双页、封面、适应内容宽度和抓手。EPUB 增加分页、本机语音朗读和命名排版预设。两者均可复制位置。 |
| `6081fb49`、`03646ff0` | 文本文件可在多个 Editor 窗口中分别打开。独立文档库可在任一栏固定，支持选择性导入 Nine Rings 备份。 |
| `fc9df323`、`804a762e` | macOS 上 Control 点击兼容两种菜单事件顺序。预览块菜单忽略位置未变的迟到滚动通知。 |
| `66ce2cdc` | Cross 目录栏 Git 摘要支持 Command 单击，直接在 Editor 审阅当前目录。 |
| `ecd81d21` | 复制提交 ID 后原位显示绿色 Copied，宽度固定，一秒后恢复。 |
| `03611cfd` | 授权文件读取和保存核心可关闭桌面依赖独立编译。 |
| `94f7cafc` | Cross 未命名文档、本机草稿持久化、首次保存选择位置、编辑标签及窗口召回。 |
| `1007da5b` | 退出保留磁盘／未命名文件打开清单，恢复顺序与活动项，保留按文件显示偏好。 |
| `cb00bc22` | 共享选区工具、右键原选区保护、子菜单期间父层保持可见；文件定位复用目录标签、失焦误触保护及有界诊断。 |
| `db1f5830` | Cross 更多工具展开状态持久化，源码／渲染及窗口同步。 |
| `20473822` | 状态栏折叠菜单加入渲染正文折叠图标可见性，与源码复用操作、分别记忆；完整／局部只读及 Cross 均接入。 |

九环数据库文档后退、前进由 `useEditorNavigation` 恢复选区。保留的可编辑视图需要用 ProseMirror 同步原生光标，即使历史位置与编辑器状态相同。Firefox 单独复现后，三浏览器各连续五轮核对前进和后退的两个位置。磁盘 Markdown 宿主关闭这条导航路径。

## Cross 文件与阅读工作流（2026-12-17）

- 目录比较和双向冲突判定在 `src/lib/local-files/directory-merge.ts`，执行前复查和逐项结果在 `src/apps/cross/directory-sync.ts`，可恢复移除在 `native/file-host/src/file_core/transfer/retire.rs`。临时 OpenSSH 回环实测二进制分块、断线清理、同名竞争、摘要与权限、移除与重放拒绝、两棵子树收敛。没有在 Gentoo 跨机执行。
- 关闭选择在 `src/apps/cross/close-batch.ts`，跨窗口退出在 `editor_window/shutdown.rs`。隔离 macOS 测试包覆盖第二个窗口取消后两份草稿仍在，以及确认退出后仅恢复保留的草稿。未保存文件跨卷移动仍需先保存并关闭。
- 编码转换在 `native/file-host/src/file_core/text_encoding.rs`。回环验证 UTF-16LE、UTF-16BE 和 GB18030 往返及过期版本拒绝。Markdown 写回见 `src/lib/local-files/markdown-rendered-edit.ts` 和[原文差异与性能记录](../features/large-document-performance.md)。
- 阅读器进度和偏好按文件核对。EPUB 朗读使用本机语音，浏览器测试使用可控的语音接口，macOS WKWebView 静音探针验证控制能力。实际声音、各系统可用语音及辅助功能仍需实机验收。
- 共享 PDF 加载见 `src/lib/pdf-loading-task.ts`。三浏览器验证握手中取消和重新打开。macOS 14.8.2 隔离 Cross 包实测取消、重开两页 PDF、开始渲染及关闭后线程归零。后台 WebView 暂停动画帧，另用测试专用定时器驱动帧回调核对两页文字，未作前台视觉验收。

## Cross 多窗口与文档库（2026-12-18）

- `native/cross/src-tauri/src/editor_session.rs` 保留 v1 打开清单，在可选的 `windows` 中保存分组、活动下标和位置。标签调整、最近关闭和文件移动经过 `editor_window/registry.rs`。启动恢复在 `editor_window/restore.rs`，坐标适配在 `editor_window/geometry.rs`。单独关闭与退出保留标签的语义不同。退出时只更新布局，不能覆盖暂未恢复的标签。
- macOS 14.8.2 隔离 Tauri 包跑过两窗口四文件退出重启、尺寸与坐标、焦点路由、重复打开、拒绝跨窗写入、单窗关闭后再次重启、旧版清单、取消退出和选择性保留草稿。测试副本注入第一个或第二个窗口创建失败、失效根编号，确认降级恢复后直接退出仍保留原始清单。测试副本将这些警告改为日志。未验证真实多屏插拔。
- 该批次本机前端单测 2,955 项通过。原生工作区 211 项、九环 108 项通过，私人备份演练按配置跳过。模拟桥接的 Cross 三浏览器定向回归初跑 3 项超时，降低并发后整组 189 项通过。九环定向回归初跑 2 项 Firefox 超时，单独复跑 Firefox 后三个浏览器合计覆盖 130 项通过，另 2 项侧键用例限 Chromium。

- 窗口注册、同一文件的归属和分阶段退出见[多窗口决策](../decisions/008-cross-editor-windows.md)。文档库的身份、版本和草稿见[文档库决策](../decisions/009-cross-document-library.md)。浏览器只在 Cross 桌面主窗口装配文档库目录标签。目录状态的反序列化须明确启用此能力，不接受库标签上的文件路径或固定目录锚点。
- 标签和目录历史在 `src/lib/local-files/browser-tabs.ts`。文档树及来源适配器在 `src/apps/cross/library/`。桌面命令在 `native/cross/src-tauri/src/document_library.rs`，SQLite 事务在 `native/cross-library/`。Editor 凭已登记文档 ID 访问正文，不获得整库枚举权限。
- 本机三浏览器回归覆盖同名来源、保存失败和恢复、目录历史、跨栏移动、搜索与虚拟树。Cross 浏览器测试使用模拟桥接。隔离 macOS Tauri 包实测从主窗口创建父子文档、打开同名磁盘文件、两种 Markdown 模式自动保存、退出重启和定位已有标签。没有覆盖 Windows、Linux 的安装版交互或用户的实际数据库。
- 导入入口在 `LibraryImportDialog.tsx`，格式处理在 `backup-preview.ts`，勾选与父级索引重建在 `import-plan.ts`。macOS 14.8.2 隔离包向文件控件注入合成 JSON，经真实 WebView 工作线程、Tauri 和 SQLite 写入。24,987,570 字节样本的 2,500 篇正文和 26 个上级节点已逐一核对，并检查外键、无配置写入、非法父级回滚及 Editor 导入权限拒绝。不涉及用户备份或系统文件选择器。

## Cross macOS 菜单栏（2026-12-16）

- `native/cross/src-tauri/src/tray.rs` 优先处理 ⌘H 隐藏整个应用的情况。通过 AppKit 的 `isHidden` 判断，调用 `AppHandle::show` 取消隐藏，再恢复上次聚焦的窗口。仅浏览窗口隐藏或最小化时先召回它。正常显示时保留双窗口切换与单窗口显隐。
- `tray/macos.rs` 在右键跟踪期间挂接 AppKit 菜单，避免菜单在平时接管左键事件。macOS 14 及以上使用 AppKit 的 `activate`。
- macOS 14.8.2 使用独立识别号的测试包，模拟 ⌘H 与菜单栏鼠标事件，验证单窗口、双窗口下浏览器或 Editor 聚焦时隐藏后一次点击恢复原窗口，也覆盖单窗口显隐、窗口切换、最小化召回及右键菜单关闭。模拟点击需释放 Command 修饰键。macOS 26 和 27 实机待复验。

## Cross Git Review（2026-12-14）

- 仓库对比从 `native/git-reader/src/comparison.rs` 读取固定的两个提交，浏览栏和 Editor 共用 `GitCompareView`，已选修订与文件可随审阅跨窗口传递。
- 本地获取、推送、快进及切换分支回执由 `workspace/updates.rs` 核验。普通两父提交合并通过现有暂存与提交入口，确认整个索引、两个父版本和剩余冲突。
- SSH 服务器在仓库发现响应中公布单文件索引能力。索引变更走 Editor 的 Git 命令，由 `workspace/index_transaction.rs` 持有 Git 索引锁并核验后替换。回执缺失后通过重新读取查看状态。
- 本机临时仓库已验证对比分叉和改名、合并保留未暂存内容、真实 HTTP 上游的获取和拒绝推送，以及 OpenSSH 回环的过期请求和回执缺失。Gentoo 跨机连接仍待验收。
- Cross 生产预览的 Git 定向回归在 Chromium、Firefox、WebKit 各通过 20 项，使用模拟 Tauri 桥接。原生 workspace 的 151 项测试及 Clippy 检查通过。

## Cross SSH 工作区（2026-12-03）

- 服务入口在 `native/cross-remote`。主窗口连接后，`native/cross/src-tauri/src/remote.rs` 保存主机和目录资料。浏览、文件树、正文和预览通过 `src/apps/cross/remote-files.ts` 选择数据源。安全与保存边界见[架构决策](../decisions/007-workbench-ssh-workspace.md)。
- macOS 回环使用临时 SSH 服务、配置和工作目录。验证了分页、目录边界、版本拒绝、保存格式及重连。三种浏览器的模拟原生桥接覆盖同名文档、目录比较、编辑回写和保存回执丢失。安装版窗口、跨机、队列传输和同步见[后续待办](../planning/cross-followups.md#远程工作区与目录同步)。

## 安全边界与数据完整性审查（2026-12-01）

- `40d4c700`、`d4ef9029` 和 `84bca95b` 收紧两款应用的 PDF／EPUB 阅读边界。Chromium、Firefox、WebKit 生产预览定向回归和两套 Tauri 自定义协议构建检查通过。macOS 原生 EPUB 测试包已验证资料库与磁盘快速预览的来源限制、书内图片／字体、WAV 元数据和换章。Windows WebView2、Linux WebKitGTK 与正式安装版交互仍待验收。
- `11d891c2` 建立[磁盘保存协议](../decisions/006-disk-text-save.md)，加入多硬链接文件的覆盖保护。`8bbf989f` 加入路径规范等价和多硬链接身份比较，并验证状态锁外的租约释放。`fada6424` 补齐 macOS 磁盘保存故障测试及源码编辑区保留。
- `4f19593c` 和 `9ecee3aa` 增加 macOS APFS 与 Gentoo ext4 覆盖保存的所有者／组、ACL 和扩展属性核验。Windows 附加数据流及 NTFS 故障验收仍待进行。`5fce7e09` 提供受阻草稿入口，`eba50a7d` 对异常迁移保留两端租约和重启恢复记录。
- `7ceb50f4` 增加文件身份和 Unix 状态变更时间。macOS 与 Gentoo 原生测试覆盖同大小／修改时间的文件替换及删除重建。Chromium、Firefox、WebKit 的 Nine Rings 与 Cross 定向回归通过，Cross 使用模拟 Tauri 事件。`638237d4` 扩大磁盘 Markdown 局部写回范围，覆盖列表、GFM 表格和可对应的脚注定义。
- `2315086a` 将渲染查找、替换和跳转接入现有窗口分发器。三种浏览器验证 Nine Rings 数据库／磁盘视图、Cross 保留标签及源码／渲染模式。独立生产测试宿主通过；实际系统菜单与原生输入法另行验收。
- `76e2b043` 修复 Cross 的局部只读全选，长文档 HTML 及模拟 PDF 打印已核对未挂载部分。`4cdab949` 将纯文本快速预览书签从滚动位置单独保存，依据唯一预览文本重新定位。PDF／EPUB 采用各自的修订定位规则，见[阅读状态待办](../planning/cross-followups.md#6-阅读状态原生验收与后续产品改进)。
- `15faeb8d` 将 Git Review 约束在触发它的 Editor 标签。History 与 Changes 的文件列表和差异区可独立滚动，所选文件的信息合并在差异标题行。Chromium、Firefox、WebKit 的 Cross 生产预览定向回归各通过三项。
- 余项与验收条件统一跟踪于[审查待办](../planning/cross-followups.md#安全边界与数据完整性审查待办)。

## 共享编辑器边界与长文档（2026-12-01）

- `1d297829` 将图片读取交给宿主，通过共享组件管理图片对象 URL。`2bfabdd0` 将固定面板偏好交给宿主的存储适配器。`9ee1ae80` 增加独立编辑器生产构建及 `npm run test:editor-host`。使用实际生产产物核验 Worker、KaTeX 字体、Mermaid、正文编辑和停靠面板，Chromium、Firefox、WebKit 各通过一项。
- 九环和 Cross Editor 为达到 400 个受支持顶层块的干净、只读磁盘 Markdown 启用局部渲染。入口在 `LocalMarkdownWorkspace`，能力门在 `RenderedDocumentWorkspace`。两个磁盘宿主通过阅读锚点衔接重载、章节导航和模式切换。既有完整编辑会话保留撤销历史。
- 435 块的磁盘测试在 Chromium 中测得首屏挂载 38 块，切换完整渲染后挂载 435 块。定向测试检查离屏搜索、相对图片、章节定位、Cross 链接前进后退、载入磁盘版本、完整渲染回退和源码保真。Cross 测试使用模拟 Tauri 桥接，安装版交互独立验收。启用条件见[统一文档工作区](../architecture/unified-document-workspace.md#磁盘-markdown-长文档阅读)。
- 本批 `npm run check` 通过，Vitest 278 个文件、2799 项。两套前端生产构建通过。Chromium、Firefox、WebKit 的定向回归在九环各通过 13 项，在 Cross 各通过 6 项。

## 当前应保留的约束

- 两款应用复用 `RenderedDocumentWorkspace`、`DocumentSourceSurface`、`DocumentNavigationWorkspace` 及公共菜单／标题／状态栏，差异由宿主能力与文件服务注入。不要再次维护一套 Cross 专用 Markdown 渲染器。
- 退出应用／窗口保留打开清单；主动关闭文件才删除清单项。未命名草稿、磁盘原文、只读与源码／渲染显示偏好分别维护；取消保存及关闭不得丢内容。
- 显示设置不能写正文、增加编辑撤销步骤或重置折叠。渲染隐藏折叠图标时回收块间加号控制列。插入入口在块号菜单，块号也隐藏时通过标题栏打开当前块菜单。工具栏及菜单仍可展开，目录自身的折叠图标继续显示。
- 原生选区绘制、ProseMirror／CodeMirror 选区、右键菜单焦点要分别核对。WebKit 可在 contextmenu 前重新选择点击单词；只检查 Chromium 不足以证明原选区保留。
- Esc／Left 在级联菜单中逐层返回。浏览器测试应确认按钮的 `aria-expanded` 及菜单层级，不假设一次 Esc 就关闭整条菜单链。
- `useFocusEditorTools` 的 Cross 持久化由 `src/apps/cross/toolbar-preferences.ts` 装配；保持 Nine Rings 原策略。`nr:blockWorkspaceDisplay` 继续维护软换行、高亮、微渲染及编号相关共享偏好。

## 编辑器设置接续

- Nine Rings 编辑器设置与 Cross 的标题栏设置通过 `EditorSettingsContent` 复用，排版继续使用 `EditorAppearancePanel`。Cross 单独保留源码字体及配色，配置应用于磁盘文件与未命名文档；浏览窗口保留配色入口。
- 固定目录／书签可以独立占满侧栏高度。文档状态栏与正文列的分隔线沿用 `document-rail.ts`，后续若增加窗口级信息可另设跨列区域。Cross 相对 Markdown 链接的实测样本和实现边界见[后续待办](../planning/cross-followups.md#markdown-路径跳转检查与更新)。
- 本批通过 `npm run check`（Vitest 2743 项）、两套前端生产构建、Nine Rings 相关 Playwright Chromium 45 项与 WebKit 串行 8 项，以及 Cross 定向 Chromium／WebKit 各 7 项。跨窗口测试通过同一浏览器环境和模拟 Tauri 桥接运行，安装版仍待验收。

## Markdown 跳转验证

磁盘路径解析、源码和渲染标题定位、Cross 跨标签返回、断链修复，以及同一授权根内改名后的预览写入均有定向回归。验证包括原有文件版本变化后拒绝覆盖、未保存来源标签保留、只读与可编辑模式及中文锚点。IELTS 实际示例只读验证定位到核心库「5.1 教育（Education）」。测试使用浏览器和模拟 Tauri，安装版 GUI 保留独立验收。

## Cross 相对图片与 macOS 验证（2026-11-20）

- 快速预览和内置编辑器共用 `src/hooks/useLocalMarkdownImages.ts`，从当前文档目录出发，复用授权根、路径解析和二进制图片预览服务。Markdown 源码保留原始地址。定向 Chromium／WebKit 回归覆盖浏览器目录快照切换、图片 URL 释放、模拟 Tauri 的只读／可编辑渲染与源码切换，以及越界引用不触发原始 URL 请求。
- 本机用独立 bundle ID 构建 ARM64 `.app`，以隔离授权目录和预置的两标签清单启动。通过系统应用终止接口退出并重启后，浏览与编辑窗口均重建，两个标签保持顺序并恢复活动项。只读渲染显示授权根内的 SVG，缺失、越界及指向根外的符号链接显示替代文本。
- 同一授权根内的“更新 Markdown 引用”已接入相对图片。Cross 定向 Chromium／WebKit 回归各 5 项通过，覆盖模拟 Tauri 的目录改名、确认前原文保持、确认后图片和链接更新、预览后磁盘版本变化时拒绝覆盖。源码单元用例补充了移动文档后的图源重算和共享定义只更新一次。

## 共享编辑器回归

820px 窄窗口固定面板和跨模式书签回归已覆盖 Nine Rings 数据库／磁盘入口和 Cross。布局读实际边界，书签核对点击后的光标和重开后的定位。全量与定向结果见[验证记录](../validation/e2e-repair-progress.md#2026-11-20-窄窗口面板与跨模式书签)。

## Cross Finder 与命令行打开

原生打开队列接收 Finder 文件 URL、冷启动参数和单实例转发参数。请求先匹配已有的最具体目录授权，等待标签恢复，再进入独立编辑器的规范路径去重和占用保护。Rust 27 项、共享文件宿主 40 项测试通过，Cross WebKit 退出、重开和保存流程 4 项通过。已构建 ARM64 安装包并核对 Markdown 和纯文本的候选编辑器登记，实际 Finder、运行时命令行和其他系统交互由用户验收。

## Cross 同根文件迁移与保存恢复

- 已保存且无相关草稿的单个普通文件可以在同一授权根内改名或移动。Editor 暂停写入，两端路径保持互斥，排他改名前持久保存迁移记录。保留活动标签、源码／渲染实例及视图偏好。已关闭文件及目录的路径偏好也随普通移动更新。
- 损坏的会话记录和草稿保留原始数据，健康记录继续恢复。桌面普通保存对发布时被移走的实际旧版做核验，发生文件竞争时保留旧版并提示。浏览器在关闭写入流前额外核验，并在失败时取消流。
- 本地通过 `npm run check`、两套生产构建及两套 Rust 测试和 Clippy。Cross 生产包 Playwright Chromium／WebKit 各 103 项通过，Nine Rings 磁盘编辑相关用例各 14 项通过。编辑器桥接使用模拟 Tauri，真实安装版交互与 Windows／Linux 文件系统行为独立验收。

## 尚未确认与后续入口

- **已定位 Cross 右栏副本的直接原因。** 本机记录先恢复四对四个标签，随后 `reveal-file` 将右栏增为五个。旧定位只查活动栏，因此给左栏已有目录另开了一项。定位现在按活动侧优先查找两侧可见行；首次读取旧状态时，只清理诊断与旧定位生成形态均能核实的末尾副本。
- `directory-tab-events` 最多 40 条，保留动作来源、时间、数量和活动侧。原生权限弹窗与定位请求之间是否有因果关系仍待实测。显式「＋」创建的同路径标签和已修改的副本继续保留。
- 当前 macOS 会话未启用界面自动化辅助访问。原生 Command+Q、Command+Tab、系统保存／授权对话框，以及正式安装版重装后定位 Downloads 的路径仍待人工验证。
- 独立 Editor 应用身份仍是设计待办；当前独立窗口不等同独立 app／进程。后续需先设计授权、写入租约、草稿身份与退出协调，见 Cross 待办。

## 验证基线与命令

`20473822` 本地通过 `npm run check`（类型、ESLint、格式、既有脚本、Vitest、覆盖率及 IPC；Vitest 262 文件／2725 项）、`npm run build` 和 `npm run build:cross`。这是当时结果，不是新修改后的保证。2026-12-21 批次中记录的 `npm run check`（306 个文件、3019 项 Vitest）和各批定向 E2E 同样是当时证据。本次交接更新未复跑这些命令。

折叠设置回归：

```sh
npx playwright test e2e/editor/rendered-status-gutter.spec.ts --workers=1
npx playwright test --config=playwright.cross.config.ts --grep 'Markdown 渲染状态栏共用'
```

两条命令各加 `--browser=webkit` 复核。该批 Chromium 6 项、WebKit 6 项通过，覆盖经典／清雅、普通／局部只读和 Cross 只读／可编辑；验证可见性、重载、偏好独立、正文不变。**并未运行完整产品 E2E、安装版 GUI 或本提交远端 CI。**

单元入口：`tests/unit/block-display-settings.test.ts`、`workbench-toolbar-preferences.test.ts`、`workbench-editor-window.test.ts`、`workbench-buffer-documents.test.ts`。不要把这些测试的历史统计相加当作全量回归。

Playwright 独立套件使用不同输出目录；并发使用默认 `test-results` 会互相清理 trace。共享端口 8000 的套件串行运行；Cross 专用 config 使用 1421。服务器／浏览器或 tsx IPC 因沙箱 EPERM 失败时按环境要求申请执行权限，不修改应用来绕过沙箱。

建议新会话开场：

> 继续 Nine Rings／Cross。先读 AGENTS.md、nine-rings-development skill 和 docs/development/session-handoff.md，核对当前分支、工作区与提交；编写本页时 HEAD 为 f6945d9f，开始前再复核。下一项任务：……。提交／推送要求：……。

### 2026-12-18 Cross 异常退出和截屏复验

- macOS 14 的独立测试包使用临时目录、独立应用标识和测试脚本。编辑本地文本，等 IndexedDB 出现新草稿后强制终止该测试进程。再次启动后原标签恢复未保存的正文，磁盘仍为原文。尚未核验系统关机、注销或尚未写入草稿时的恢复。
- 同一测试包把系统截屏命令替换为复制测试 PNG。从 Editor 切回浏览窗口后发起隐藏窗口的截屏，验证失焦、重新获得焦点及输出文件字节。未使用真实屏幕录制权限、外接显示器或 Flameshot。Windows 缩放裁剪及取消仅在模拟桥接中验证。
- 保存失败弹层不再暂停本地草稿。三浏览器生产包的自动保存与草稿定向回归首轮 70 通过、Firefox 状态提示与 WebKit 文档库错误弹层各超时一次，整批重跑 72 通过。模拟文件服务，使用真实浏览器 IndexedDB。

### 2026-12-20 Cross Capture 冻结选窗复验

- macOS 14.8.2 未长期授权时，系统单窗选择器在一次请求内反复重建高亮层。改用单屏一帧后，最初的普通面板仍会出现可见却没有键盘焦点的情况。检查 `native/cross/src-tauri/src/capture/frozen-window.m` 的面板创建和 `picker.m` 的焦点核验。只给离屏视图发送模拟按键无法验证系统焦点交接。
- 修复后用独立测试应用和上述原生实现验证了两次真实系统共享。第一轮按 Esc 取消，无图片返回。第二轮单击蓝色测试窗口，返回 1364 × 850 像素，与 682 × 425 点的窗口在两倍缩放下相符，中心色块校验通过。两次共享流都在本地选窗前停止。未保存截图或写入剪贴板。
- `native/cross/src-tauri/tests/picker-lifecycle.m` 离屏覆盖无法取得焦点时自动退出、右键取消与迟到回调。此次实机验证未覆盖正式安装版、跨显示器或其它 macOS 版本。

### 2026-12-20 Cross Capture 标注窗口复验

- 原生窗口的工作区与还原记录见 `native/cross/src-tauri/src/capture/panel/annotation.rs`。macOS 14.8.2 隔离测试包用合成 PNG 驱动隐藏窗口，模拟移动后点最大化按钮，再触发标题双击。窗口从 1140 × 800 点铺满当时的 1728 × 1009 点工作区，随后恢复原先的位置和大小，系统全屏状态始终关闭。未触发系统取图或读写用户剪贴板。
- `src/apps/cross/capture/AnnotationView.tsx` 管理缩放与平移，`preview.ts` 计算大图局部绘制范围，`MarkSelection.tsx` 只提供屏幕控制点。Chromium、Firefox 和 WebKit 生产包定向回归使用模拟 Tauri 桥接，覆盖独立与联动窗口、文字编辑、控制点、单像素条纹、旋转、超限回退和 PNG 导出。放大镜弧形描边的抗锯齿允许局部色差。
- 正式安装版、多显示器切换以及 Windows 和 Linux 的窗口管理行为仍需实机验收。操作和预览边界见[标注截图](../features/cross-user-manual.md#标注截图)。
