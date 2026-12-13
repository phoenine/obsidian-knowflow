import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const tempDir = await mkdtemp(join(tmpdir(), "knowflow-formatting-"));
await esbuild.build({
  bundle: true,
  entryPoints: {
    "formatting-candidates": "src/services/clipping/formatting-candidates.ts",
    "prompt-blocks": "src/services/clipping/prompt-blocks.ts",
    "clipped-code": "src/services/clipping/clipped-code.ts",
    "reading-structure": "src/services/clipping/reading-structure.ts",
    "detached-lists": "src/services/clipping/detached-lists.ts",
    "literal-html": "src/services/clipping/literal-html.ts",
    "mechanical-edits": "src/services/chat/mechanical-edits.ts"
  },
  format: "esm",
  outdir: tempDir,
  platform: "node"
});
const {
  applyFormattingDecisions,
  applyFormattingEdits,
  assessCodeRestore,
  batchFormattingCandidates,
  collectCodeCandidates,
  collectClippedCodeCandidates,
  collectFencedBlocks,
  sameCodeTokens,
  isSafeCodeReformat,
  matchFormattingBatch,
  needsCodeReformat,
  planCodeFormatting,
  contradictsPythonLabel,
  introducesRestrictedBreak,
  repairBoldFlankingLine,
  preferTextLanguage,
  stripSequentialLineNumbers,
  trimCodeFenceBody
} = await import(pathToFileURL(join(tempDir, "formatting-candidates.js")).href);
const { formatPromptBlocks } = await import(pathToFileURL(join(tempDir, "prompt-blocks.js")).href);
const { prettyJsonBlock, removeClipperFenceSpacing, removePythonClipperSpacing, repairClippedYaml } = await import(pathToFileURL(join(tempDir, "clipped-code.js")).href);
const { repairTableDividers, renumberOrderedLists } = await import(pathToFileURL(join(tempDir, "reading-structure.js")).href);
const { restoreDetachedLists } = await import(pathToFileURL(join(tempDir, "detached-lists.js")).href);
const { detectHighlightRequest, stripHighlights } = await import(pathToFileURL(join(tempDir, "mechanical-edits.js")).href);
const { escapeLiteralHtmlTags } = await import(pathToFileURL(join(tempDir, "literal-html.js")).href);

{
  const lines = ["# config.yaml", "memory:", "  root:./agent_memory", "  inject:", "    max_lines: 200", "    max_bytes: 25600", "    index_only: true"];
  const parseConfig = (source) => {
    if (!source.includes("  root: ./agent_memory")) throw new Error("Malformed YAML path");
    return { memory: { root: "./agent_memory", inject: { max_lines: 200, max_bytes: 25600, index_only: true } } };
  };
  assert.equal(repairClippedYaml(lines.join("\n\n"), parseConfig), lines.join("\n").replace("root:./", "root: ./"));

  const multiline = ["description: |", "  第一行", "  第二行", "options:", "  first: true", "  second: true"].join("\n\n");
  assert.equal(repairClippedYaml(multiline, (source) => ({ description: source.includes("第一行\n\n  第二行") ? "第一行\n\n第二行" : "第一行\n第二行" })), multiline);
}

{
  const header = "| 模型 | 无记忆 | 有记忆 | 增益 |";
  const row = "| 模型 A | 0.644 | 0.833 | +0.189 |";
  const divider = "| --- | --- | --- |";
  assert.equal(repairTableDividers([header, divider, row].join("\n")), [header, "| --- | --- | --- | --- |", row].join("\n"));
  const incomplete = [header, divider, "| 模型 A | 0.644 |"].join("\n");
  assert.equal(repairTableDividers(incomplete), incomplete);
  const escapedHeader = "| 模型 A \\| B | 结果 |";
  const escapedRow = "| 模型 C \\| D | 0.833 |";
  assert.equal(
    repairTableDividers([escapedHeader, "| --- |", escapedRow].join("\n")),
    [escapedHeader, "| --- | --- |", escapedRow].join("\n")
  );
}

{
  const source = ["import os", "import sys", "class Tool:", "    def run(self):", '        text = """第一段', "第二段", '"""', "        print(text)", "        return True"].join("\n\n");
  const expected = ["import os", "import sys", "", "class Tool:", "    def run(self):", '        text = """第一段', "", "第二段", "", '"""', "        print(text)", "        return True"].join("\n");
  assert.equal(removePythonClipperSpacing(source), expected);
  assert.equal(removePythonClipperSpacing(expected), expected);
}

{
  const yaml = ["# config.yaml", "memory:", "  root:./agent_memory", "  inject:", "    max_lines: 200", "    max_bytes: 25600"].join("\n\n");
  assert.equal(removeClipperFenceSpacing(yaml, "yaml"), yaml.replace(/\n\n/g, "\n"));
  const tree = ["agent_memory/", "├─ transcripts/", "│ └─ 2026-11-23/", "│ └─ s_8f3a.jsonl", "├─ notes/", "└─ config.yaml"].join("\n\n");
  assert.equal(removeClipperFenceSpacing(tree, "bash"), tree.replace(/\n\n/g, "\n"));
  const python = [
    "# memory/notes.py",
    "import re, time",
    "NOTE_TEMPLATE = \"\"\"---",
    "",
    "id: {id}",
    "",
    "claim: {claim}",
    "",
    "evidence: {evidence}",
    "",
    "status: {status}",
    "",
    "---",
    "",
    "\"\"\"",
    "def write_note():",
    "    return NOTE_TEMPLATE"
  ].join("\n");
  const compactTemplate = [
    "# memory/notes.py",
    "import re, time",
    "NOTE_TEMPLATE = \"\"\"---",
    "id: {id}",
    "claim: {claim}",
    "evidence: {evidence}",
    "status: {status}",
    "---",
    "\"\"\"",
    "def write_note():",
    "    return NOTE_TEMPLATE"
  ].join("\n");
  assert.equal(removeClipperFenceSpacing(python, "python"), compactTemplate);
  const prompt = ["把经验写进记忆。", "", "下次还会用到的结论才值得记。", "", "每条记忆必须给出依据。", "", "一条记忆只讲一件事。", "", "没有依据就不要写入。"].join("\n");
  assert.equal(removeClipperFenceSpacing(prompt, "text"), prompt);
  assert.equal(removeClipperFenceSpacing(["def run():", "", "    return 1"].join("\n"), "python"), ["def run():", "", "    return 1"].join("\n"));
}

{
  const source = ["...python", "", "def build\\_injection(root):", "", "　　return root", "", "下一段正文。"].join("\n");
  const candidates = collectClippedCodeCandidates(source);
  assert.equal(candidates.length, 1);
  assert.equal(applyFormattingDecisions(source, candidates, [{ id: candidates[0].id, action: "wrap-code", throughLine: 5 }]),
    ["```python", "def build_injection(root):", "", "    return root", "```", "", "下一段正文。"].join("\n"));
}

