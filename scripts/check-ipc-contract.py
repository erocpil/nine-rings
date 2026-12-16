#!/usr/bin/env python3
"""
Tauri IPC 静态契约检查

检查 tauri.ts 中所有 invoke() 调用是否在 lib.rs 中注册，
以及 lib.rs 注册的命令是否有对应的 Rust 函数定义。

用法：
  python3 scripts/check-ipc-contract.py

退出码 0 = 通过, 1 = 发现未注册命令, 2 = 脚本错误
"""

import os
import re
import sys

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TAURI_TS = os.path.join(PROJECT_ROOT, "src", "lib", "storage", "tauri.ts")
TAURI_DRIVER_TS = os.path.join(PROJECT_ROOT, "src", "lib", "storage", "tauri-driver.ts")
NATIVE_SEARCH_TS = os.path.join(PROJECT_ROOT, "src", "lib", "storage", "native-search-rebuild.ts")
TEMPLATE_TAURI_TS = os.path.join(PROJECT_ROOT, "src", "lib", "storage", "template-tauri.ts")
IMAGE_LIBRARY_TS = os.path.join(PROJECT_ROOT, "src", "lib", "image-library", "directory-service.ts")
LIB_RS = os.path.join(PROJECT_ROOT, "src-tauri", "src", "lib.rs")
COMMANDS_DIR = os.path.join(PROJECT_ROOT, "src-tauri", "src", "commands")
SHARED_COMMANDS_DIR = os.path.join(PROJECT_ROOT, "native", "file-host", "src")
WORKBENCH_RS = os.path.join(PROJECT_ROOT, "native", "cross", "src-tauri", "src", "main.rs")

# ── 1. 提取 tauri.ts 中所有 invoke(command, ...) 调用 ──

def extract_invoke_commands(filepath: str) -> list[tuple[str, int, str]]:
    """返回 [(command_name, line_number, raw_line), ...]"""
    commands = []
    with open(filepath) as f:
        for i, line in enumerate(f, 1):
            # match invoke<...>("command_name", ...) or invoke("command_name", ...)
            m = re.search(r'invoke(?:<.+>)?\("([^"]+)"', line)
            if m:
                cmd = m.group(1)
                commands.append((cmd, i, line.strip()))
    return commands

# ── 2. 提取 lib.rs generate_handler! 中注册的命令 ──

def extract_registered_commands(filepath: str) -> set[str]:
    """从 lib.rs 的 generate_handler! 宏中提取所有注册的 Tauri command 名称"""
    registered = set()
    with open(filepath) as f:
        content = f.read()

    # 只匹配 generate_handler![ ... ] 内的 commands::module::function
    handler_match = re.search(r'generate_handler!\[(.*?)\]', content, re.DOTALL)
    if handler_match:
        handler_body = handler_match.group(1)
        for entry in handler_body.split(','):
            path = entry.strip()
            if re.fullmatch(r'(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*', path):
                registered.add(path.split('::')[-1])

    return registered

# ── 3. 检查 Rust command 函数是否存在 ──

def check_rust_command_exists(command_name: str) -> bool:
    """检查是否有对应的 Rust #[tauri::command] 函数定义"""
    # 搜索所有 commands/ 下的 .rs 文件
    for root, _dirs, files in (entry for directory in [COMMANDS_DIR, SHARED_COMMANDS_DIR, os.path.dirname(WORKBENCH_RS)] for entry in os.walk(directory)):
        for fname in files:
            if not fname.endswith(".rs"):
                continue
            fpath = os.path.join(root, fname)
            with open(fpath) as f:
                content = f.read()
            # 匹配同步和异步的公开 Tauri command 函数。
            pattern = rf'#\[(?:tauri::)?command\]\s*\n\s*(?:pub\s+)?(?:async\s+)?fn\s+{re.escape(command_name)}\b'
            if re.search(pattern, content, re.MULTILINE):
                return True
    return False

# ── 4. 主逻辑 ──

