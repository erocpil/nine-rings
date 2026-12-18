import { describe, expect, it } from "vitest";
import {
  pictureFolder,
  pictureName,
  pictureSource,
  savePicture,
} from "../../src/apps/cross/screenshot";
import { localMarkdownImageNode } from "../../src/lib/local-files/markdown-images";

describe("Cross screenshot attachment targets", () => {
  it("keeps a readable timestamp and distinct names even in one second", () => {
    const now = new Date(2026, 11, 18, 2, 4, 9);
    expect(pictureName(now)).toMatch(
      /^Screenshot-20261218-020409-[a-f0-9]{8}\.png$/,
    );
    expect(pictureName(now)).not.toBe(pictureName(now));
  });
  it("preserves dotted names and resolves escaped image paths under the document", () => {
    expect(pictureFolder("a/doc.design.MD", "document")).toBe(
      "doc.design.assets",
    );
    expect(pictureFolder(".md", "document")).toBe(".md.assets");
    expect(pictureFolder("a/readme.md", "shared")).toBe("assets");
    expect(pictureFolder("a/readme.md", "inline")).toBeUndefined();
    expect(
      localMarkdownImageNode("a/doc (1).md", "doc%20%281%29.assets/test.png"),
    ).toBe("a/doc (1).assets/test.png");
  });
  it("refuses unexpected destinations and oversized links before writing", async () => {
    const png = new Blob(["screenshot"], { type: "image/png" });
    const target = { rootId: "local", node: "doc.md" };
    await expect(pictureSource(png, undefined, undefined, 5)).rejects.toThrow(
      "4 MiB",
    );
    await expect(pictureSource(png, target, "assets", 5)).rejects.toThrow(
      "4 MiB",
    );
    await expect(
      savePicture({ rootId: "workbench-remote-test", node: "" }, png),
    ).rejects.toThrow("本地");
    await expect(savePicture(target, new Blob(["not png"]))).rejects.toThrow(
      "PNG",
    );
  });
});
