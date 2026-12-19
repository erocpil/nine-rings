import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const native = fileURLToPath(new URL("../native/", import.meta.url));
const cli = fileURLToPath(
  new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url),
);
const args = process.argv.slice(2);
function run(program, options, cwd = native) {
  const child = spawnSync(program, options, { cwd, stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}

// Tauri selects its Rust project from cwd. A --config overlay in Nine Rings'
// cwd would still compile the Nine Rings binary, so always enter the real app.
run(process.execPath, [cli, ...args], resolve(native, "cross"));
if (
  process.platform === "darwin" &&
  args[0] === "build" &&
  !args.includes("--no-bundle")
) {
  const option = (name) =>
    args.includes(name)
      ? args[args.indexOf(name) + 1]
      : args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
  const target = option("--target") ?? "";
  if (
    (!target || target.endsWith("-apple-darwin")) &&
    (option("--bundles") ?? "app").split(",").includes("app")
  ) {
    const flags = args.filter((arg) =>
      ["--locked", "--offline", "--frozen"].includes(arg),
    );
    const debug = args.includes("--debug");
    run(
      process.execPath,
      [
        cli,
        "build",
        ...(debug ? ["--debug"] : []),
        ...(target ? ["--target", target] : []),
        "--bundles",
        "app",
        "--",
        ...flags,
      ],
      resolve(native, "cross-capture"),
    );
    const output = resolve(
      native,
      "cross",
      process.env.CARGO_TARGET_DIR || "../target",
      target,
      debug ? "debug" : "release",
      "bundle/macos",
    );
    const outer = resolve(output, "Cross.app");
    const helpers = resolve(outer, "Contents/Helpers");
    const inner = resolve(helpers, "Cross Capture.app");
    mkdirSync(helpers, { recursive: true });
    run("/usr/bin/ditto", [resolve(output, "Cross Capture.app"), inner]);
    // Sign inside out. The helper's identity never depends on the host's hash.
    const identity = process.env.APPLE_SIGNING_IDENTITY || "-";
    for (const app of [inner, outer]) {
      run("/usr/bin/codesign", ["--force", "--sign", identity, app]);
      run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    }
  }
}
