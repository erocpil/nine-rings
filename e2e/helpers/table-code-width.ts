import { expect, type Locator } from "@playwright/test";

export const longTableCode = "namespace_configuration_path_".repeat(10);
export const vocabularyTable = [
  "| 单词 | 含义与用法 | 示例 |",
  "| --- | --- | --- |",
  "| `curriculum` | 学校课程的整体安排，涵盖不同学科、学习目标和长期的教学计划。 | Some schools develop a curriculum that allows students to study practical subjects and explore different career paths. |",
  "| `essentials` | 学习和工作所需的基本用品和服务。 | Students need to budget for essentials before they plan how to spend any money left over. |",
  "| `facilities` | 这里包括教学设备和学习空间，可以根据课程的内容更换设施。 | Appropriate facilities give students more opportunities to practise in a realistic setting. |",
  "| `complement` | 补充现有内容，使两个部分可以互相配合。 | Group projects can complement the work students complete on their own. |",
  `| \`budget\` | \`${longTableCode}\` | A long identifier can still wrap in a narrow table. |`,
].join("\n");

export async function expectShortTableCodeOnOneLine(table: Locator) {
  const words = table.locator("td:first-child code");
  await expect(words).toHaveCount(5);
  await expect.poll(() => words.evaluateAll(codes => codes.map(code => {
    const range = document.createRange();
    range.selectNodeContents(code);
    return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
  }))).toEqual([1, 1, 1, 1, 1]);
}

export async function expectLongTableCodeWraps(table: Locator) {
  const code = table.locator("code").filter({ hasText: longTableCode });
  await expect(code).toBeVisible();
  await expect.poll(() => code.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
  })).toBeGreaterThan(1);
  const wrapper = table.locator("..");
  const width = await wrapper.evaluate(element => ({ visible: element.clientWidth, total: element.scrollWidth }));
  expect(width.total).toBeLessThanOrEqual(width.visible + 1);
}