{
  const repair = repairBoldFlankingLine;
  for (const heading of ["## **一、背景**", "### 这是**重点**", "## **甲** 与 **乙**", "## ***粗斜***",
    "## 语法 `**`", "## https://example.com/a**", "## 转义\\**"]) {
    assert.equal(repair(heading), heading);
  }
  assert.equal(repair("## 孤立标记**"), "## 孤立标记");
  assert.equal(repair("- **创意构思：**Claude Opus 5.5"), "- **创意构思：** Claude Opus 5.5");
  assert.equal(repair("**五、构建体系：**一个产品的几条片子"), "**五、构建体系：** 一个产品的几条片子");
  assert.equal(repair("**以 Knockin' 为例：**这是一款"), "**以 Knockin' 为例：** 这是一款");
  assert.equal(repair("**（这个）看看效果**试试"), "**（这个）看看效果**试试", "valid span (punctuation inside, text after) stays untouched");
  assert.equal(repair("**（这个）看看效果**"), "**（这个）看看效果**", "valid span at line end stays untouched");
  assert.equal(repair("测试 **（这个）看看效果：** 试试"), "测试 **（这个）看看效果：** 试试", "space before opening and after closing keeps a valid span untouched");
  assert.equal(repair("文字**“引号”**后面"), "文字 **“引号”** 后面");
  assert.equal(repair("**结尾。**\n"), "**结尾。**\n");
  assert.equal(repair("- **隐喻**：**用一个画面代替概念。**《名片》讲"), "- **隐喻**：**用一个画面代替概念。**《名片》讲", "already valid spans stay untouched");
  assert.equal(repair("**休闲鞋**后面直接接文字"), "**休闲鞋**后面直接接文字");
  assert.equal(repair("**标题：** 正文"), "**标题：** 正文");
  assert.equal(repair("`**a：**b` 和 **c：**d"), "`**a：**b` 和 **c：** d", "inline code is preserved");
  assert.equal(repair("`` `**a：**b` `` 和 **c：**d"), "`` `**a：**b` `` 和 **c：** d");
  assert.equal(repair("***粗斜：***字"), "***粗斜：***字");
  assert.equal(repair("**：**字"), "**：** 字");

  // Not prose: link targets, longer code spans, wikilinks, HTML, URLs and inline math keep every byte.
  assert.equal(repair("[文档](https://example.com/a**b-**c)"), "[文档](https://example.com/a**b-**c)", "link target");
  assert.equal(repair("![图](https://example.com/a**b-**c.png)"), "![图](https://example.com/a**b-**c.png)", "image target");
  assert.equal(repair("[文档](<https://example.com/a**b-**c>)"), "[文档](<https://example.com/a**b-**c>)", "angle-bracket link target");
  assert.equal(repair("[文档](https://example.com/a_(b)**x：**y)"), "[文档](https://example.com/a_(b)**x：**y)", "link target with parentheses");
  assert.equal(repair("``code ` **x：**y``"), "``code ` **x：**y``", "double-backtick code span containing a backtick");
  assert.equal(repair("``a`` 和 **c：**d"), "``a`` 和 **c：** d", "prose after a code span is still repaired");
  assert.equal(repair("[[a**b-**c]]"), "[[a**b-**c]]", "wikilink");
  assert.equal(repair("<span data-x=\"**a：**b\">字</span>"), "<span data-x=\"**a：**b\">字</span>", "html attribute");
  assert.equal(repair("见 https://example.com/a**b-**c 说明"), "见 https://example.com/a**b-**c 说明", "bare URL");
  assert.equal(repair("公式 $a**b：**c$ 结束"), "公式 $a**b：**c$ 结束", "inline math");

  // Prose around those spans is still repaired, and a literal next to the closing ** counts as the neighbour.
  assert.equal(repair("**标题：**正文 [链接](https://x.cn/a**b-**c)"), "**标题：** 正文 [链接](https://x.cn/a**b-**c)");
  assert.equal(repair("**标题：**https://example.com"), "**标题：** https://example.com");
  assert.equal(repair("**标题：**`code`"), "**标题：**`code`", "code span after punctuation is already valid flanking");
  assert.equal(repair("**标题：**[[笔记]]"), "**标题：**[[笔记]]", "wikilink starts with punctuation, already valid");
}

{
  const article = [
    "配置如下：",
    "",
    "apiVersion: v1",
    "kind: Pod",
    "metadata:",
    "  name: nginx",
    "",
    "配置结束。"
  ].join("\n");
  const { possibleCode: candidates } = collectCodeCandidates(article);
  const code = candidates.find((candidate) => candidate.type === "possible-code");
  assert.ok(code);
  const formatted = applyFormattingDecisions(article, candidates, [
    { id: code.id, action: "wrap-code", language: "yaml" }
  ]);
  assert.ok(formatted.includes("```yaml\napiVersion: v1\nkind: Pod\nmetadata:\n  name: nginx\n```"));
}

assert.equal(
  stripSequentialLineNumbers("1type: Metric\n2title: Revenue\n3description: 收入"),
  "type: Metric\ntitle: Revenue\ndescription: 收入"
);
{
  const numberedData = "```text\n1 apple\n2 banana\n3 carrot\n```";
  const dataCandidates = collectCodeCandidates(numberedData).fencedCode;
  assert.equal(dataCandidates.length, 1);
  assert.equal(applyFormattingDecisions(numberedData, dataCandidates, [{ id: dataCandidates[0].id, action: "keep" }]), numberedData);

  const numberedClip = "```yaml\n1type: Metric\n2title: Revenue\n3description: 收入\n```";
  const clipCandidates = collectCodeCandidates(numberedClip).fencedCode;
  assert.equal(clipCandidates.length, 1);
  assert.equal(applyFormattingDecisions(numberedClip, clipCandidates, [{ id: clipCandidates[0].id, action: "strip-line-numbers" }]),
    "```yaml\ntype: Metric\ntitle: Revenue\ndescription: 收入\n```");
}
assert.equal(
  stripSequentialLineNumbers("1company-knowledge/\n2├── index.md\n3└── log.md"),
  "company-knowledge/\n├── index.md\n└── log.md"
);
assert.equal(
  stripSequentialLineNumbers("2024\n2025\n2026"),
  "2024\n2025\n2026",
  "non-sequential numeric content must be preserved"
);

assert.equal(
  preferTextLanguage("观测 → 轨迹 → 挖掘 → 经验 → 召回 → 运行 → 再观测"),
  true,
  "arrow-chain prose must prefer text language"
);
assert.equal(
  preferTextLanguage("const value = 1;\nexport function run() {}"),
  false,
  "real code must not prefer text language"
);
assert.equal(
  preferTextLanguage("# 中文标题\n正文内容"),
  false,
  "Chinese Markdown must remain eligible for language classification"
);
assert.equal(
  preferTextLanguage("标题: 中文\n描述: 内容"),
  false,
  "Chinese YAML must remain eligible for language classification"
);
assert.equal(
  sameCodeTokens("const value=1;", "const value = 1;"),
  true,
  "whitespace-only formatting must be accepted"
);
assert.equal(
  sameCodeTokens("const value=1;", "const value = 2;"),
  false,
  "token changes must be rejected"
);
assert.equal(sameCodeTokens("cmd \\  --flag", "cmd \\\n  --flag"), true, "shell continuation may be split");
assert.equal(sameCodeTokens("\\#define X", "#define X"), false, "a literal backslash cannot be dropped from an existing fence");

