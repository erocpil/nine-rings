# macOS 系统菜单

两款 macOS 应用的系统菜单使用英文。菜单按命令作用的对象分组：应用级设置位于应用菜单，文档生命周期和输出位于 File，内容修改和查找位于 Edit，正文格式位于 Format，显示方式位于 View，跳转位于 Go，窗口管理位于 Window。用分隔线区分不同任务，用子菜单收纳同一操作的多个选项，用勾选标明当前模式，用省略号标明执行前还有后续输入。应用内入口和原有快捷键继续可用。分组参考 [Apple 菜单栏指南](https://developer.apple.com/design/human-interface-guidelines/the-menu-bar)、[Typora 导出](https://docs.typora.io/guide/export)、[Typora 编辑](https://docs.typora.io/guide/editing)和 [VS Code 界面布局](https://code.visualstudio.com/docs/editing/getting-started/userinterface)。

## Nine Rings

| 菜单 | 命令范围 |
| --- | --- |
| Nine Rings | About、Settings、服务、隐藏、退出 |
| File | 新建、保存、关闭、只读、属性、版本历史、回收站、导出 Markdown／纯文本／HTML、打印或存储为 PDF |
| Edit | 系统编辑命令、文档撤销／重做、文档查找替换、工作区搜索 |
| Format | 文字、标题和正文、列表、引用、代码、链接、文档格式和源码缩进 |
| View | 源码、专注、工具、侧栏、概览、源码显示、标题折叠、外观和全屏 |
| Go | 工作区首页、快速切换、跳到文档行或块、目录、书签、最近打开／收藏／今日修改 |
| Window | 窗口管理、隐藏主窗口 |
| Help | 系统帮助 |

源码根据 CodeMirror Markdown 语法树识别光标及选区的格式，支持标题与正文切换。转义标记、代码内的 Markdown 和混合选区不会误勾选。受当前风格、布局或只读状态限制的命令显示为禁用。

## File Workbench

应用菜单保留 About 和原有退出确认，并打开当前窗口的设置。File 管理目录授权、新建、标签、保存和导出。Edit 保留 Cocoa 标准编辑命令，并分组提供文档查找、文件剪贴板和批量操作。Format 按照文字、段落、列表、插入、表格与源码整理分组。View 显示预览、文件树、目录和书签。Go 汇集目录历史、文件访问历史和文档定位。Tools 提供命令面板、队列、目录比较、自定义工具和链接检查。Window 可切换 Workbench 与 Editor，Help 提供用户手册。

Workbench 的原生菜单和窗口内菜单读取同一份 `src/apps/file-workbench/menu-catalog.json`。Rust 将菜单命令发送到当前具备对应角色的窗口，浏览与编辑窗口分别同步状态。浏览命令使用活动目录栏，编辑命令使用活动文档及其权限和视图。自定义文件浏览快捷键由目录栏处理。这样 Command+F 在 Workbench 筛选名称，在 Editor 查找正文。面板、模式和显示选项用勾选标明当前状态。

## 命令与状态的权威

`src/lib/native-menu-catalog.json` 仅定义菜单结构、稳定命令 ID、名称及默认原生快捷键；由 Rust 编译进 macOS 应用。它不保存文档或排版状态，不执行插件脚本。

React 活动视图向 `native-menu-registry.ts` 注册现有回调及 enabled/checked 状态。菜单执行的是同一个保存、导航或编辑函数，而不是模拟键盘、匹配按钮文案或复制一套文档实现。格式操作进入原编辑器的撤销和保存链路。分栏菜单与活动栏共用 `activateSidebarPanel`，保留首页快照、悬停/固定模式和插件主视图的挂起/恢复。

保留的后台文档，包括源码编辑器，只在文档激活时注册命令。离开或卸载后撤回；弹层打开期间禁止背景命令，执行时再次检查门禁。切换模式后原视图独有的操作会立即禁用。注册更新替换回调，不先注销再注册，避免短时禁用。

懒加载的 `native-menu-service.ts` 用于 Nine Rings 的 macOS Tauri 主窗口和 File Workbench 的 macOS Tauri 编辑器窗口。两者分别通过 `update_native_menu` 和 `workbench_set_editor_menu` 提交状态，Rust 核验窗口角色并只更新预先安装的项目。状态签名相同时不重复 IPC，异步更新串行合并，避免输入时持续刷新整组菜单。原生勾选项会在命令发出前自行翻转，因此每次命令结束都会重新核对宿主状态，即使命令没有改变内容。主窗口失焦时禁用自定义菜单；Rust 发出命令前也确认主窗口焦点，打印预览等窗口不能误操作背后的文档。

## 原生行为与快捷键

`⌘W` 关闭当前数据库文档或本地文本文件，优先切换到同类 tab 中右侧相邻文件，再尝试左侧；没有其它 tab 时回到空工作区。关闭不删除文件或最近访问记录，非专注模式、隐藏 tab 时同样生效。数据库文档先完成保存，本地文件先等待恢复草稿写入；失败时保留当前文件。活动 tab 的双击关闭与菜单单项关闭复用此入口。

`⌘⇧W` 关闭到托盘，现有 Option+Y 的唤回／隐藏行为保留。移除 Tauri 默认 File 与 Window 菜单占用 `⌘W` 的原生 Close responder，由 File 中的 Close Document 接管；窗口关闭按钮仍关闭到托盘。Windows/Linux 对应 Ctrl+W、Ctrl+Shift+W。普通网页能否收到关闭标签页组合键由浏览器决定，不能保证覆盖浏览器自身的关闭行为；仍可通过 tab 双击或右键菜单关闭文件。

保留 Cocoa 标准编辑响应、窗口管理和已经实现的全屏及退出确认。系统编辑菜单服务于当前原生响应者；正文自己的撤销和重做在 Edit 中使用 Undo Document Edit 和 Redo Document Edit，明确使用 ProseMirror/CodeMirror 历史。快捷键由同一命令表供原生菜单、两种编辑模式和按钮提示使用。macOS 使用 Command，Windows/Linux 使用 Ctrl；原生 Edit 菜单的撤销、重做、剪切、复制和粘贴继续交给当前响应者，不额外注册重复的加速键。网页中浏览器保留的快捷键能否覆盖取决于浏览器；无法覆盖时仍可用工具栏和原有入口。

常用分配参考 [Notion 官方快捷键](https://www.notion.com/help/keyboard-shortcuts)，结合编辑器已有操作：

| 操作 | macOS | Windows/Linux |
| --- | --- | --- |
| 粗体／斜体／行内代码 | ⌘B / ⌘I / ⌘E | Ctrl+B / Ctrl+I / Ctrl+E |
| 删除线／引用 | ⇧⌘X / ⇧⌘B | Ctrl+Shift+X / Ctrl+Shift+B |
| 链接 | ⌘K | Ctrl+K |
| 无序／有序／待办列表 | ⇧⌘8 / ⇧⌘7 / ⇧⌘9 | Ctrl+Shift+8 / Ctrl+Shift+7 / Ctrl+Shift+9 |
| 正文／H1–H6 | ⌥⌘0 / ⌥⌘1–6 | Ctrl+Alt+0 / Ctrl+Alt+1–6 |
| 代码块／清除文字格式 | ⌥⌘C / ⌘\ | Ctrl+Alt+C / Ctrl+\ |
| 查找／替换／跳转行或块 | ⌘F / ⌥⌘F / ⌘G | Ctrl+F / Ctrl+Alt+F / Ctrl+G |
| 全局搜索／快速切换 | ⇧⌘F / ⌘P | Ctrl+Shift+F / Ctrl+P |
| 新建／保存 | ⌘N / ⌘S | Ctrl+N / Ctrl+S |
| 关闭当前文件／关闭到托盘 | ⌘W / ⇧⌘W | Ctrl+W / Ctrl+Shift+W |
| 设置 | ⌘, | Ctrl+, |
| 源码／专注／更多编辑工具 | ⌥⌘S / ⇧⌘↩ / ⌥⌘T | Ctrl+Alt+S / Ctrl+Shift+Enter / Ctrl+Alt+T |
| 属性／目录／书签 | ⌥⌘↩ / ⌥⌘O / ⌥⌘B | Ctrl+Alt+Enter / Ctrl+Alt+O / Ctrl+Alt+B |
| 导出 Markdown／PDF | ⇧⌘E / ⌥⌘P | Ctrl+Shift+E / Ctrl+Alt+P |
| 工作区首页／返回文档 | ⇧⌘H | Ctrl+Shift+H |

格式命令只作用于活动编辑器，普通输入框和可见模态弹层不被截获；输入法组合及 AltGr 输入不被当作编辑命令。渲染 Vim 的 normal/visual 状态不启用这些原生格式加速键，菜单点击仍可使用。源码内已有的行内代码键统一为 ⌘E / Ctrl+E。

源码取消行内格式时删除实际包围当前光标或选区的语法标记，支持下划线粗斜体和多反引号；部分选中时取消整个包围范围，保留内容和内部其他格式，不重序列化文档。标题转换保留引用/列表前缀，支持常见两行 Setext 标题；代码块内禁用标题转换。

源码格式状态同时写入顶部工具按钮的 aria-pressed、active 和 disabled；选区弹层复用并实时同步这些按钮，不另建解析器。覆盖粗体、斜体、删除线、行内代码、链接、列表、引用、代码块、表格及分隔线；混合选区不误高亮，代码上下文禁用不适用的格式按钮。

专注模式源码也提供更多编辑工具；展开状态与渲染模式共用，在文档切换及模式往返后保持。只隐藏工具栏容器，不卸载 CodeMirror、历史或已打开的搜索/跳转面板。

菜单初始化/同步异常不阻止应用启动。操作失败交给现有应用错误提示；界面中的原入口仍可使用。此命令注册器是宿主内部接口，当前不作为第三方插件的权限或菜单贡献 API。

## 工作区列表的可配置快捷键

Go → Document Lists 中的 Recent Documents、Favorites 和 Modified Today 默认分别使用 Alt+1、Alt+2、Alt+3。命令共用onSummary：第一次显示对应列表并记录分栏快照，再次执行同项恢复原分栏（包括原来隐藏的状态），切换其他列表不会丢失最初快照。菜单勾选跟随宿主的activeSummary。

在设置 → 快捷键 → 工作区列表（窗口内）录制组合，可选择Command/Control、Alt等组合并恢复默认。默认选Alt避免占用浏览器Command/Ctrl+数字的标签页切换。组合保存在hotkeys的workspace_recent/workspace_favorites/workspace_today字段，旧配置缺项时使用默认；可随已有配置备份传递。此类快捷键只在应用窗口内生效，不注册成系统级全局热键。输入法组合、AltGr、模态弹层和已有门禁仍受保护，按住不反复切换列表；录制结束保持设置页焦点，Tab退出录制和鼠标转移焦点不被抢回。

活动命令可携带可选accelerator覆盖默认加速键；nativeMenuSnapshot将其随enabled/checked发至update_native_menu。Rust比较实际已应用的加速键，只有变化时更新；字段缺省保留编译期默认，空字符串清除，自有shortcut=false仍可停用。旧状态DTO兼容，Windows/Linux消费同一字段而不安装macOS菜单，Web和其他桌面由同一命令注册器匹配执行。设置录制检查三项之间、现有全局热键和内置菜单/常见编辑键冲突。

## 验证边界

单元测试覆盖门禁、未知 ID、最新回调、过期清理、状态签名去重与焦点隔离。浏览器回归通过同一注册器验证编辑、模式切换、只读、设置、风格配色和隐藏源码文档隔离，并回归原有工作区菜单与首页往返。File Workbench 的模拟 Tauri 回归覆盖渲染／源码状态、窗口焦点和原生命令分发。IPC 检查包含菜单服务。Rust 编译及测试覆盖原生侧的编译集成。

浏览器模拟不能证明 macOS 顶部菜单的实际位置、系统快捷键截获或 Cocoa 焦点通知；发布前需要在重新构建的 macOS 应用中做原生菜单冒烟验证，特别是设置输入框、打印预览、退出确认及专注模式。

文档文件格式的持久化、兼容和语法加载边界见 [文档文件格式与源码语法](./document-source-languages.md)。

File Workbench 的 Edit → Select All 与 ⌘A 按焦点运行。文件列表全选当前栏，编辑器全选当前正文，文本框全选本框的文字。工具栏和窗口空白处保留当前选区。
