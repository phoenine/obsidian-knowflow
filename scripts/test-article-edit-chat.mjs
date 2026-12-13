import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const tempDir = await mkdtemp(join(tmpdir(), "knowflow-article-edit-chat-"));
await esbuild.build({
  bundle: true,
  entryPoints: { "article-edit-chat": "src/services/chat/article-edit-chat.ts" },
  format: "esm",
  outdir: tempDir,
  platform: "node"
});
const {
  isEditOfferAccepted,
  isArticleEditRequest,
  articleEditPreviewRequest,
  articleForEdit,
  readArticleEdits,
  chatEdits,
  articleEditTargets,
  renderArticleEditReview
} = await import(pathToFileURL(join(tempDir, "article-edit-chat.js")).href);

assert.equal(isArticleEditRequest("把开头那段改短"), true);
assert.equal(isArticleEditRequest("请帮我把第一段改成更短的说法"), true);
assert.equal(isArticleEditRequest("修改一下标题"), true);
assert.equal(isArticleEditRequest("删掉最后一句"), true);
assert.equal(isArticleEditRequest("帮我在第二节后面加上一段说明"), true);
assert.equal(isArticleEditRequest("rewrite the opening"), true);
assert.equal(isArticleEditRequest("能帮我把第二节改短吗？"), true);
assert.equal(isArticleEditRequest("帮我更新代码块到文章中"), true);
assert.equal(isArticleEditRequest("这篇内容有点少"), false);
assert.equal(isArticleEditRequest("我建议把第二节改短"), false);
assert.equal(isArticleEditRequest("可以把第二节改短。"), false);

assert.equal(isArticleEditRequest("为什么要把开头改短？"), false);
assert.equal(isArticleEditRequest("总结一下这篇文章"), false);
assert.equal(isArticleEditRequest("检查当前文章是否过时"), false);
assert.equal(isArticleEditRequest("格式化文章中的代码块"), true);
assert.equal(isArticleEditRequest("这段代码都需要格式化"), true);
assert.equal(isArticleEditRequest("这段代码有 bug，帮我修复一下"), true);
assert.equal(isArticleEditRequest("这段代码里 nam 拼错了，改成 name"), true);
assert.equal(isArticleEditRequest("这段代码有 bug"), false);
assert.equal(isArticleEditRequest("这段代码之前已经格式化了"), false);
assert.equal(isArticleEditRequest("怎么修复这个代码里的 bug？"), false);
assert.equal(isArticleEditRequest("更新"), false);
assert.equal(isArticleEditRequest("好"), false);
assert.equal(isEditOfferAccepted("写进文章"), true);
assert.equal(isEditOfferAccepted("更新"), true);
assert.equal(isEditOfferAccepted("好。"), false);
assert.equal(isEditOfferAccepted("好，但先解释一下"), false);
assert.equal(articleEditPreviewRequest("先别写入，把第二节改短"), "把第二节改短");
assert.equal(articleEditPreviewRequest("把第二节改短，先给我看看"), "把第二节改短");

{
  const article = `${"甲".repeat(20000)}\n目标句子在后面。\n${"乙".repeat(8000)}`;
  const excerpt = articleForEdit(article, "把「目标句子在后面。」改短");
  assert.equal(excerpt.truncated, true);
  assert.ok(excerpt.text.includes("目标句子在后面。"));
  assert.ok(!excerpt.text.endsWith("乙".repeat(8000)));
  const scoped = articleEditTargets(article, "把「目标句子在后面。」改短");
  assert.ok(scoped.truncated);
  assert.equal(scoped.targets[0].kind, undefined);
  assert.ok(scoped.targets[0].text.includes("目标句子在后面。"));
  assert.ok(article.startsWith(scoped.targets[0].text, scoped.targets[0].start));
}
assert.equal(articleForEdit("短文章", "改短").truncated, false);
{
  const article = `${"甲".repeat(26000)}\n    return nam\n`;
  assert.ok(articleForEdit(article, "把 `nam` 改成 `name`").text.includes("    return nam"));
}

assert.deepEqual(readArticleEdits({
  edits: [
    { op: "insert", anchor: "原文", at: "before", text: "新段落" },
    { before: "原文", after: "" },
    { before: "  ", after: "x" },
    { before: "同样", after: "同样" }
  ]
}), [
  { op: "insert", anchor: "原文", at: "before", text: "新段落" },
  { op: "delete", anchor: "原文" }
]);
assert.equal(readArticleEdits({ edits: [{ op: "rename", anchor: "原文" }, { op: "insert", anchor: "原文", text: "新段落" }] }).length, 0);
assert.equal(readArticleEdits({}), null);
assert.equal(readArticleEdits({ edits: "no" }), null);

