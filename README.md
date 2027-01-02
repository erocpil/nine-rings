# Nine Rings · 九环

[项目文档导航](./docs/README.md) · [构建指南](./BUILDING.md)

[![CI](https://github.com/erocpil/nine-rings/actions/workflows/ci.yml/badge.svg)](https://github.com/erocpil/nine-rings/actions/workflows/ci.yml)
[![Tauri v2](https://img.shields.io/badge/Tauri-2.0-ffc131?logo=tauri)](https://tauri.app)
[![React 18](https://img.shields.io/badge/React-18-61dafb?logo=react)](https://react.dev)
[![Flutter](https://img.shields.io/badge/Flutter-3.41-02569B?logo=flutter)](https://flutter.dev)
[![Rust](https://img.shields.io/badge/Rust-🦀-dea584?logo=rust)](https://rust-lang.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript)](https://typescriptlang.org)
<br/>
[![Linux (Tauri)](https://img.shields.io/badge/Linux-🐧_Tauri-FCC624?logo=linux&logoColor=black)](https://nightly.link/erocpil/nine-rings/workflows/tauri-linux/main/nine-rings-tauri-linux-x86_64.zip)
[![macOS ARM64 (Tauri)](https://img.shields.io/badge/macOS_ARM64-🍎_Tauri-000?logo=apple)](https://nightly.link/erocpil/nine-rings/workflows/tauri-macos/main/nine-rings-tauri-macos-arm64.zip)
[![macOS Intel (Tauri)](https://img.shields.io/badge/macOS_Intel-暂不支持-888?logo=apple)](https://nightly.link/erocpil/nine-rings/workflows/tauri-macos/main/nine-rings-tauri-macos-x64.zip)
<br/>
[![Win (Tauri)](https://img.shields.io/badge/Win-🦀_Tauri-0078D6?logo=windows&logoColor=white)](https://nightly.link/erocpil/nine-rings/workflows/tauri-windows/main/nine-rings-tauri-windows-x64.zip)
[![Android](https://img.shields.io/badge/Android-3DDC84?logo=android&logoColor=white)](https://nightly.link/erocpil/nine-rings/workflows/ci/main/flutter-apk.zip)
[![Web PWA](https://img.shields.io/badge/Web-PWA-FF7139?logo=pwa)](https://dist-navy-five-94.vercel.app)

> 九环绕指，一念成文。

**Nine Rings** 是一款本地优先的跨平台文档应用。通过文档树组织内容，支持富文本与 Markdown 编辑、标签分类、导入导出、版本历史和 PDF/EPUB 阅读。

---

## 功能

| 模块 | 说明 |
|------|------|
| **富文本编辑** | TipTap 编辑器，支持标题、列表、引用、代码块（行号与常用语言语法高亮）、图片、链接、可编辑 Markdown 表格 |
| **流程块** | `flow` 围栏或工具栏插入阶段式说明，连续主线、折叠、复制与块编辑/实时预览；ideas 内置示例（[使用说明](./docs/features/flow-presentation.md)） |
| **Markdown 粘贴** | 剪贴板粘贴自动识别 Markdown / HTML 表格并保留结构，长文防重复粘贴 |
| **标签系统** | 文档标签、概念关联和筛选 |
| **搜索与跳转** | 全文搜索、命中定位、持久化正文书签；`Ctrl/Cmd+P` 按最近访问快速切换文档 |
| **文档管理** | P.A.R.A. 目录 × Zettelkasten 概念 × Diátaxis 类型 三维分类，MOC 视图，自定义根路径 |
| **版本历史** | 自动保存版本快照，支持回退 |
| **回收站** | 软删除，可配置自动清理天数 |
| **主题** | 8 套配色（浅 / 深 / 暗 / 静 / 蔚 / 粋 / 雅 / 幟） |
| **编辑体验** | 会话恢复、查找对话框、Vim Normal/Insert/Visual、块级行号 / 插入按钮、响应式工具栏 |
| **文件管理** | 导入 / 导出 JSON 全量备份（含配置与非敏感用户设置）；Markdown → Nine Rings 一键导入（脚本或设置面板） |
| **PDF 阅读与批注** | 横向/纵向阅读、搜索、书签、摘录；高亮/下划线/删除线、自由文本、矩形/圆形/直线/箭头，并可另存为标准批注 PDF |
| **EPUB 阅读与批注** | 本地导入无 DRM 的 EPUB 2/3，支持封面书架、全文搜索、目录导航、精确进度、书签、稳定文字高亮/备注、摘录回源、专注模式及三种阅读主题 |
| **PWA** | 离线可用，Service Worker 缓存策略，可安装到桌面 |
| **多框架** | Web（React） + macOS / Linux / Windows（Tauri） + macOS / iOS / Android（Flutter，核心功能已实现） |

---

## 编辑器导航

- macOS Tauri 提供系统菜单中的工作区、File 文档操作、格式与界面操作，跟随活动文档、只读和弹层状态更新；原有界面入口保留。详见[macOS 系统菜单](./docs/features/macos-native-menu.md)。

- 普通模式可通过标题旁的“书签”、工具栏“更多”或正文右键菜单管理书签；`Ctrl/Cmd+Shift+M` 切换当前位置书签。书签随文档保存，跳转时会自动展开所在的折叠章节。
- Vim 模式下，`i` 进入 Insert、`Esc` 返回 Normal；`Ctrl+F/B` 整页移动、`Ctrl+D/U` 半页移动、`Ctrl+E/Y` 单行滚动。
- Vim Normal 模式可用 `m{a-z}` 设置命名书签，使用 `'{a-z}` 跳转。Normal/Visual 优先处理 Vim 键位，粗体、斜体、行内代码等格式快捷键只在 Insert 模式生效。

## 备份范围

手动 JSON 导出、紧急恢复文件和 GitHub 全量快照共用相同备份格式，包含文档、Markdown 任务列表、正文书签、应用配置、界面相关的非敏感用户设置，以及最后打开的文档与其光标/滚动位置。恢复成功后应用会自动重新载入并立即应用这些设置。本地 PDF、EPUB 原文件及其设备阅读进度、批注和书签不进入备份；由阅读器创建的摘录笔记会正常进入备份。GitHub Token、密码、密钥和授权凭据始终排除，恢复后需要在当前设备重新提供。

普通回收站文档与普通文档版本历史不进入上述备份；加密版本通过 `protected_versions` 单独保留。PDF/EPUB 阅读数据可另行导出单书 `*.reading.json`。提交/推送本项目源码不会备份应用数据库。完整边界见[当前设计总览](./docs/architecture/current-design.md#11-备份保护与多窗口)。

---

## 技术栈

```
┌─ 前端 ─────────────────────────────────────┐
│  React 18  +  TypeScript  +  TipTap        │
│  Zustand (状态)  +  Vite 6 (构建)          │
│  PWA: Custom Service Worker  +  IndexedDB             │
├─ 桌面端 (Tauri) ───────────────────────────┤
│  Rust + SQLite + Tauri v2 IPC              │
│  macOS / Linux / Windows                   │
├─ 移动端 & macOS 桌面 (Flutter) ────────────┤
│  Dart + SQLite (sqflite)                   │
│  Android / iOS / macOS                     │
├─ 共享 ─────────────────────────────────────┤
│  数据契约: YAML Schema (schema/)           │
│  内容格式: Quill Delta JSON                │
└────────────────────────────────────────────┘
```

### 数据契约

Web、Tauri 与 Flutter 共享 `schema/note.yaml` 和 `schema/config.yaml` 作为字段与默认值的事实来源。共享字段需同步生成物并验证导入导出；这不代表各端已支持全部正文扩展或相同的 Markdown 呈现。

### 内容格式

持久化与 JSON 交换使用应用扩展的 [Quill Delta](https://quilljs.com/docs/delta/) JSON。React 富文本编辑使用 TipTap / ProseMirror，通过转换器生成 Delta；源码编辑使用 CodeMirror，解析与预览由源码派生。Flutter 使用 flutter_quill 直接读写 Delta，尚未迁移 React 的 CommonMark/GFM 内核。富文本与整篇源码的撤销历史目前独立。

### 当前关键设计

[当前设计总览](./docs/architecture/current-design.md)汇总内容权威、保存与恢复、三文档驻留、首页与分栏、Markdown、搜索、大文档性能、阅读资料库和平台边界，并链接各专题。历史设计与未实现计划不作为当前功能承诺。

### 插件体系规划

首次可信内置插件宿主的前置条件已完成：受限命令、内部 SDK、编辑/保存修订、事件和生命周期已接入并通过[前置审计](./docs/plugins/plugin-readiness-audit.md)。公开 SDK 和第三方脚本尚未开放；[声明式插件包](./docs/plugins/plugin-package-installation.md)支持本机核验、确认安装、更新及启停。标准与 SDK 草案见[插件体系设计](./docs/plugins/plugin-system-design.md)。日期时间、文档统计和多参数图片插入已提供内置入口；新增[词汇学习插件](./docs/plugins/plugin-vocabulary-learning.md)，展示指定路径下手动生成的词汇 Markdown，分开保留词典释义、搭配及可折叠例句，中央学习视图不改写原文；新增[图片查看分栏](./docs/plugins/plugin-local-image-panel.md)，支持授权本机目录与文档图片查看、缩放平移、预览旋转和插入文档；图片分栏默认在中央区域打开，正文弹层可转到[主区域视图](./docs/plugins/plugin-main-area-views.md)，关闭恢复原文档；新增[文档树展示扩展](./docs/plugins/plugin-panel-presentation.md)，高级设置开启插件功能后，右侧列表展示内置插件的名称、类型、简介和状态，点击名称打开配置弹层；文档树可调整字体、字号、行高、提示、辅助信息及工具栏。目录展示已复用同一展示边界，统一渲染/源码目录排版、章节路径提示和当前标题定位；书签和随记展示也已接入，支持独立排版、提示、辅助信息与展示排序，保留锚点/分组及宿主操作，[风格主题资源](./docs/plugins/plugin-theme-resources.md)已接入七组浅深配色、可选排版建议和缺失回退，默认关闭、默认跟随内置风格且保留用户排版优先级；本机安装支持成对主题、新建/插入模板、文本片段、受限宏和元数据查询，另有[编号展示扩展](./docs/plugins/plugin-numbering-display.md)，分别接管块号与源码行号的排版、配色和折叠符号，停用恢复内置设置；另有[状态栏展示插件](./docs/plugins/plugin-status-bar.md)，统一渲染、源码与局部只读的信息项、顺序及排版；围栏渲染另需 C4 门禁。

[本地文件夹工作区](./docs/features/local-folder-workspace.md)通过默认停用的内置插件提供授权目录浏览、源码编辑与版本核验保存、Markdown/Mermaid/Flow 预览、文件创建和根内移动、桌面系统回收站、未保存草稿汇总及目录全文搜索。源码、目录、书签与同词匹配使用[共享导航组件](./docs/features/source-navigation-components.md)；[统一文档工作区](./docs/architecture/unified-document-workspace.md)提供两种布局及共享标题、工具栏和菜单，来源适配器负责文件能力；本地文件和恢复草稿不进入数据库文档或 GitHub 备份。Web 按运行时能力提供写入和移动，不支持目录授权时使用可编辑但不能覆盖原文件的目录快照。真实文件系统与权限验收边界见上述文档。

插件适配前的代码基线为 `v0.1.0`（`05e624a`）。当前 Web/Tauri 产品版本已提升至 `0.3.0`，首次内置宿主的 R1～R6 已完成；主题以外的第三方贡献及公开 SDK 仍有独立门禁。SDK、插件和内容格式的版本独立管理，执行步骤见[插件适配版本与发布计划](./docs/plugins/plugin-release-plan.md)，当前状态见[产品完善与插件推进待办](./docs/plugins/plugin-readiness-todo.md)。

---

## 开发指南

本项目为开发者提供完整的开发规范和流程指南。

### 开发环境

运行 `npm ci` 安装锁定依赖，再使用 `npm run dev` 启动开发服务器。OpenCode、Codex 等开发代理从仓库根目录读取 [AGENTS.md](./AGENTS.md)，并按任务阅读相关设计文档。可选环境配置见 `.env.example`。

### 核心开发原则

所有开发者必须遵循 [AGENTS.md](./AGENTS.md) 中的五大核心原则：

1. **增量修改优先** - 通过小的、有意义的改动逐步改进代码库，避免无必要的大规模重构
2. **公共接口修改检查** - 修改公共 API 前必须搜索所有调用方，确保向后兼容
3. **测试执行规范** - 修改完成后必须执行相关测试，**严禁**为了通过测试删除原有测试
4. **设计决策规范** - 对不确定的设计决策先提出方案，不擅自改变架构
5. **开发流程规范** - 遵循完整的开发流程检查清单

### 提交前检查

提交前执行项目已有检查；公共接口的调用方兼容性仍需代码审阅：

```bash
# 完整项目检查
npm run check

# 检查测试覆盖
npm run test:coverage

# 检查所有测试
npm run test
```

### 开发流程检查清单

**修改前：**
- [ ] 确认修改范围：只修改需要的部分
- [ ] 搜索相关调用方（修改公共接口时）
- [ ] 阅读相关文档（AGENTS.md、架构分析报告）
- [ ] 评估修改的影响范围
- [ ] 制定增量实施计划

**修改后：**
- [ ] 运行所有单元测试
- [ ] 运行所有集成测试
- [ ] 检查测试覆盖率（>=80%）
- [ ] 运行开发构建
- [ ] 确认没有删除原有测试
- [ ] 更新相关文档
- [ ] 执行提交

### 文档参考

- [AGENTS.md](./AGENTS.md) - 完整的开发代理行为准则
- [架构审查候选项](./docs/planning/architecture-analysis.md) - 待验证的审查建议与评估要求

---

## 快速开始

### Web 开发

```bash
npm install

# 本机 + 局域网访问（适合手机端调试）
npx vite --host 0.0.0.0 --port 8000

# 仅本机访问
npx vite --port 8000
# → http://localhost:8000
```

### Cross

运行 `npm run dev:cross`，打开 `http://127.0.0.1:1421/cross.html`。原型与 Nine Rings 共用双栏浏览、比较、搜索和预览代码，独立保存浏览设置。现已复用源码编辑器，可全文查看、编辑和导出副本；支持写入的授权目录可保存原文件，目录快照不能覆盖原文件。具备恢复草稿和未保存离开保护，完整 Markdown 渲染与目录操作继续分批接入；已增加独立 macOS 桌面入口。

`bash scripts/with-local-tools.sh npm run tauri:cross -- dev` 启动独立桌面开发版；macOS ARM64 构建使用 `bash scripts/with-local-tools.sh npm run tauri:cross -- build --target aarch64-apple-darwin --bundles app -- --locked`。共享原生文件服务在 `native/file-host/`，授权与草稿使用独立应用数据。

构建生成的 `Cross.app` 位于 `.local-tools/target/aarch64-apple-darwin/release/bundle/macos/`。如已安装旧版，请先退出旧应用，再用新包替换 `/Applications` 里的应用。应用数据沿用原系统标识存放，首次启动会继承已有设置。

安装后可以从 Finder 的「打开方式」选择 Cross 打开 Markdown 或纯文本，也可以运行 `open -a "/Applications/Cross.app" "$PWD/notes.md"`。直接运行应用包内的 `Contents/MacOS/cross-files` 时，可传入多个文件路径，支持按调用目录解析相对路径。请先在 Cross 授权文件所在目录。已经打开的文件会激活原标签。

`npm run build:cross` 输出到 `.local-tools/cross-dist/`，不会覆盖 Nine Rings 构建。范围、限制及后续步骤见[独立产品计划](docs/future-evolution/dual-pane-standalone.md)。

### Web 构建

```bash
npm run build         # 产物在 dist/
python3 serve.py      # 静态服务 → http://localhost:1420
```

### 关键功能冒烟回归

```bash
npm run test:smoke   # 编辑器、折叠、EPUB、PDF、会话恢复与设置关键链路
```

### Tauri 桌面端

环境要求：Rust ≥ 1.77。

**Linux** 系统库：

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev \
  libsoup-3.0-dev libjavascriptcoregtk-4.1-dev patchelf
```

**macOS** 无需额外系统库，Xcode Command Line Tools 即可：

```bash
xcode-select --install
```

构建：

```bash
npm install
npm run tauri build
```

产物位置：

| 平台 | 产物 |
|------|------|
| Linux | `src-tauri/target/release/bundle/deb/*.deb`、`.rpm`、`.AppImage` |
| macOS | `src-tauri/target/release/bundle/dmg/*.dmg` |
| Windows | `src-tauri/target/release/bundle/msi/*.msi`、`nsis/*.exe` |

详情：[`docs/development/TAURI_BUILD.md`](./docs/development/TAURI_BUILD.md)

### Markdown 导入

应用内「设置 → Markdown 导入」支持直接选择 `.md` 文件，配置目录、文档类型与标签，无需脚本。

脚本方式（批量导入目录）：

```bash
# 1. 启动 Vite dev server
cd ~/src/nine-rings
npx vite --host 0.0.0.0 --port 8000

# 2. 浏览器确认 F12 看到 [dev-import] 已启动

# 3. 导入（另一个终端）
python3 scripts/md-to-nine-rings.py --serve --port 8000 --path areas/nine-rings ./docs
```

**注意**：`--serve` 依赖 Vite dev server 的 `/__import` 端点，生产构建（`npm run build` + `serve.py`）不支持。不可同时启动两者（端口冲突导致导入失效）。

详情：[`docs/features/md-import.md`](./docs/features/md-import.md)

### Flutter 移动端

> 状态：核心功能已实现（文档 CRUD、标签、搜索、回收站、版本历史），尚未与 Web 版完成 parity。

环境要求：Flutter SDK ≥ 3.9.2，macOS 需 Xcode。

```bash
cd flutter_app

# 安装依赖
flutter pub get

# macOS 桌面
flutter build macos

# iOS 模拟器
flutter run

# iOS 真机
flutter run -d <device_id>

# Android APK
flutter build apk
```

> 完整步骤（从 GitHub clone 到产物运行）见 [`docs/development/FLUTTER_BUILD.md`](./docs/development/FLUTTER_BUILD.md)。

当前 Flutter 版实现的功能：

| 功能 | 状态 |
|------|------|
| 按日期浏览笔记 | ✅ |
| 笔记创建 / 编辑 / 删除 | ✅ |
| 富文本编辑（flutter_quill） | ✅ |
| 标签系统 | ✅ |
| 全文搜索 | ✅ |
| 回收站（软删除 / 恢复） | ✅ |
| 版本历史 | ✅ |
| 主题（浅色 / 深色跟随系统） | ✅ |
| 文档树 / P.A.R.A. 系统 | ❌ 待实现 |
| 属性面板 / Zettelkasten | ❌ 待实现 |
| Markdown 导入 | ❌ 待实现 |
| PWA / Service Worker | N/A |

---

## 项目结构

```
nine-rings/
├── src/                  # React 前端源码
│   ├── components/       # UI 组件（编辑器块 gutter、文档树、MOC 等）
│   ├── hooks/            # 自定义 hooks
│   ├── lib/              # 工具库 (API, Delta 转换, Markdown 解析/导入/序列化, 表格, 存储)
│   ├── stores/           # Zustand 状态管理
│   ├── types/            # TypeScript 类型定义
│   └── extensions/       # TipTap 自定义扩展（代码块行号、搜索高亮等）
├── src-tauri/            # Tauri 桌面端 (Rust)
│   └── src/
│       ├── commands/     # IPC 命令
│       ├── db/           # SQLite 数据库层
│       ├── service/      # 业务逻辑
│       └── export/       # 导出模块
├── flutter_app/          # Flutter 移动端
│   └── lib/
│       ├── database/     # SQLite 层
│       ├── models/       # 数据模型
│       ├── screens/      # 页面
│       └── widgets/      # 组件
├── schema/               # 共享数据契约 (YAML)
├── docs/                 # 设计文档
├── scripts/              # 工具脚本
├── tests/                # 单元 / 集成测试（tsx）
├── e2e/                  # Playwright 端到端测试
└── public/               # PWA Service Worker + 图标
```

---

## 文档

| 文档 | 说明 |
|------|------|
| [`docs/architecture/current-design.md`](./docs/architecture/current-design.md) | 当前关键设计与约束的统一入口，区分已实现能力与后续计划 |
| [`docs/architecture/editor-authority-and-workspace.md`](./docs/architecture/editor-authority-and-workspace.md) | 内容权威、三文档驻留、块工作区同步与源码边界 |
| [`docs/plugins/plugin-system-design.md`](./docs/plugins/plugin-system-design.md) | 插件体系草案、宿主/SDK 契约与分阶段验证 |
| [`docs/plugins/plugin-readiness-audit.md`](./docs/plugins/plugin-readiness-audit.md) | 首次可信内置宿主前置门禁、调用边界与验证范围 |
| [`docs/plugins/plugin-panel-presentation.md`](./docs/plugins/plugin-panel-presentation.md) | 文档树/目录展示实现与书签、随记及风格的扩展规划 |
| [`docs/plugins/plugin-release-plan.md`](./docs/plugins/plugin-release-plan.md) | 插件适配基线与版本提升计划 |
| [`docs/development/TAURI_BUILD.md`](./docs/development/TAURI_BUILD.md) | Tauri 桌面端完整构建指南（macOS / Linux / Windows） |
| [`docs/development/FLUTTER_BUILD.md`](./docs/development/FLUTTER_BUILD.md) | Flutter 移动端 + macOS 桌面构建指南（macOS / iOS） |
| [`docs/architecture/TAURI_DESIGN.md`](./docs/architecture/TAURI_DESIGN.md) | Tauri 架构设计文档 |
| [`docs/architecture/document-system-design.md`](./docs/architecture/document-system-design.md) | 文档管理系统设计（P.A.R.A. × Zettelkasten × Diátaxis） |
| [`docs/features/document-tree-move-design.md`](./docs/features/document-tree-move-design.md) | 文档树移动设计（路径规则、原子事务、交互、跨端契约与测试） |
| [`docs/architecture/backup-architecture.md`](./docs/architecture/backup-architecture.md) | 当前快照备份架构与演进边界 |
| [`docs/sync/sync-snapshot-hardening-design.md`](./docs/sync/sync-snapshot-hardening-design.md) | 手动同步的兼容、基线、发布恢复、资产与测量设计 |
| [`docs/sync/github-backup.md`](./docs/sync/github-backup.md) | GitHub 备份使用指南（Token 生成、配置、多设备工作流） |
| [`docs/features/future-evolution.md`](./docs/features/future-evolution.md) | 长期产品与技术演进方向（知识工作流、同步、隐私、AI、平台与商业化） |
| [`docs/planning/engineering-improvement-plan.md`](./docs/planning/engineering-improvement-plan.md) | 按优先级跟踪的工程整改计划、阶段任务与验收标准 |
| [`docs/features/md-import.md`](./docs/features/md-import.md) | Markdown 导入工具使用指南（`md-to-nine-rings.py`） |
| [`docs/features/markdown-import.md`](./docs/features/markdown-import.md) | Markdown 导入格式说明 |
| [`docs/features/document-table-of-contents.md`](./docs/features/document-table-of-contents.md) | `/toc` 自动目录、标题级别与手写目录跳转 |
| [`docs/features/markdown-compatibility.md`](./docs/features/markdown-compatibility.md) | CommonMark/GFM 兼容范围、平台边界和内容契约 |
| [`docs/validation/markdown-gfm-audit.md`](./docs/validation/markdown-gfm-audit.md) | GitHub Markdown 兼容性核查、已确认差异与修复优先级 |
| [`docs/development/macos-platform-analysis.md`](./docs/development/macos-platform-analysis.md) | macOS 客户端方案分析（Tauri vs Flutter vs 原生） |
| [`docs/development/lessons-learned.md`](./docs/development/lessons-learned.md) | 开发经验记录（踩坑、模式、判断） |
| [`schema/note.yaml`](./schema/note.yaml) | 数据格式定义（Note / NoteVersion / ProtectedPath / Template） |
| [`schema/config.yaml`](./schema/config.yaml) | 配置字段定义 |

---

## CI

> Nine Rings 的 GitHub CI 自 2027-01-02 起暂时停用，相关检查改在本地执行。Cross CI 与共享检查继续运行，恢复方式见 [构建文档的 CI/CD 一节](./docs/development/TAURI_BUILD.md)。

[`.github/workflows/ci.yml`](.github/workflows/ci.yml)

| Job | 说明 | Runner |
|-----|------|--------|
| `Web Frontend` | `npm ci` → `tsc && vite build` → schema `--check` | ubuntu-22.04 |
| `Tauri Desktop (Linux)` | Web 构建 + Rust 编译 → `.deb`、`.AppImage` | ubuntu-22.04 |
| `Tauri Desktop (Windows)` | Web 构建 + Rust 编译 → `.msi`、`.exe` | windows-2022 |
| `Tauri Desktop (macOS)` | Web 构建 + Rust 编译 → ARM64 `.dmg`（Intel 暂不支持） | macos-14 |
| `Flutter (Android APK)` | `pub get` → `analyze` → `build apk --debug` | ubuntu-22.04 |

自动触发：`push` / `pull_request` to `main`。

### 下载最新 CI 构建产物

| 平台 | 下载 |
|------|------|
| 🪟 Windows（`.msi` + `.exe`） | [**下载最新**](https://nightly.link/erocpil/nine-rings/workflows/ci/main/tauri-windows.zip) |
| 🐧 Linux（`.deb` + `.AppImage`） | [**下载最新**](https://nightly.link/erocpil/nine-rings/workflows/ci/main/tauri-linux.zip) |
| 🍎 macOS Apple Silicon（`.dmg`） | [**下载最新**](https://nightly.link/erocpil/nine-rings/workflows/tauri-macos/main/nine-rings-tauri-macos-arm64.zip) |
| 🍎 macOS Intel（`.dmg`） | ⏳ 暂不支持 |
| 🤖 Android（`.apk`） | [**下载最新**](https://nightly.link/erocpil/nine-rings/workflows/ci/main/flutter-apk.zip) |
| 🌐 Web 前端（`dist/`） | [**下载最新**](https://nightly.link/erocpil/nine-rings/workflows/ci/main/web-dist.zip) |

> 以上链接指向 `main` 分支最近一次 CI 成功的产物。下载后解压即可使用。
> 由 [nightly.link](https://nightly.link) 提供中转，无需 GitHub 登录。
>
> ⚠️ **Linux 和 Android 版本仅通过 CI 构建验证，未经实际运行测试。**

> Tauri macOS 由独立 workflow 构建 ARM64 和 Intel 两种 `.dmg`。产物未配置 Apple Developer 签名，首次打开时可能需要在“系统设置 → 隐私与安全性”中手动允许。Flutter macOS/iOS 仍需本地构建。详见 [`docs/development/FLUTTER_BUILD.md`](./docs/development/FLUTTER_BUILD.md)。

---

## License

MIT © [erocpil](https://github.com/erocpil)

Nord（北境）与 Dracula Classic（德古拉）配色依照各自的 MIT 许可证使用；原作者版权声明与许可全文见 [主题第三方许可声明](./public/third-party-theme-licenses.txt)。该文件会随 Web 和 Tauri 桌面版的前端资源一起打包。

手动逐实体同步（Web/Tauri 0.3.0）：首次迁移、选择合并与中断恢复见[同步指南](./docs/sync/incremental-sync.md)。Flutter 对新协议仍保持关闭；升级不会自动迁移已有备份。

工程资料：[当前关键设计](./docs/architecture/current-design.md) · [工程设计地图与复用经验](./docs/architecture/engineering-design-map.md) · [2026-10-18 代码审查](./docs/validation/code-review-2026-10-18.md)。