{
  const mangledPython = {
    content: 'def add(size,con):    cho(1)    r.sendafter("Size: ",str(size))    r.sendafter("Content: ",con)',
    fenceLanguage: "python"
  };
  const formattedPython = [
    "def add(size,con):",
    "    cho(1)",
    '    r.sendafter("Size: ",str(size))',
    '    r.sendafter("Content: ",con)'
  ].join("\n");
  assert.equal(isSafeCodeReformat(mangledPython, formattedPython), true, "model line breaks and indentation must be accepted");
  assert.equal(
    isSafeCodeReformat(mangledPython, formattedPython.replace('"Size: "', '"Size:"')),
    false,
    "spaces inside a quoted literal must be preserved"
  );
  assert.equal(
    isSafeCodeReformat(mangledPython, formattedPython.replace("cho(1)", "cho(2)")),
    false,
    "changed code tokens must be rejected"
  );
}
assert.equal(
  needsCodeReformat('node scripts/search.js search \\  --query "foo" \\  --confirm'),
  true,
  "mashed backslash continuations need AI reformat"
);
assert.equal(
  needsCodeReformat("const ok = 1;\nconst also = 2;"),
  false,
  "normal indented code should not need reformat"
);
assert.equal(
  needsCodeReformat([
    "from pwn import *",
    "from hashlib import sha256",
    "import base64",
    `context.log_level='debug'${"    r.sendafter(\"Size: \",str(size));".repeat(6)}`
  ].join("\n")),
  true,
  "a partly reformatted block with one collapsed line must still be flagged"
);

{
  const article = ["```python", "def add(a,b):    return a+b    print(1)", "```"].join("\n");
  const candidate = {
    id: "fence-1", type: "fenced-code", startLine: 0, endLine: 2,
    content: "def add(a,b):    return a+b    print(1)", before: "", after: "", fenceLanguage: "python",
    needsReformat: true
  };
  const rejected = applyFormattingEdits(article, [candidate], [{
    id: candidate.id,
    action: "reformat-code",
    language: "python",
    content: "def add(a,b):\n    return a-b\n    print(1)"
  }]);
  assert.equal(rejected.content, article, "reformat that changes code must be rejected");
  assert.equal(rejected.rejectedReformats, 1, "rejected reformats must be counted so the pipeline can report them");

  // The model decides whether a block needs reformatting; an unflagged block is not gated out.
  const unflagged = { ...candidate, needsReformat: undefined };
  const appliedUnflagged = applyFormattingEdits(article, [unflagged], [{
    id: candidate.id,
    action: "reformat-code",
    language: "python",
    content: "def add(a,b):\n    return a+b\n    print(1)"
  }]);
  assert.equal(appliedUnflagged.applied, 1, "reformat-code applies even when the block was not flagged as collapsed");
  assert.match(appliedUnflagged.content, /return a\+b\n    print\(1\)/);

  // The same decision is applied once the block is flagged.
  const accepted = applyFormattingEdits(article, [candidate], [{
    id: candidate.id,
    action: "reformat-code",
    language: "python",
    content: "def add(a,b):\n    return a+b\n    print(1)"
  }]);
  assert.equal(accepted.applied, 1);
}

{
  const code = "function points() {\n  return 1; // " + "例子 ".repeat(90) + "\n}";
  const article = ["```js", code, "```"].join("\n");
  assert.equal(collectCodeCandidates(article).fencedCode.length, 0, "a long comment does not make valid JavaScript a reformat candidate");
  const candidate = { id: "fence-1", type: "fenced-code", startLine: 0, endLine: 4, content: code, fenceLanguage: "js", needsReformat: true };
  const edited = applyFormattingEdits(article, [candidate], [{
    id: candidate.id, action: "reformat-code", language: "js", content: code.replace("return 1;", "return\n  1;")
  }]);
  assert.equal(edited.content, article);
  assert.equal(edited.rejectedReformats, 1, "an incorrectly flagged fence must still reject changes in behavior");

  const spaced = "def f(x):    return x +    1";
  const python = ["```python", spaced, "```"].join("\n");
  const split = applyFormattingEdits(python, [{ ...candidate, content: spaced, fenceLanguage: "python", endLine: 2 }], [{
    id: candidate.id, action: "reformat-code", language: "python", content: "def f(x):\n    return x +\n    1"
  }]);
  assert.equal(split.content, python, "splitting a Python expression outside parentheses makes it invalid");
  assert.equal(split.rejectedReformats, 1);
  const rewritten = applyFormattingEdits(python, [{ ...candidate, content: spaced, fenceLanguage: "python", endLine: 2 }], [{
    id: candidate.id, action: "reformat-code", language: "python", content: "def f(x):\n    return x -\n    1"
  }]);
  assert.equal(rewritten.content, python, "changing an operator is not restoration");
}

{
  const code = "let firstCounter = 0, secondCounter = 0;    firstCounter\n++secondCounter;";
  const moved = "let firstCounter = 0, secondCounter = 0;\nfirstCounter++\nsecondCounter;";
  const article = ["```javascript", code, "```"].join("\n");
  const [candidate] = collectCodeCandidates(article).fencedCode;
  const decision = { id: candidate.id, action: "reformat-code", language: "javascript", content: moved };
  assert.equal(sameCodeTokens(code, moved), true);
  assert.deepEqual(assessCodeRestore(candidate, decision), { ok: false, reason: "layout" });
  assert.equal(applyFormattingEdits(article, [candidate], [decision]).content, article);

  const commented = 'const endpoint = "https://example.com";    // sample configuration\nconst next = 1;';
  const swallowed = 'const endpoint = "https://example.com";\n// sample configuration const next = 1;';
  const commentArticle = ["```javascript", commented, "```"].join("\n");
  const [commentCandidate] = collectCodeCandidates(commentArticle).fencedCode;
  assert.deepEqual(assessCodeRestore(commentCandidate, { ...decision, content: swallowed }), { ok: false, reason: "layout" });
}

{
  const code = 'settings = {    endpoint: "https://example.com",    mode: :strict }';
  const article = ["```ruby", code, "```"].join("\n");
  const [candidate] = collectCodeCandidates(article).fencedCode;
  assert.equal(candidate.autoLanguage, undefined, "slashes in a URL do not identify a language");
  const label = { id: candidate.id, action: "set-code-language", language: "javascript" };
  assert.equal(applyFormattingEdits(article, [candidate], [label]).content, article);
  assert.deepEqual(assessCodeRestore(candidate, { ...label, action: "reformat-code", content: code }), {
    ok: true, body: code, language: "ruby"
  });
}

{
  const cases = [
    { code: 'fn main() { println!("hello"); }', proposed: "rs", language: "rust" },
    { code: "package main\nfunc main() {}", proposed: "go", language: "go" },
    { code: "SELECT id FROM events;", proposed: "sql", language: "sql" }
  ];
  for (const { code, proposed, language } of cases) {
    const original = ["```perl", code, "```"].join("\n");
    const [candidate] = collectCodeCandidates(original).fencedCode;
    assert.equal(candidate.autoLanguage, language);
    assert.equal(candidate.needsReformat, undefined, "a recognized label error is enough to collect the fence");
    const decision = { id: candidate.id, action: "set-code-language", language: proposed };
    assert.equal(applyFormattingEdits(original, [candidate], [decision]).content, ["```" + proposed, code, "```"].join("\n"));
    assert.deepEqual(assessCodeRestore(candidate, { ...decision, action: "reformat-code", content: code }), {
      ok: true, body: code, language: proposed
    });
  }
  assert.equal(collectCodeCandidates("```postgresql\nSELECT id FROM events;\n```").fencedCode.length, 0);
}