def main():
    errors = 0
    warnings = 0

    print("=" * 60)
    print("Tauri IPC 静态契约检查")
    print("=" * 60)

    # 4.1 提取前端 invoke 调用
    tauri_invokes = extract_invoke_commands(TAURI_TS)
    driver_invokes = extract_invoke_commands(TAURI_DRIVER_TS)
    template_invokes = extract_invoke_commands(TEMPLATE_TAURI_TS)
    native_search_invokes = extract_invoke_commands(NATIVE_SEARCH_TS)
    native_menu_invokes = extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "lib", "native-menu-service.ts"))

    with open(IMAGE_LIBRARY_TS) as source:
        image_source = source.read()
    image_invokes = [
        (match.group(1), image_source[:match.start()].count("\n") + 1, match.group(0))
        for match in re.finditer(r'native(?:<[^;]*?>)?\("(image_library_[^"]+)"', image_source)
    ]

    with open(os.path.join(PROJECT_ROOT, "src", "lib", "local-files", "service.ts")) as source:
        file_source = source.read()
    image_invokes += [
        (match.group(1), file_source[:match.start()].count("\n") + 1, match.group(0))
        for match in re.finditer(r'native(?:<[^;]*?>)?\("(local_files_[^"]+)"', file_source)
    ]

    # 4.2 提取后端注册列表
    registered = extract_registered_commands(LIB_RS)

    # The independent app must implement the same file service wire contract,
    # while intentionally omitting Nine Rings document/database commands.
    workbench = extract_registered_commands(WORKBENCH_RS)
    file_commands = {command for command, _, _ in image_invokes if command.startswith("local_files_")}
    lifetime = extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "native-lifecycle.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "native-view-menu.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "custom-tools.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "editor-window.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "host.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "buffer-documents.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "useBatchDestination.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "git", "port.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "library", "port.ts"))
    lifetime += extract_invoke_commands(os.path.join(PROJECT_ROOT, "src", "apps", "cross", "transfer.ts"))
    for command in sorted((file_commands | {command for command, _, _ in lifetime}) - workbench):
        print(f"❌ 独立工作台未注册共享文件命令: {command}")
        errors += 1
    for command in sorted(workbench):
        if not check_rust_command_exists(command):
            print(f"❌ 独立工作台命令无实现: {command}")
            errors += 1
    print(f"独立工作台共享文件契约: {len(file_commands)}；注册命令: {len(workbench)}")

    # 4.3 检查每个 invoke 命令是否注册
    unregistered: list[tuple[str, int, str, str]] = []  # (cmd, line, file, line_content)

    for cmd, line, raw in tauri_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "tauri.ts", raw))

    for cmd, line, raw in driver_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "tauri-driver.ts", raw))
    for cmd, line, raw in template_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "template-tauri.ts", raw))

    for cmd, line, raw in native_menu_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "native-menu-service.ts", raw))

    for cmd, line, raw in native_search_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "native-search-rebuild.ts", raw))

    for cmd, line, raw in image_invokes:
        if cmd not in registered:
            unregistered.append((cmd, line, "directory-service.ts", raw))
    print(f"目录服务调用（图片/本地文件）: {len(image_invokes)}")

    print(f"搜索重建 invoke 调用: {len(native_search_invokes)}")
    print(f"\n前端 invoke 调用: {len(tauri_invokes)} (tauri.ts) + {len(driver_invokes)} (tauri-driver.ts)")
    print(f"模板 invoke 调用: {len(template_invokes)} (template-tauri.ts)")
    print(f"lib.rs 注册命令:  {len(registered)}")

    # 4.4 检查注册命令是否有 Rust 实现
    missing_impl = []
    for cmd in sorted(registered):
        if not check_rust_command_exists(cmd):
            missing_impl.append(cmd)

    # ── 输出结果 ──

    if unregistered:
        print(f"\n❌ 未注册的 IPC 命令 ({len(unregistered)}):")
        for cmd, line, fname, raw in unregistered:
            print(f"  {fname}:{line}  invoke(\"{cmd}\", ...)")
        errors += len(unregistered)
    else:
        print("\n✅ 所有 invoke 命令均已注册")

    if missing_impl:
        print(f"\n⚠️  注册但未找到 Rust 实现的命令 ({len(missing_impl)}):")
        for cmd in missing_impl:
            print(f"  {cmd}")
        warnings += len(missing_impl)
    else:
        print("✅ 所有注册命令均有 Rust 实现")

    # 4.5 检查 adapter 方法在两种实现间的覆盖
    print(f"\n--- 适配器方法覆盖 ---")
    print("（TODO: 解析 StorageAdapter 接口并对比 IDB/Tauri 实现）")

    # ── 总结 ──
    print(f"\n{'=' * 60}")
    if errors > 0:
        print(f"结果: ❌ 发现 {errors} 个未注册命令, {warnings} 个警告")
        print("这些命令在 Tauri 桌面端调用时会静默失败。")
        print("请注册缺失命令或迁移到通用 Op 路径。")
        sys.exit(1)
    elif warnings > 0:
        print(f"结果: ⚠️  0 个未注册命令, {warnings} 个警告（注册但无 Rust 实现）")
        print("警告被视为错误以阻止未实现命令进入 CI。")
        print("请实现缺失的 Rust 函数或从 lib.rs 移除注册。")
        sys.exit(1)
    else:
        print("结果: ✅ 全部通过")
        sys.exit(0)


if __name__ == "__main__":
    main()