const note = "开头。\n\n用队列连接生产者和消费者。\n\n结尾。\n";
{
  const markdown = [
    "---", "title: 不要改", "---", "> [!summary]- AI 摘要", "> 不要改", "",
    "# 标题", "介绍。", "", "## 第一节", "- 苹果", "- 梨", "  - 嵌套", "",
    "## 第二节", "正文。", "~~~cpp", "int n;", "~~~", "", "$$", "x=y", "$$",
    "%%", "不要改", "%%", "<!-- knowflow:knowledge-points:start -->", "不要改", "<!-- knowflow:knowledge-points:end -->"
  ].join("\r\n");
  const normalized = markdown.replace(/\r\n/g, "\n");
  const { targets } = articleEditTargets(markdown, "修改文章");
  assert.deepEqual(targets.map(({ kind, text }) => [kind, text]), [
    ["heading", "# 标题"], ["paragraph", "介绍。"], ["heading", "## 第一节"], ["list", "- 苹果\n- 梨\n  - 嵌套"],
    ["heading", "## 第二节"], ["paragraph", "正文。"], ["code", "int n;"]
  ]);
  for (const { text, start } of targets) assert.ok(normalized.startsWith(text, start));
  const scoped = articleEditTargets(markdown, "修改第 2 节");
  assert.deepEqual(scoped.targets.map(({ text }) => text), ["## 第二节", "正文。", "int n;"]);
  const joint = articleEditTargets("~~~cpp\nint a;\n~~~\n引言。\n~~~cpp\nint b;\n~~~\n变量 b 的说明。", "修改第二个代码块，并同步更新下面的说明");
  assert.deepEqual(joint.targets.map(({ text }) => text), ["引言。", "int b;", "变量 b 的说明。"]);
  const selection = { text: "介绍", start: normalized.indexOf("介绍") };
  assert.deepEqual(articleEditTargets(markdown, "改短", selection).targets, [selection]);
}
{
  const large = ["开头", ...Array.from({ length: 60 }, (_, i) => i + "甲".repeat(800)),
    "## 写回", "后面的目标句。", "目标的下一段。", "结尾"].join("\n\n");
  const result = articleEditTargets(large, "把「后面的目标句。」改短");
  assert.equal(result.truncated, true);
  const texts = result.targets.map(({ text }) => text);
  assert.deepEqual(texts.slice(-4), ["## 写回", "后面的目标句。", "目标的下一段。", "结尾"]);
  assert.ok(texts.join("").length <= 24000);
  assert.ok(result.targets.every(({ start, text }) => large.startsWith(text, start)));
}
{
  const markdown = "开头\r\n\r\n~~~python\r\n    first = 1\r\n\r\n\r\n    last = 2\r\n~~~\r\n";
  const normalized = markdown.replace(/\r\n/g, "\n");
  const original = "    first = 1\n\n\n    last = 2";
  const selection = { start: normalized.indexOf("~~~python"), text: normalized.slice(normalized.indexOf("~~~python")) };
  const { targets } = articleEditTargets(markdown, "整理选中的代码", selection);
  assert.deepEqual(targets, [{ start: normalized.indexOf(original), text: original, codeBlock: true }]);
  const before = chatEdits(markdown, [{ op: "replace", anchor: original, text: "    first = 3" }], targets);
  assert.equal(before.items.length, 1, "anchors can match raw indentation and blank lines");
  assert.equal(chatEdits(markdown, [{ op: "delete", anchor: "~~~\r\n" }]).rejected[0].reason, "protected");
}
{
  const prepared = chatEdits(note, [{ before: "用队列连接生产者和消费者。", after: "用队列解耦生产者和消费者。" }]);
  assert.equal(prepared.items.length, 1);
  assert.match(renderArticleEditReview(prepared.items), /要把这次修改写回文章吗/);
}
assert.equal(chatEdits(note, [{ before: "不存在的句子。", after: "新句子。" }]).rejected[0].reason, "missing");
assert.equal(chatEdits("同样。\n\n同样。\n", [{ before: "同样。", after: "不同。" }]).rejected[0].reason, "ambiguous");
assert.equal(chatEdits(note, [{ before: "用队列", after: "用队列" }]).items.length, 0);

await rm(tempDir, { recursive: true, force: true });
console.log("article edit chat tests passed");