// Code a clipper flattened into one line (taken from a real clipping): newlines are gone, indentation is only a
// run of spaces, and statements are glued together. Python gives no `;` or braces to go by.
{
  const flattened = [
    'def validate_nat(value):    if type(value) is not int:        raise TypeError("元素必须是内置 int")    if value < 0:        raise ValueError("元素必须是非负整数")    return value',
    'from functools import reducedef sum_even_squares_functional(values):    validate_list(values)    return reduce(        lambda total, square: total + square,        0,    )',
    "# λ 核心：只有单参数 lambda。ZERO = lambda f: lambda x: xONE = lambda f: lambda x: f(x)TWO = lambda f: lambda x: f(f(x))",
    "Y = λg. (λx. g (x x)) (λx. g (x x))Z = λg. (λx. g (λv. (x x) v))        (λx. g (λv. (x x) v))",
    "M ::= x | λx.M | M N(λx.M) N → M[x := N]             β 归约λf. λx. f(f(x))                  Church 数字 2",
    "TRUE(lambda _: 56)(lambda _: fail())(UNIT)# 实际结果：56；fail 没有执行。"
  ];
  for (const body of flattened) assert.equal(needsCodeReformat(body), true, `flattened code must be flagged: ${body.slice(0, 40)}`);

  const ordinary = [
    "def add(a, b):\n    return a + b\n\nprint(add(1, 2))\nf = lambda x: x + 1",
    "services:\n  web:\n    image:      nginx:latest-with-a-very-long-tag-name-here\n    restart:    always",
    "typedef int (*handler)(int);\ntypedef struct node node_t;",
    'const baseURL = "https://example.com";\nconst userID = 1;',
    'print("# heading")\nprint(f"{a} # {b}")',
    "functions:\n  lambda: arn:aws:lambda:us-east-1:123:function:x"
  ];
  for (const body of ordinary) assert.equal(needsCodeReformat(body), false, `ordinary code must not be flagged: ${body.slice(0, 40)}`);

  // The clipper's auto-detected label is often wrong for short Python.
  assert.equal(contradictsPythonLabel("def f(x):    return x", "perl"), true);
  assert.equal(contradictsPythonLabel("ZERO = lambda f: lambda x: x", "makefile"), true);
  assert.equal(contradictsPythonLabel("def f(x):\n    return x", "python"), false);
  assert.equal(contradictsPythonLabel("def f(x):\n    return x", ""), false, "unset labels are handled elsewhere");
  assert.equal(contradictsPythonLabel("function f(x) { return x }", "javascript"), false);
  assert.equal(contradictsPythonLabel("functions:\n  lambda: arn", "yaml"), false);

  const mislabeled = ["```perl", flattened[0], "```"].join("\n");
  const [flaggedBlock] = collectCodeCandidates(mislabeled).fencedCode;
  assert.equal(flaggedBlock.needsReformat, true);
  assert.equal(flaggedBlock.autoLanguage, "python");
  assert.equal(flaggedBlock.fenceLanguage, "perl");
  const reformatted = applyFormattingEdits(mislabeled, [flaggedBlock], [{
    id: flaggedBlock.id,
    action: "reformat-code",
    language: "python",
    content: 'def validate_nat(value):\n    if type(value) is not int:\n        raise TypeError("元素必须是内置 int")\n    if value < 0:\n        raise ValueError("元素必须是非负整数")\n    return value'
  }]);
  assert.equal(reformatted.applied, 1, "the model's line breaks and the corrected language are accepted");
  assert.ok(reformatted.content.startsWith("```python\ndef validate_nat(value):\n    if type(value)"));

  // Glued words are split by whitespace only; the code tokens themselves stay.
  const glued = ["```python", flattened[1], "```"].join("\n");
  const [gluedBlock] = collectCodeCandidates(glued).fencedCode;
  const split = applyFormattingEdits(glued, [gluedBlock], [{
    id: gluedBlock.id,
    action: "reformat-code",
    language: "python",
    content: "from functools import reduce\n\ndef sum_even_squares_functional(values):\n    validate_list(values)\n    return reduce(\n        lambda total, square: total + square,\n        0,\n    )"
  }]);
  assert.equal(split.applied, 1, "`reducedef` may be split into `reduce` and `def`");

  // A correctly labelled, already formatted block is left alone; a wrong label alone only changes the label.
  assert.equal(collectCodeCandidates("```python\ndef add(a, b):\n    return a + b\n```").fencedCode.length, 0);
  const wrongLabel = "```ruby\ndef add(a, b):\n    return a + b\n```";
  const [labelOnly] = collectCodeCandidates(wrongLabel).fencedCode;
  assert.equal(labelOnly.needsReformat, undefined);
  const relabeled = applyFormattingEdits(wrongLabel, [labelOnly], [{ id: labelOnly.id, action: "set-code-language", language: "python" }]);
  assert.equal(relabeled.content, "```python\ndef add(a, b):\n    return a + b\n```");
}
assert.equal(
  trimCodeFenceBody("\n    line1\n    line2\n"),
  "    line1\n    line2",
  "trim must preserve relative indentation"
);

{
  const article = [
    "流程如下：",
    "",
    "```js",
    "观测 → 轨迹 → 挖掘 → 经验 → 召回 → 运行 → 再观测",
    "```",
    "",
    "命令：",
    "",
    "```shell",
    'node .skills/demo/scripts/search.js search \\  --query "排查超时" \\  --confirm-outbound',
    "```"
  ].join("\n");
  const { fencedCode } = collectCodeCandidates(article);
  assert.equal(
    fencedCode.some((candidate) => candidate.content.includes("观测 →")),
    false,
    "plain-text fence must skip LLM language classification"
  );
  const mangled = fencedCode.find((candidate) => candidate.needsReformat);
  assert.ok(mangled, "mashed shell fence must be collected for AI reformat");
  assert.equal(mangled.fenceLanguage, "shell");

  const reformatted = applyFormattingDecisions(article, fencedCode, [{
    id: mangled.id,
    action: "reformat-code",
    language: "shell",
    content: [
      "node .skills/demo/scripts/search.js search \\",
      '  --query "排查超时" \\',
      "  --confirm-outbound"
    ].join("\n")
  }]);
  assert.ok(reformatted.includes("```shell\nnode .skills/demo/scripts/search.js search \\\n  --query \"排查超时\" \\\n  --confirm-outbound\n```"));

  const changedLogic = applyFormattingDecisions(article, fencedCode, [{
    id: mangled.id,
    action: "reformat-code",
    language: "shell",
    content: [
      "node .skills/demo/scripts/search.js search \\",
      '  --query "其他内容" \\',
      "  --confirm-outbound"
    ].join("\n")
  }]);
  assert.equal(changedLogic, article, "AI output that changes code content must be rejected");
}

