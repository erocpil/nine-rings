import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  pluginRuntime,
  PluginRuntime,
} from "../../src/lib/plugin-system/runtime";
import { workspacePanels } from "../../src/lib/plugin-system/panel-registry";
import { MainViewRegistry } from "../../src/lib/plugin-system/main-view-registry";
import {
  localFileService,
  fileSegments,
  decodeSource,
  decodeSourceAuto,
  MAX_SOURCE_BYTES,
} from "../../src/lib/local-files/service";
import * as environment from "../../src/lib/runtime";
import {
  compileFileListFilter,
  DEFAULT_FILE_LIST_FILTER_INPUT,
} from "../../src/lib/local-files/file-list-filter";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage: (value: unknown) => void = () => {};
  },
}));
const panel = {
  id: "files",
  label: "本地文件",
  icon: "disk",
  renderer: "local-files",
} as const;
function activate() {
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.files", [
    "panels.present",
    "filesystem.files.read",
    "views.present",
  ]);
  workspacePanels.register(owner, panel);
  return owner;
}
function file(path: string, text: string): File {
  const bytes = new TextEncoder().encode(text);
  return {
    name: path.split("/").pop()!,
    webkitRelativePath: "chosen/" + path,
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer,
  } as File;
}
beforeEach(() => {
  pluginRuntime.setEnabled(false);
  localFileService.release();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(false);
});
afterEach(() => {
  pluginRuntime.setEnabled(false);
  localFileService.release();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("cross-root transfer preserves IPC field names and refuses read-only targets and revocation", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.files.write", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  invoke.mockResolvedValueOnce("dest/a.c");
  expect(
    await localFileService.transfer(
      "left",
      "src/a.c",
      "right",
      "dest",
      "a.c",
      false,
    ),
  ).toBe("dest/a.c");
  expect(invoke).toHaveBeenCalledWith("local_files_transfer", {
    rootId: "left",
    node: "src/a.c",
    targetRootId: "right",
    parent: "dest",
    name: "a.c",
    moving: false,
  });
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ "right:dest": true }),
  });
  await expect(
    localFileService.transfer("left", "src/a.c", "right", "dest", "a.c", true),
  ).rejects.toThrow("只读");
  expect(invoke).toHaveBeenCalledTimes(1);
  vi.stubGlobal("localStorage", { getItem: () => null });
  invoke.mockImplementationOnce(async () => {
    localFileService.release();
    return "dest/a.c";
  });
  await expect(
    localFileService.transfer("left", "src/a.c", "right", "dest", "a.c", false),
  ).rejects.toThrow("授权已变化");
});
it("browser transfer fails explicitly rather than falling back to unsafe overwrite", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.files.write", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  await expect(
    localFileService.transfer("left", "src/a.c", "right", "", "a.c", false),
  ).rejects.toThrow("桌面版");
  expect(invoke).not.toHaveBeenCalled();
});
it("rejects escapes, binary data, invalid UTF-8 and over-budget files, preserving CRLF and empty text", () => {
  expect(fileSegments("src/a.c")).toEqual(["src", "a.c"]);
  for (const node of ["../a", "/etc/passwd", "C:\\a", "a/./b", "a//b", "a\0b"])
    expect(() => fileSegments(node)).toThrow();
  expect(decodeSource(new Uint8Array())).toBe("");
  expect(decodeSource(new TextEncoder().encode("a\r\nb\t"))).toBe("a\r\nb\t");
  expect(() => decodeSource(new Uint8Array([0, 1]))).toThrow();
  expect(() => decodeSource(new Uint8Array([255]))).toThrow();
  expect(() => decodeSource(new Uint8Array(MAX_SOURCE_BYTES + 1))).toThrow();
  expect(decodeSourceAuto(new Uint8Array([0xff, 0xfe, 0x61, 0x00]))).toEqual({
    source: "a",
    encoding: "utf-16le",
    bom: true,
  });
  expect(decodeSourceAuto(new Uint8Array([0xfe, 0xff, 0x00, 0x61]))).toEqual({
    source: "a",
    encoding: "utf-16be",
    bom: true,
  });
  expect(decodeSourceAuto(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toEqual({
    source: "a",
    encoding: "utf-8",
    bom: true,
  });
  expect(() => decodeSourceAuto(new Uint8Array([0, 0x61]))).toThrow();
});
it("metadata sorting happens before paging without reading snapshot bodies", async () => {
  activate();
  const files = Array.from({ length: 205 }, (_, index) => {
    const result = file(
      `item-${String(index).padStart(3, "0")}`,
      "x".repeat(index + 1),
    );
    Object.defineProperty(result, "lastModified", { value: index });
    return result;
  });
  const root = localFileService.addFiles(files)!;
  const page = await localFileService.list(root.id, "", 0, {
    sort: "size-desc",
    showHidden: true,
    query: "",
  });
  expect(page.nodes[0].name).toBe("item-204");
  expect(page.next).toBe(200);
  const tail = await localFileService.list(root.id, "", 200, {
    sort: "modified-desc",
    showHidden: true,
    query: "",
  });
  expect(tail.nodes.map((item) => item.name)).toEqual([
    "item-004",
    "item-003",
    "item-002",
    "item-001",
    "item-000",
  ]);
});
it("requires separate file permission; selected snapshots paginate without importing documents", async () => {
  const imageOwner = pluginRuntime.activate.bind(pluginRuntime);
  pluginRuntime.setEnabled(true);
  workspacePanels.register(
    imageOwner("test.image-only", ["panels.present", "filesystem.images.read"]),
    panel,
  );
  expect(() => localFileService.addFiles([file("a.c", "")])).toThrow();
  pluginRuntime.setEnabled(false);
  activate();
  const root = localFileService.addFiles(
    Array.from({ length: 205 }, (_, index) =>
      file(`src/a${index}.c`, "int main() {}\r\n"),
    ),
  )!;
  expect(
    (await localFileService.list(root.id)).nodes.map((item) => item.name),
  ).toEqual(["src"]);
  expect((await localFileService.list(root.id, "src")).nodes).toHaveLength(200);
  expect((await localFileService.list(root.id, "src", 200)).nodes).toHaveLength(
    5,
  );
  expect(await localFileService.read(root.id, "src/a0.c")).toBe(
    "int main() {}\n",
  );
  expect(
    (await localFileService.readSnapshot(root.id, "src/a0.c")).lineEnding,
  ).toBe("crlf");
  await localFileService.remove(root.id);
  await expect(localFileService.read(root.id, "src/a0.c")).rejects.toThrow();
});
it("filters the whole directory before paging and respects each name matching mode", async () => {
  activate();
  const root = localFileService.addFiles([
    ...Array.from({ length: 205 }, (_, index) => file(`a-${index}.c`, "")),
    file("report-directory/guide.md", ""),
    file("Report😀.tar.gz", "abc"),
    file("report.tar.gz", "ab"),
    file("zReport.tgz", "abc"),
  ])!;
  const names = async (
    query: string,
    filter: Partial<typeof DEFAULT_FILE_LIST_FILTER_INPUT>,
  ) => {
    const page = await localFileService.list(root.id, "", 0, {
      sort: "name",
      showHidden: false,
      query,
      ...compileFileListFilter({
        ...DEFAULT_FILE_LIST_FILTER_INPUT,
        ...filter,
      }),
    });
    expect(page.next).toBeNull();
    return page.nodes.map((node) => node.name);
  };
  expect(
    await names("report😀.tar.gz", { nameMatch: "exact", entryType: "file" }),
  ).toEqual(["Report😀.tar.gz"]);
  expect(
    await names("report😀.tar.gz", {
      nameMatch: "exact",
      entryType: "file",
      matchCase: true,
    }),
  ).toEqual([]);
  expect(
    await names("report", { nameMatch: "prefix", entryType: "directory" }),
  ).toEqual(["report-directory"]);
  expect(
    await names(".tgz", { nameMatch: "suffix", filterDirectories: true }),
  ).toEqual(["zReport.tgz"]);
  expect(
    await names("report?.*", {
      nameMatch: "glob",
      extensions: ".tar.gz, md",
      minSize: "0.002",
    }),
  ).toEqual(["report-directory", "Report😀.tar.gz"]);
  expect(() =>
    compileFileListFilter({
      ...DEFAULT_FILE_LIST_FILTER_INPUT,
      minSize: "-0.00001",
    }),
  ).toThrow("非负");
});
it("rejects a read that completes after activation revocation", async () => {
  activate();
  let finish!: (value: ArrayBuffer) => void;
  const slow = file("slow.c", "");
  slow.arrayBuffer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const root = localFileService.addFiles([slow])!;
  const pending = localFileService.read(root.id, "slow.c");
  pluginRuntime.deactivate("test.files");
  finish(new TextEncoder().encode("secret").buffer);
  await expect(pending).rejects.toThrow();
});
it("keeps file views pending for host acceptance and revokes them on disable", () => {
  const runtime = new PluginRuntime();
  runtime.setEnabled(true);
  const views = new MainViewRegistry(runtime);
  const owner = runtime.activate("test.reader", [
    "views.present",
    "filesystem.files.read",
  ]);
  views.register(owner, {
    id: "test.files",
    label: "源码",
    renderer: "local-file",
  });
  const value = { rootId: "root", nodeId: "src/a.c", name: "a.c" };
  const id = views.bind(owner).open("test.files", value);
  expect(views.getSnapshot().current).toBeNull();
  expect(views.accept(id)).toBe(true);
  expect(views.getSnapshot().current?.renderer).toBe("local-file");
  expect(() =>
    views.open(owner, "test.files", { ...value, nodeId: "../secret" }),
  ).toThrow();
  runtime.deactivate(owner.pluginId);
  expect(views.getSnapshot().current).toBeNull();
});

it("reads metadata only for matching live handles, skips a vanished file and honours cancellation", async () => {
  activate();
  const source = new File(["abc"], "target.txt", { lastModified: 123 });
  const getMatch = vi.fn(async () => source);
  const getMissing = vi.fn(async () => {
    throw new DOMException("deleted", "NotFoundError");
  });
  const getExcluded = vi.fn(async () => {
    throw new DOMException("unreadable", "NotAllowedError");
  });
  const files = [
    ...Array.from({ length: 120 }, (_, index) => ({
      kind: "file",
      name: `other-${index}.pdf`,
      getFile: getExcluded,
    })),
    { kind: "file", name: ".target-hidden.txt", getFile: getExcluded },
    { kind: "file", name: "target-deleted.txt", getFile: getMissing },
    { kind: "file", name: "target.txt", getFile: getMatch },
  ];
  vi.stubGlobal("window", {
    showDirectoryPicker: async () => ({
      kind: "directory",
      name: "Root",
      async *values() {
        yield* files;
      },
    }),
  });
  const root = (await localFileService.choose())!;
  const options = {
    sort: "size",
    showHidden: false,
    query: "target",
    filter: { extensions: ["txt"], minBytes: 2 },
  } as const;
  const listing = {
    ...options,
    filter: { ...options.filter, extensions: ["txt"] },
  };
  const page = await localFileService.list(root.id, "", 0, listing);
  expect(page.nodes).toEqual([
    {
      id: "target.txt",
      name: "target.txt",
      directory: false,
      size: 3,
      modifiedMs: 123,
    },
  ]);
  expect(getExcluded).not.toHaveBeenCalled();
  expect(getMatch).toHaveBeenCalledOnce();
  expect(getMissing).toHaveBeenCalledOnce();
  const controller = new AbortController();
  getMatch.mockImplementationOnce(async () => {
    controller.abort();
    return source;
  });
  await expect(
    localFileService.list(root.id, "", 0, listing, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("revoking a separately granted child preserves access through the parent handle and vice versa", async () => {
  activate();
  const leaf = {
    kind: "file",
    name: "leaf.txt",
    getFile: async () => file("leaf.txt", "shared bytes"),
  };
  const child = {
    kind: "directory",
    name: "child",
    async *values() {
      yield leaf;
    },
    async getDirectoryHandle() {
      throw new Error("missing");
    },
    async getFileHandle() {
      return leaf;
    },
  };
  const parent = {
    kind: "directory",
    name: "parent",
    async *values() {
      yield child;
    },
    async getDirectoryHandle() {
      return child;
    },
    async getFileHandle() {
      throw new Error("missing");
    },
  };
  vi.stubGlobal("window", {
    showDirectoryPicker: vi
      .fn()
      .mockResolvedValueOnce(parent)
      .mockResolvedValueOnce(child)
      .mockResolvedValueOnce(child),
  });
  const parentRoot = (await localFileService.choose())!,
    childRoot = (await localFileService.choose())!;
  expect(await localFileService.read(childRoot.id, "leaf.txt")).toBe(
    "shared bytes",
  );
  await localFileService.remove(childRoot.id);
  await expect(
    localFileService.read(childRoot.id, "leaf.txt"),
  ).rejects.toThrow();
  expect(await localFileService.read(parentRoot.id, "child/leaf.txt")).toBe(
    "shared bytes",
  );
  const newChild = (await localFileService.choose())!;
  await localFileService.remove(parentRoot.id);
  expect(await localFileService.read(newChild.id, "leaf.txt")).toBe(
    "shared bytes",
  );
});
it("native image reading is chunked, binary exact and stops before the next chunk on cancellation", async () => {
  activate();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const data = Uint8Array.from(
    { length: 786432 + 7 },
    (_, index) => index % 251,
  );
  const controller = new AbortController();
  let cancel = false,
    reads = 0;
  invoke.mockImplementation(async (command, args) => {
    if (command === "local_files_stat")
      return { size: data.length, modifiedMs: 10 };
    if (command === "local_files_read_asset") {
      reads++;
      if (cancel) controller.abort();
      return data.slice(args.offset, args.offset + args.length).buffer;
    }
    throw new Error(command);
  });
  const image = await localFileService.readImageAsset("root", "large.png");
  // Compare binary buffers directly. Vitest's generic typed-array equality
  // walks every index and can exhaust the test budget under coverage.
  const decoded = Buffer.from(image.split(",")[1], "base64");
  expect(decoded.byteLength).toBe(data.byteLength);
  expect(decoded.equals(Buffer.from(data))).toBe(true);
  expect(reads).toBe(2);
  reads = 0;
  cancel = true;
  await expect(
    localFileService.readImageAsset("root", "large.png", controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(reads).toBe(1);
});
it("native property requests retain scoped root/node/system fields and reject revoked results", async () => {
  activate();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  invoke.mockResolvedValue({ size: 9, modifiedMs: 1, systemShown: true });
  expect(
    (await localFileService.fileProperties("root", "folder/a.c", true))
      .systemShown,
  ).toBe(true);
  expect(invoke).toHaveBeenCalledWith("local_files_properties", {
    rootId: "root",
    node: "folder/a.c",
    system: true,
  });
  invoke.mockImplementation(async () => {
    localFileService.release();
    return { size: 9, modifiedMs: 1 };
  });
  await expect(
    localFileService.fileProperties("root", "folder/a.c"),
  ).rejects.toThrow("授权已变化");
});
it("image preview uses a binary Blob URL rather than expanding the file into a Data URL", async () => {
  activate();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const data = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  invoke.mockImplementation(async (command) => {
    if (command === "local_files_stat")
      return { size: data.length, modifiedMs: 10 };
    if (command === "local_files_read_asset") return data.buffer;
    throw new Error(command);
  });
  const url = await localFileService.readImagePreview("root", "picture.png");
  try {
    expect(url.startsWith("blob:")).toBe(true);
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(data);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("PDF binary preview enforces size budget and exact bytes without text decoding", async () => {
  activate();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const data = new TextEncoder().encode("%PDF-1.7\nexample");
  let size = data.length;
  invoke.mockImplementation(async (command, args) => {
    if (command === "local_files_stat") return { size, modifiedMs: 10 };
    if (command === "local_files_read_asset")
      return data.slice(args.offset, args.offset + args.length).buffer;
    throw new Error(command);
  });
  const create = vi.spyOn(URL, "createObjectURL");
  const blob = await localFileService.readPdfPreview("root", "book.pdf");
  expect(create).not.toHaveBeenCalled();
  expect(blob.type).toBe("application/pdf");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
  size = 250 * 1024 * 1024 + 1;
  await expect(
    localFileService.readPdfPreview("root", "large.pdf"),
  ).rejects.toThrow("250 MiB");
  await expect(
    localFileService.readPdfPreview("root", "bad.exe"),
  ).rejects.toThrow("不是 PDF");
});

it("PDF preflight does not adopt a replacement authorization lifetime", async () => {
  activate();
  vi.spyOn(localFileService, "stat").mockImplementationOnce(async () => {
    localFileService.release();
    return { size: 10, modifiedMs: 1 };
  });
  await expect(
    localFileService.readPdfPreview("root", "book.pdf"),
  ).rejects.toThrow("授权已变化");
  expect(invoke).not.toHaveBeenCalled();
});

it("isolates transfer progress by request, ignores invalid and late events, and keeps disk success authoritative", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.transfer.progress", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  let report!: (value: unknown) => void;
  invoke.mockImplementationOnce(async (_command, args) => {
    report = (value) => args.onProgress.onmessage(value);
    report({
      current: "src/a",
      processedBytes: 10,
      processedFiles: 1,
      elapsedMs: 20,
      phase: "copying",
    });
    report({
      current: "src/a",
      processedBytes: -1,
      processedFiles: 1,
      elapsedMs: 30,
      phase: "copying",
    });
    report({
      current: "/private/path",
      processedBytes: 20,
      processedFiles: 2,
      elapsedMs: 30,
      phase: "copying",
    });
    report({
      current: "src/a",
      processedBytes: 9,
      processedFiles: 1,
      elapsedMs: 30,
      phase: "copying",
    });
    return {
      node: "dest/a",
      progress: {
        current: "src/a",
        processedBytes: 25,
        processedFiles: 2,
        elapsedMs: 40,
        phase: "confirming",
      },
    };
  });
  const observer = vi.fn(
    (
      _progress: import("../../src/lib/local-files/browser-operation-contract").TransferProgress,
    ) => {
      throw new Error(`UI observer failed: ${_progress.current}`);
    },
  );
  await expect(
    localFileService.transfer(
      "left",
      "src/a",
      "right",
      "dest",
      "a",
      false,
      observer,
    ),
  ).resolves.toBe("dest/a");
  expect(observer).toHaveBeenCalledTimes(2);
  expect(observer.mock.calls[1][0]).toMatchObject({
    processedBytes: 25,
    phase: "confirming",
  });
  report({
    current: "src/a",
    processedBytes: 30,
    processedFiles: 3,
    elapsedMs: 50,
    phase: "confirming",
  });
  expect(observer).toHaveBeenCalledTimes(2);
});

it("keeps overlapping transfer channels and counters independent", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.transfer.parallel", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const channels = new Map<string, { onmessage: (value: unknown) => void }>();
  const complete = new Map<string, (value: string) => void>();
  const handle = async (
    _command: string,
    args: { node: string; onProgress: { onmessage: (value: unknown) => void } },
  ) => {
    channels.set(args.node, args.onProgress);
    return new Promise<string>((resolve) => complete.set(args.node, resolve));
  };
  invoke.mockImplementationOnce(handle).mockImplementationOnce(handle);
  const a = vi.fn(),
    b = vi.fn();
  const first = localFileService.transfer(
    "left",
    "a",
    "right",
    "dest",
    "a",
    false,
    a,
  );
  const second = localFileService.transfer(
    "left",
    "b",
    "right",
    "dest",
    "b",
    false,
    b,
  );
  await vi.waitFor(() => expect(channels.size).toBe(2));
  const data = (current: string, processedBytes: number) => ({
    current,
    processedBytes,
    processedFiles: 1,
    elapsedMs: 1,
    phase: "copying",
  });
  channels.get("a")!.onmessage(data("a", 100));
  channels.get("b")!.onmessage(data("b", 2));
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledOnce();
  complete.get("b")!("dest/b");
  await second;
  channels.get("b")!.onmessage(data("b", 3));
  channels.get("a")!.onmessage(data("a", 101));
  expect(b).toHaveBeenCalledOnce();
  expect(a).toHaveBeenCalledTimes(2);
  complete.get("a")!("dest/a");
  await first;
});

it("rechecks activation after loading the IPC module and does not start a revoked transfer", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.transfer.revoked", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const pending = localFileService.transfer(
    "left",
    "a",
    "right",
    "dest",
    "a",
    false,
    vi.fn(),
  );
  pluginRuntime.setEnabled(false);
  await expect(pending).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it("EPUB preview preserves archive bytes, rejects oversize files and never decodes as source", async () => {
  activate();
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const data = new Uint8Array([80, 75, 3, 4, 255, 0]);
  let size = data.length;
  invoke.mockImplementation(async (command, args) => {
    if (command === "local_files_stat") return { size, modifiedMs: 10 };
    if (command === "local_files_read_asset")
      return data.slice(args.offset, args.offset + args.length).buffer;
    throw Error(command);
  });
  const blob = await localFileService.readEpubPreview("root", "book.epub");
  expect(blob.type).toBe("application/epub+zip");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
  size = 100 * 1024 * 1024 + 1;
  await expect(
    localFileService.readEpubPreview("root", "large.epub"),
  ).rejects.toThrow("100 MiB");
  await expect(
    localFileService.readEpubPreview("root", "bad.bin"),
  ).rejects.toThrow("不是 EPUB");
  const abort = new AbortController();
  abort.abort();
  await expect(
    localFileService.readEpubPreview("root", "book.epub", abort.signal),
  ).rejects.toThrow();
});

it("routes abort only to its transfer, validates partial bytes and awaits the native receipt", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate("test.files.stop", [
    "panels.present",
    "filesystem.files.read",
    "filesystem.files.write",
  ]);
  workspacePanels.register(owner, panel);
  vi.spyOn(environment, "isTauriRuntime").mockReturnValue(true);
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    localFileService.transfer(
      "left",
      "src/a",
      "right",
      "",
      "a",
      false,
      undefined,
      aborted.signal,
    ),
  ).rejects.toThrow("TRANSFER_CANCELLED:");
  expect(invoke).not.toHaveBeenCalled();
  const abort = new AbortController();
  const report = vi.fn();
  let finish!: () => void;
  invoke
    .mockImplementationOnce(async (_, args) => {
      const partial = {
        current: "src/a",
        phase: "copying",
        processedBytes: 0,
        processedFiles: 0,
        elapsedMs: 10,
        currentBytes: 5,
        currentSize: 10,
      };
      args.onProgress.onmessage(partial);
      for (const currentBytes of [-1, 4, 11, NaN, 0.5, undefined]) {
        args.onProgress.onmessage({ ...partial, currentBytes });
      }
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return "a";
    })
    .mockResolvedValueOnce(true);
  const pending = localFileService.transfer(
    "left",
    "src/a",
    "right",
    "",
    "a",
    false,
    report,
    abort.signal,
  );
  await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
  expect(report.mock.calls[0][0]).toMatchObject({
    currentBytes: 5,
    processedBytes: 0,
  });
  const id = invoke.mock.calls[0][1].transferId;
  expect(id).toBeTruthy();
  abort.abort();
  expect(invoke).toHaveBeenLastCalledWith("local_files_cancel_transfer", {
    transferId: id,
  });
  finish();
  await expect(pending).resolves.toBe("a");
  const other = new AbortController();
  invoke.mockResolvedValueOnce("b");
  await localFileService.transfer(
    "left",
    "src/b",
    "right",
    "",
    "b",
    false,
    report,
    other.signal,
  );
  expect(invoke.mock.calls[2][1].transferId).not.toEqual(id);
  other.abort();
  expect(invoke).toHaveBeenCalledTimes(3);
});
