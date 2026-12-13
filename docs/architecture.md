# KnowFlow 架构与实现边界

本文只记录实现选择、约束和尚未提供的能力，不描述操作步骤。用户可见行为见 [README](../README.md)，语义索引细节见 [专题设计](relevant-notes-and-vault-search.md)。

## 定位

KnowFlow 是 Obsidian 插件，把 Vault 里的网页剪藏和文章整理成可学习、测验和复习的笔记。插件负责校验和写入，模型只返回结构化结果，不直接改文件。

## 规则来源

具名 Skill 六份：`clipping-update`、`article-summary`、`article-translation`、`knowledge-points`、`article-quiz`、`article-freshness`，构建时随插件打包。

Vault 根目录的 `skills/<名称>/SKILL.md` 替换同名内置规则。`clipping-update` 例外：内置整理规则叠加 `obsidian-markdown` 与 `obsidian-render-integrity` 始终生效，Vault 同名文件追加在后；没有该文件时才回退到旧的 `clipping-repair`。

`clipping-update` 的 Vault 覆盖只注入**标题结构**这一阶段（只有存在覆盖时才注入，其余情况不送内置技能文本以节省 token）。代码确认、翻译、笔记属性各自使用自己的规则：代码用 `references/prompts-and-code.md`，翻译用 `article-translation` Skill（可被 Vault 同名文件覆盖），属性用 `references/note-properties.md`。

文章问答没有 Skill，提示词在 `src/services/chat/chat-context.ts`。Relevant Notes 与 Vault Search 由检索代码完成，不经过 Skill。

## 数据落盘

- 插件设置、学习状态、复习计划写在 `.obsidian/plugins/knowflow/data.json`，API Key 也在其中。
- 摘要（`> [!summary]- AI 摘要`）、Quiz（`Archives/`）和知识更新写进笔记，不进数据库。
- 语义索引使用独立清单和分片，避免放大 `data.json` 的读写竞争。

## 整理

内部顺序固定：文章样式 → 标题结构 → 代码块 → 图片 → 翻译 → Frontmatter。插件先恢复能确定的结构（提示词围栏、脱落列表、表格分隔线、网页水印），把握不准的部分交模型判断。标题层级由模型按带行号正文判断，插件核对后应用。

代码候选单独分批，每批最多 8 条；某一批没有可用结果时该批保留原文，其他批次继续。模型返回的编号必须属于本批，空内容、占位符或明显截断的代码不写入。自动整理允许模型修正被判为压坏的代码块（含明确的代码错误），对话中的纯格式化只允许恢复布局空白。翻译按批容错，某一批失败时该批保留原文，不放弃已完成的整理结果。整理会在控制台输出每个阶段的 token 用量和每处代码修正的前后内容，用于评估提示词成本。

标题编号默认保留原文编号。设置 → 通用里开启「清除标题编号」后，整理会去掉标题前的编号，交给自动编号插件重新生成；不检测安装了哪个插件，由用户选择。

## 模型分工

摘要、Chat、Embedding 各自独立配置；知识点、整理和 Quiz 共用 Task model。旧的 Knowledge Points、Pipeline 或 Quiz 模型配置在读取时迁到 Task model，优先沿用原 Pipeline model。

## 对话写回

正文修改、代码排版、注释和知识更新共用对话写回：模型给出锚点，插件按当前正文重新定位，锚点必须唯一且所在段落与预览时一致，否则跳过该条，其余照常写入。时效判断按章节分批，证据不足时提示原文先不改。

界面语言只影响界面文案，不改变笔记字段、模型输出和已写入的内容。界面用 Obsidian DOM 绘制，不引入前端框架。

命令只有三条：

- `KnowFlow: Open sidebar`
- `KnowFlow: Process current clipping`
- `KnowFlow: Refresh sidebar`

## 尚未提供

- 自动整理新剪藏
- 整理后自动生成摘要
- 自动生成 Quiz