// The same three fences from a real TypeScript clipping: layout comes back, a wrong perl label is corrected,
// and a typo in the source stays. Both the clipping write and the chat preview use this result.
{
  const scripts = `"scripts": {    "lint": "eslint .",    "lint:jsdoc-typing": "tsc --noEmit --allowJs \`find ./ -name '*.js'\`"  },`;
  const scriptsRestored = [
    `"scripts": {`,
    `  "lint": "eslint .",`,
    `  "lint:jsdoc-typing": "tsc --noEmit --allowJs \`find ./ -name '*.js'\`"`,
    `},`
  ].join("\n");
  const eslint = `"rules": {    "prettier/prettier": "error"  },  "overrides": [    {      // Tolerate warnings on legacy JavaScript files      "files": ["*.js"],      "rules": {        "prefer-const": "warn"      }    }  ]`;
  const eslintRestored = [
    `"rules": {`,
    `  "prettier/prettier": "error"`,
    `},`,
    `"overrides": [`,
    `  {`,
    `    // Tolerate warnings on legacy JavaScript files`,
    `    "files": ["*.js"],`,
    `    "rules": {`,
    `      "prefer-const": "warn"`,
    `    }`,
    `  }`,
    `]`
  ].join("\n");
  const typed = "import { makeFeatures } = from './domain/features';import { userCollection } from './infrastructure/mongodb/UserCollection';import { ImageStorage } from './infrastructure/ImageStorage.js';";
  const typedRestored = [
    "import { makeFeatures } = from './domain/features';",
    "import { userCollection } from './infrastructure/mongodb/UserCollection';",
    "import { ImageStorage } from './infrastructure/ImageStorage.js';"
  ].join("\n");
  const ordinary = "const baseURL = \"https://example.com\";\nconst userID = 1;";
  const article = [
    "```javascript", scripts, "```",
    "",
    "```perl", eslint, "```",
    "",
    "```typescript", typed, "```",
    "",
    "```javascript", ordinary, "```"
  ].join("\n");
  assert.equal(needsCodeReformat(scripts), true);
  assert.equal(needsCodeReformat(eslint), true);
  assert.equal(needsCodeReformat(typed), true);
  assert.equal(needsCodeReformat(ordinary), false, "an ordinary block is not sent for restoration");

  const candidates = collectCodeCandidates(article).fencedCode;
  assert.equal(candidates.length, 3, "the ordinary fence is left out of the model request");
  const planned = planCodeFormatting(candidates);
  assert.deepEqual(planned.local, [{ id: candidates[0].id, action: "reformat-code", language: "javascript", content: scriptsRestored }]);
  assert.deepEqual(planned.model.map((candidate) => candidate.content), [eslint, typed]);
  const restore = (body, formatted, language) => {
    const candidate = candidates.find((item) => item.content === body);
    assert.ok(candidate);
    return assessCodeRestore(candidate, { id: candidate.id, action: "reformat-code", language, content: formatted });
  };
  const scriptsResult = restore(scripts, scriptsRestored, "javascript");
  assert.equal(scriptsResult.ok, true);
  assert.equal(scriptsResult.language, "javascript");
  const eslintResult = restore(eslint, eslintRestored, "perl");
  assert.equal(eslintResult.ok, true);
  assert.equal(eslintResult.language, "javascript", "an object literal labeled perl is corrected from the body");
  const shortGap = eslint.replace("      \"files\"", "  \"files\"");
  for (const language of ["perl", "javascript"]) {
    const snippet = ["```" + language, shortGap, "```"].join("\n");
    const [candidate] = collectCodeCandidates(snippet).fencedCode;
    const decision = { id: candidate.id, action: "reformat-code", language: "javascript", content: eslintRestored };
    assert.deepEqual(applyFormattingEdits(snippet, [candidate], [decision]).reformats.get(candidate.id), {
      language: "javascript",
      body: eslintRestored
    });
  }
  const commentedOut = '"rules": {\n  // Leave this disabled  "files": ["*.js"]\n}';
  const [commentedCandidate] = collectFencedBlocks(["```javascript", commentedOut, "```"].join("\n"));
  assert.deepEqual(assessCodeRestore(commentedCandidate, {
    id: commentedCandidate.id, action: "reformat-code", language: "javascript",
    content: commentedOut.replace('  "files"', '\n  "files"')
  }), { ok: false, reason: "layout" }, "a quoted property inside a valid comment must stay commented out");
  const typedResult = restore(typed, typedRestored, "typescript");
  assert.equal(typedResult.ok, true);
  assert.match(typedResult.body, /= from/, "the original typo stays in the restored block");
  const fixedTypo = restore(typed, typedRestored.replace("= from", "from"), "typescript");
  assert.equal(fixedTypo.ok, false);
  assert.equal(fixedTypo.reason, "tokens");
  const safeDecisions = candidates.map((candidate, index) => ({
    id: candidate.id, action: "reformat-code", language: candidate.fenceLanguage,
    content: [scriptsRestored, eslintRestored, typedRestored][index]
  }));
  const allRestored = applyFormattingEdits(article, candidates, safeDecisions);
  assert.equal(allRestored.applied, 3);
  assert.ok(allRestored.content.includes(typedRestored));

  const written = applyFormattingEdits(article, candidates, candidates.map((candidate) => {
    const formatted = candidate.content === scripts ? scriptsRestored
      : candidate.content === eslint ? eslintRestored
        : typedRestored.replace("= from", "from");
    return { id: candidate.id, action: "reformat-code", language: candidate.fenceLanguage, content: formatted };
  }));
  assert.match(written.content, /```javascript\n"scripts": \{\n {2}"lint": "eslint \."/);
  assert.match(written.content, /```javascript\n"rules": \{\n {2}"prettier\/prettier": "error"/);
  assert.doesNotMatch(written.content, /```perl/);
  assert.match(written.content, /= from '\.\/domain\/features'/, "a rewrite that fixes the typo keeps the original block");
  assert.match(written.content, /const baseURL = "https:\/\/example.com";/);
  assert.equal(written.rejectedReformats, 1);
}

{
  const command = "\"tsc --allowJs \\`find ./ -name '*.js' -name '*.d.ts'\\`\"";
  const flat = '"scripts": {    "lint": "eslint .",    "types": ' + command + ',    "checks": [true, -1.2E3, null, {}]  },';
  const expected = [
    '"scripts": {',
    '  "lint": "eslint .",',
    '  "types": ' + command + ',',
    '  "checks": [', '    true,', '    -1.2E3,', '    null,', '    {}', '  ]',
    '},'
  ].join("\n");
  const article = ["```javascript", flat, "```", "", "图注。"].join("\n");
  const candidates = collectCodeCandidates(article).fencedCode;
  const planned = planCodeFormatting(candidates);
  assert.deepEqual(planned.model, []);
  assert.equal(applyFormattingEdits(article, candidates, planned.local).content, article.replace(flat, () => expected));
  assert.deepEqual(planCodeFormatting(collectCodeCandidates(article.replace(flat, () => expected)).fencedCode).local, []);
  const dynamic = article.replace(command, "buildCommand()");
  assert.equal(planCodeFormatting(collectCodeCandidates(dynamic).fencedCode).model.length, 1);
}

{
  const article = [
    "```text",
    "# 中文标题",
    "正文内容",
    "```",
    "",
    "```text",
    "标题: 中文",
    "描述: 内容",
    "```"
  ].join("\n");
  const { fencedCode } = collectCodeCandidates(article);
  assert.equal(fencedCode.length, 2, "Chinese Markdown and YAML must be sent for AI classification");
}

{
  const longArticle = Array.from({ length: 80 }, (_, index) => [
    "```",
    `const value${index} = ${index};`,
    "```",
    "",
    `正文段落 ${index}，用于构成长文章。`
  ].join("\n")).join("\n\n");
  const { fencedCode: candidates } = collectCodeCandidates(longArticle);
  assert.equal(candidates.length, 80);
  assert.ok(candidates.some((candidate) => candidate.content.includes("value79")), "late candidates must not be truncated");
}

{
  const candidates = Array.from({ length: 40 }, (_, index) => ({
    id: `long-${index}`,
    type: "possible-code",
    startLine: index,
    endLine: index,
    content: `${index}-${"候选内容".repeat(180)}`,
    before: "",
    after: ""
  }));
  const batches = batchFormattingCandidates(candidates);
  assert.ok(batches.length > 1, "long candidate sets must be split into multiple requests");
  assert.deepEqual(
    batches.flat().map((candidate) => candidate.id),
    candidates.map((candidate) => candidate.id),
    "batching must preserve every candidate in order"
  );
}

{
  const article = "English paragraph.\n\n中文译文。\n<!-- knowflow-translation -->";
  const { possibleCode, fencedCode } = collectCodeCandidates(article);
  assert.ok(
    [...possibleCode, ...fencedCode]
      .every((candidate) => !candidate.content.includes("knowflow-translation")),
    "managed translation markers must never become formatting candidates"
  );
}

{
  const instructions = ["保持房间的光线不变。", "", "【下一轮】", "只把参考图中的猫改成白色。"].join("\n");
  const article = [
    "### 2.1.  提示词节选", "", instructions, "", "第一行左边是模型 A", "![[效果图.png]]", "",
    "**提示词**", "", "画一张手冲咖啡步骤图。", "", "## 生成结果", "",
    "提示词", "", "![[只有结果图.png]]", "", "这段正文只是讨论提示词。"
  ].join("\n");
  const result = formatPromptBlocks(article);
  assert.equal(result.wrapped, 2);
  assert.equal(result.skipped, 1);
  assert.ok(result.content.includes("```text\n" + instructions + "\n```\n\n第一行左边是模型 A\n![[效果图.png]]"));
  assert.ok(result.content.includes("```text\n画一张手冲咖啡步骤图。\n```\n\n## 生成结果"));
  assert.ok(result.content.includes("提示词\n\n![[只有结果图.png]]"));
  assert.equal(collectCodeCandidates(result.content).fencedCode.length, 0, "prompt fences stay out of programming-code repair");
  const again = formatPromptBlocks(result.content);
  assert.equal(again.wrapped, 0);
  assert.equal(again.existing, 2);
  assert.equal(again.content, result.content, "the same prompts are already covered on the next run");
}

{
  const prompt = "输出包含 &#x20; 的字面示例。";
  const oldNote = ["### 提示词", "&#x20;", "```text", "~~~text", prompt, "~~~", "```", "", "## 生成结果"].join("\n");
  const result = formatPromptBlocks(oldNote);
  assert.equal(result.content, ["### 提示词", "", "```text", prompt, "```", "", "## 生成结果"].join("\n"));
  assert.deepEqual(result.bodies, [prompt]);
  assert.equal(formatPromptBlocks(result.content).content, result.content);

  const inner = ["保留下面的示例", "```js", "const x = 1;", "```"].join("\n");
  const oldTilde = ["提示词", "", "~~~text", inner, "~~~"].join("\n");
  const migrated = formatPromptBlocks(oldTilde);
  assert.equal(migrated.content, ["提示词", "", "````text", inner, "````"].join("\n"));
  assert.equal(collectCodeCandidates(migrated.content).fencedCode.length, 0);
}

{
  const article = [
    "编码和解决数学问题的提示词示例：",
    "",
    "> Begin by enclosing all thoughts within <thinking> tags.",
    ">",
    "> Use <count> tags after each step.",
    "",
    "## 3.  提示词范式解释",
    "",
    "[![](https://example.com/a.png)](https://example.com/a.png)"
  ].join("\n");
  const fenced = [
    "编码和解决数学问题的提示词示例：",
    "",
    "```text",
    "Begin by enclosing all thoughts within <thinking> tags.",
    "",
    "Use <count> tags after each step.",
    "```",
    "",
    "## 3.  提示词范式解释",
    "",
    "[![](https://example.com/a.png)](https://example.com/a.png)"
  ].join("\n");
  const result = formatPromptBlocks(article);
  assert.equal(result.wrapped, 1);
  assert.equal(result.content, fenced);
  assert.equal(formatPromptBlocks(result.content).content, result.content);
  assert.equal(collectCodeCandidates(result.content).fencedCode.length, 0);
}

{
  const article = [
    "下面这段说明里有标签。",
    "",
    "先写 <step> 再 </step> 继续。",
    "",
    "> Begin by enclosing all thoughts within <thinking> tags.",
    ">",
    "> Use <count> tags after each step.",
    "",
    "## 后文",
    "",
    "[![](https://example.com/a.png)](https://example.com/a.png)",
    "",
    "换行用 <br>，图片用 <img src=\"a.png\">。",
    "",
    "<video src=\"https://mpvideo.qpic.cn/a.mp4\" controls=\"\">您的浏览器不支持 video 标签</video>",
    "",
    "链接是 <https://example.com>。",
    "",
    "行内 `<thinking>` 保持原样。已转义 \\<thinking> 不再变化。",
    "",
    "上次转义的 \\<video src=\"https://example.com/a.mp4\" controls=\"\">播放\\</video> 应恢复。",
    "",
    "<!-- <note> 注释里的标签保持原样 -->",
    "",
    "```text",
    "这里的 <thinking> 已经在围栏里。",
    "```"
  ].join("\n");
  const expected = [
    "下面这段说明里有标签。",
    "",
    "先写 \\<step> 再 \\</step> 继续。",
    "",
    "> Begin by enclosing all thoughts within \\<thinking> tags.",
    ">",
    "> Use \\<count> tags after each step.",
    "",
    "## 后文",
    "",
    "[![](https://example.com/a.png)](https://example.com/a.png)",
    "",
    "换行用 <br>，图片用 <img src=\"a.png\">。",
    "",
    "<video src=\"https://mpvideo.qpic.cn/a.mp4\" controls=\"\">您的浏览器不支持 video 标签</video>",
    "",
    "链接是 <https://example.com>。",
    "",
    "行内 `<thinking>` 保持原样。已转义 \\<thinking> 不再变化。",
    "",
    "上次转义的 <video src=\"https://example.com/a.mp4\" controls=\"\">播放</video> 应恢复。",
    "",
    "<!-- <note> 注释里的标签保持原样 -->",
    "",
    "```text",
    "这里的 <thinking> 已经在围栏里。",
    "```"
  ].join("\n");
  const result = escapeLiteralHtmlTags(article);
  assert.equal(result.escaped, 6);
  assert.equal(result.content, expected);
  assert.equal(escapeLiteralHtmlTags(result.content).escaped, 0);
  assert.equal(escapeLiteralHtmlTags(result.content).content, result.content);
}

{
  const article = [
    "编码和解决数学问题的提示词示例：",
    "",
    "> Begin by enclosing all thoughts within <thinking> tags.",
    ">",
    "> Use <count> tags after each step.",
    "",
    "后面还有一个 <step>。"
  ].join("\n");
  const fenced = escapeLiteralHtmlTags(formatPromptBlocks(article).content);
  assert.ok(fenced.content.includes("```text\nBegin by enclosing all thoughts within <thinking> tags.\n\nUse <count> tags after each step.\n```"));
  assert.ok(fenced.content.includes("后面还有一个 \\<step>。"));
  assert.equal(fenced.escaped, 1);
}

{
  const nested = [
    "~~~markdown", "```", "", "内层示例", "", "# 示例标题", "```", "~~~", "",
    "%%", "", "私有批注", "", "%%", "", "这是正文标题", ""
  ].join("\n");
  assert.equal(collectCodeCandidates(nested).fencedCode.length, 0);

}

{
  const source = [
    "### 12.9.  五条可以搬去别处的设计思想",
    "",
    "这套东西虽然是给 Agent 记忆写的，但有五条能直接搬到别的系统里。",
    "",
    "1",
    "",
    "**只追加的真相源。** 任何派生数据都可能错，只有原始事件不会骗人。",
    "",
    "2",
    "",
    "**派生层可重建。** wiki、索引、摘要都能从日志重跑一遍。",
    "",
    "```",
    "1",
    "",
    "**代码里的序号保留。**",
    "",
    "2",
    "",
    "**不要收成列表。**",
    "```"
  ].join("\n");
  assert.equal(restoreDetachedLists(source), [
    "### 12.9.  五条可以搬去别处的设计思想",
    "",
    "这套东西虽然是给 Agent 记忆写的，但有五条能直接搬到别的系统里。",
    "",
    "1. **只追加的真相源。** 任何派生数据都可能错，只有原始事件不会骗人。",
    "",
    "2. **派生层可重建。** wiki、索引、摘要都能从日志重跑一遍。",
    "",
    "```",
    "1",
    "",
    "**代码里的序号保留。**",
    "",
    "2",
    "",
    "**不要收成列表。**",
    "```"
  ].join("\n"));
  assert.equal(restoreDetachedLists("1\n\n单独一项不收。"), "1\n\n单独一项不收。");
}

{
  const raw = '{  "state": {"query": "活动支持哪些配置，有什么门槛？"},  "questions": { "business_route": { "type": "choice", "活动咨询": "解释规则" } } }';
  const pretty = prettyJsonBlock(raw, "json");
  assert.equal(pretty, JSON.stringify(JSON.parse(raw), null, 2));
  assert.ok(pretty.includes("\n"));
  assert.equal(prettyJsonBlock(pretty, "json"), pretty);
  assert.equal(prettyJsonBlock("{bad", "json"), "{bad");
  assert.equal(prettyJsonBlock(raw, "text"), raw);
}

{
  // A long line whose `;` and braces sit in a trailing comment is ordinary code, not collapsed code.
  const longComment = "  return 1; // " + "这是一段很长的说明".repeat(20);
  assert.ok(longComment.length > 160);
  assert.equal(needsCodeReformat(["function f() {", longComment, "}"].join("\n")), false, "a trailing comment must not mark the block");
  assert.equal(needsCodeReformat("x = 1; y = 2; " + "z = 3; ".repeat(30)), true, "a genuinely collapsed long line is still flagged");

  // A line break right after return/throw/yield/break/continue changes meaning, so it is rejected even though
  // the tokens match once whitespace is ignored.
  assert.equal(introducesRestrictedBreak("return 1", "return\n1"), true);
  assert.equal(introducesRestrictedBreak("throw new Error()", "throw\nnew Error()"), true);
  assert.equal(introducesRestrictedBreak("return\n1", "return\n1"), false, "breaks already in the source are allowed");
  assert.equal(introducesRestrictedBreak("x = 1", "x = 1\ny = 2"), false);
  const jsArticle = "```javascript\nfunction f() {  return 1; }\n```";
  const jsCandidate = {
    id: "fence-1", type: "fenced-code", startLine: 0, endLine: 2,
    content: "function f() {  return 1; }", before: "", after: "", fenceLanguage: "javascript", needsReformat: true
  };
  const splitReturn = applyFormattingEdits(jsArticle, [jsCandidate], [{
    id: jsCandidate.id, action: "reformat-code", language: "javascript", content: "function f() {\n  return\n  1;\n}"
  }]);
  assert.equal(splitReturn.content, jsArticle, "return followed by a newline is rejected");
  assert.equal(splitReturn.applied, 0);
  const safeReturn = applyFormattingEdits(jsArticle, [jsCandidate], [{
    id: jsCandidate.id, action: "reformat-code", language: "javascript", content: "function f() {\n  return 1;\n}"
  }]);
  assert.equal(safeReturn.applied, 1, "the layout check still accepts ordinary JavaScript formatting");

}

{
  // A batch answers only for its own candidates: foreign ids, repeats and mismatched actions stay unresolved.
  const batch = [
    { id: "code-1", type: "fenced-code" },
    { id: "code-2", type: "fenced-code" }
  ];
  const matched = matchFormattingBatch(batch, [
    { id: "code-1", action: "reformat-code", language: "python", content: "x" },
    { id: "code-9", action: "keep" },
    { id: "code-1", action: "keep" },
    { id: "code-2", action: "wrap-code" }
  ]);
  assert.deepEqual(matched.decisions, [], "a repeated id or a mismatched action never reaches write-back");
  assert.equal(matched.unknown, 1, "an id from another batch is ignored");
  assert.equal(matched.unresolved, 2);
  const clean = matchFormattingBatch(batch, [{ id: "code-1", action: "keep" }]);
  assert.deepEqual(clean.decisions.map(({ id }) => id), ["code-1"]);
  assert.equal(clean.unresolved, 1, "an unanswered candidate keeps its original text");
}

{
  // Corrections skip the token comparison, so gross damage is the remaining signal.
  const body = [
    "def total(rows):",
    ...Array.from({ length: 16 }, (_, index) => `    row${index} = rows[${index}] * ${index + 1}`),
    "    return sum(rows)"
  ].join("\n");
  const candidate = {
    id: "fence-2", type: "fenced-code", startLine: 0, endLine: 2,
    content: body, before: "", after: "", fenceLanguage: "python", needsReformat: true
  };
  const placeholder = assessCodeRestore(candidate, { id: candidate.id, action: "reformat-code", language: "python", content: "..." }, true);
  assert.deepEqual(placeholder, { ok: false, reason: "empty" }, "an ellipsis placeholder never replaces code");
  const cut = assessCodeRestore(candidate, { id: candidate.id, action: "reformat-code", language: "python", content: "def total(rows):\n    return sum(rows)" }, true);
  assert.deepEqual(cut, { ok: false, reason: "truncated" }, "a body far shorter than the original is treated as truncated");
  // A skeleton with a bare omission line is truncated even when its length is close to the source.
  const omittedReturn = "def total(rows):\n"
    + Array.from({ length: 16 }, (_, index) => `    row${index} = rows[${index}] * ${index + 1}`).join("\n")
    + "\n    # ...";
  const omission = assessCodeRestore(candidate, { id: candidate.id, action: "reformat-code", language: "python", content: omittedReturn }, true);
  assert.deepEqual(omission, { ok: false, reason: "truncated" }, "a bare omission line is treated as truncation");
  const corrected = assessCodeRestore(candidate, {
    id: candidate.id, action: "reformat-code", language: "python", content: body.replace("return sum(rows)", "return sum(rows, 0)")
  }, true);
  assert.equal(corrected.ok, true, "a real correction still writes");
}

{
  // Clippers emit labels in any case; `Plain` must still count as an unset language, otherwise
  // the block is skipped before the model ever sees it.
  const article = [
    "```Plain",
    "class BaseAgent(BaseModel, ABC):",
    "    name: str = Field(...)",
    "```",
    "",
    "```TEXT",
    "def run(self):",
    "    return 1",
    "```"
  ].join("\n");
  const candidates = collectCodeCandidates(article).fencedCode;
  assert.equal(candidates.length, 2, "capitalized unset labels still become candidates");
  assert.deepEqual(candidates.map((candidate) => candidate.fenceLanguage), ["Plain", "TEXT"]);
}

{
  // Clipped lists repeat `1.`; Obsidian shows the written numbers, so the note must store 1..n.
  const tight = renumberOrderedLists([
    "1. 验证主代理是否可用",
    "",
    "1. 如果提供了输入文本，创建初始计划",
    "",
    "1. 进入执行循环：",
    "",
    "    - 获取当前要执行的步骤",
    "",
    "1. 返回执行结果"
  ], () => false);
  assert.deepEqual(
    tight.filter((line) => /^\d+\./.test(line)).map((line) => line.slice(0, 2)),
    ["1.", "2.", "3.", "4."],
    "a loose clipped list counts up from its first number"
  );

  // Nested lists keep their own counter.
  const nested = renumberOrderedLists(["1. 父项", "", "  1. 子项", "  1. 子项二", "", "  1. 子项三"], () => false);
  assert.deepEqual(
    nested.filter((line) => /^\s+\d+\./.test(line)).map((line) => line.trim().slice(0, 2)),
    ["1.", "2.", "3."],
    "a nested list starts at its own first number"
  );

  // A paragraph ends a run; each run is renumbered only when every item is literally `1.`.
  const restart = renumberOrderedLists(["1. 甲", "1. 乙", "", "段落。", "", "1. 丙", "1. 丁"], () => false);
  assert.deepEqual(
    restart.filter((line) => /^\d+\./.test(line)).map((line) => line.slice(0, 2)),
    ["1.", "2.", "1.", "2."],
    "each list restarts from 1 after a paragraph"
  );
  const threes = renumberOrderedLists(["3. 丙", "3. 丁"], () => false);
  assert.deepEqual(threes, ["3. 丙", "3. 丁"], "a non-1 run is left untouched");
  const fencedList = renumberOrderedLists(["1. a", "1. b", "```js", "x", "```", "1. c", "1. d"], (index) => index === 2 || index === 3 || index === 4);
  assert.deepEqual(
    fencedList.filter((line) => /^\d+\./.test(line)).map((line) => line.slice(0, 2)),
    ["1.", "2.", "1.", "2."],
    "a code fence ends the list run; the second list restarts at 1"
  );

  // Distinct numbers are not clipper repeats: years and explicit starts stay as written.
  const years = renumberOrderedLists(["2020. 发布第一版", "2024. 发布第二版"], () => false);
  assert.deepEqual(years, ["2020. 发布第一版", "2024. 发布第二版"], "distinct numbers are preserved");

  // Protected lines (code, quotes) are never rewritten.
  const guarded = renumberOrderedLists(["1. 甲", "```", "1. 代码里的", "```", "1. 乙"], (index) => index === 2);
  assert.equal(guarded[2], "1. 代码里的");
}

{
  // Only unambiguous highlight instructions take the local path.
  assert.equal(detectHighlightRequest("去掉文章中所有的高亮信息"), "strip");
  assert.equal(detectHighlightRequest("还有高亮需要去除"), "strip");
  assert.equal(detectHighlightRequest("还有高亮吗？"), "count");
  assert.equal(detectHighlightRequest("删除高亮的段落"), null, "a semantic delete falls through");
  assert.equal(detectHighlightRequest("去掉高亮，顺便把开头改短"), null, "a compound request falls through");

  assert.deepEqual(stripHighlights("==重点== 和 ==另一个=="), { content: "重点 和 另一个", removed: 2 });
  assert.deepEqual(stripHighlights("用 <mark>高亮</mark> 标记"), { content: "用 高亮 标记", removed: 1 });
  assert.deepEqual(stripHighlights("`a == b` 不是高亮"), { content: "`a == b` 不是高亮", removed: 0 }, "inline code protected");
  assert.deepEqual(stripHighlights("[==文字==](url)"), { content: "[==文字==](url)", removed: 0 }, "link label protected");
  assert.deepEqual(stripHighlights("==说明 `a == b` 在这里=="), { content: "说明 `a == b` 在这里", removed: 1 }, "outer highlight crosses inline code");
  assert.deepEqual(stripHighlights("开头==  \n中间一行  \n==结尾"), { content: "开头  \n中间一行  \n结尾", removed: 1 }, "a cross-line highlight is cleared as one pair");
  assert.deepEqual(stripHighlights("[详](https://e.org/a(b)/==id==)"), { content: "[详](https://e.org/a(b)/==id==)", removed: 0 }, "a link with balanced parentheses stays protected");
  assert.deepEqual(stripHighlights("==---=="), { content: "==---==", removed: 0 }, "a would-be divider stays");
  assert.deepEqual(stripHighlights("==# 标题== ==另一处=="), { content: "==# 标题== ==另一处==", removed: 0 }, "a multi-pair line that would become a heading stays");
  assert.deepEqual(stripHighlights("章节\n===="), { content: "章节\n====", removed: 0 }, "a setext underline is not an empty highlight");
  assert.deepEqual(stripHighlights("==~~~=="), { content: "==~~~==", removed: 0 }, "a would-be fence stays");
  assert.deepEqual(stripHighlights("<mark># 标题</mark>"), { content: "<mark># 标题</mark>", removed: 0 }, "a mark around a heading stays");
  assert.deepEqual(stripHighlights("<mark>==示例==</mark>"), { content: "示例", removed: 2 }, "nested markers clear in one call");
  assert.deepEqual(
    stripHighlights("---\n简要描述: ==不要动==\n---\n\n正文 ==动== 这里"),
    { content: "---\n简要描述: ==不要动==\n---\n\n正文 动 这里", removed: 1 },
    "frontmatter protected"
  );
  assert.deepEqual(
    stripHighlights("```js\nlet x = a == b;\n```\n\n==高亮=="),
    { content: "```js\nlet x = a == b;\n```\n\n高亮", removed: 1 },
    "code fence protected"
  );
}

await rm(tempDir, { recursive: true, force: true });
console.log("formatting candidate tests passed");
