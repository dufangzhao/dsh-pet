# 制定 dsh-pet 多智能体协同开发流程规范

## 目标

将本项目已验证的多智能体协同开发模式（Antigravity 总指挥 + Codex 核心编码与独立验收 + DSH 清晰执行与常规前端 + Antigravity 复杂设计子智能体）以中文权威规范固话到仓库内，并在 `AGENTS.md` 与 Trellis 规范索引中建立一处维护、一处引用的自动入口，使任何新接手或被派发的 Agent 第一时间理解自身角色边界、模型/强度分级、派单契约与验收闭环。

## 已确认规则

1. **文档落点与自动发现**：
   - 唯一权威文档：`.trellis/spec/shared/multi-agent-workflow.md`（中文编写）。
   - 全局自动入口：更新根目录 `AGENTS.md`（在 `<!-- TRELLIS:START -->` 之外加入精简的协同规范入口并移除原「Agent自动化团队」旧句）。
   - 规范索引挂载：在 `.trellis/spec/shared/index.md` 与 `.trellis/spec/README.md` 增加索引条目，并同步语言说明（允许协同流程规范采用中文）。
2. **角色与边界**：
   - **Antigravity (`gemini-4-neon`) · 总指挥（主入口）**：唯一与用户对接、澄清需求、做方案取舍、维护 Trellis 规划文档、拆解无冲突工作包（WP）、选定子 Agent 与推理强度、审查汇总交付。原则不写大段业务代码，但**允许对极小单点改动不拆包直接处理**（如 1–3 处单点文案/断链/明显小修且不涉跨层或架构改动）以及处理极小审查微调。
   - **Codex (`gpt-6.2-sol`) · 核心编码 & 独立验收官**：复杂后端、跨层契约、并发状态机、权限安全、疑难 Bug 根因修复，以及**分级触发的独立代码审查与成果验收**。
   - **DSH (`["magpie","group/deepseek-v4.1-flash"]`，官方直连 `deepseek-v4-pro` 为用户确认后的备选) · 执行主力 & 常规前端/UI**：边界清晰的执行型任务、沿用既有设计系统（`minimal-ui`/`@pet/ui-kit`）的常规前端页面/表单联调/交互补全/样式微调、明确拆解后的单模块实现与测试补齐、批量清理/文档刷新、本地约定式 Git 提交与 Trellis 归档收口。
   - **Antigravity (`gemini-4-neon`) · 复杂设计子智能体**：从 0 到 1 的视觉方向、复杂交互范式（如桌宠气泡新体验、复杂动效、多方案探索）、大型架构/技术选型深度调研；定稿或产出核心界面后再由 DSH 配合落地收尾。
   - **子智能体共性红线**：不得递归派生子 Agent；不得越权修改非授权目录；不得未经授权 `git commit`/`git push`；未验证项不得伪造通过。
3. **复杂度 → 推理强度分级（最低 `medium`，原草案基础上整体上调一档，最高 `max`）**：
   - **L1 轻量**：Antigravity `medium` · Codex `medium`/`high` · DSH Magpie `high`/`xhigh`
   - **L2 标准**：Antigravity `high`/`xhigh` · Codex `high`/`xhigh` · DSH Magpie `xhigh`/`max`
   - **L3 复杂**：Antigravity `xhigh`（Antigravity 接口上限）· Codex `xhigh`/`max` · DSH Magpie `max`（仅限清晰拆解后的执行子包）
   - **L4 攻坚**：Antigravity `xhigh` · Codex `max`（不自动使用 `ultra`）· DSH Flash 不承担，升级交 Codex 或 Antigravity
   - 明确记录各 Provider 真实参数键名（`thought_level` / `reasoningEffort` / `reasoning_effort`）、真实枚举上限与降级纪律（指定模型不可用时必须告知用户确认，绝不静默切换）。
4. **独立验收分级触发**：
   - 凡涉及后端逻辑、跨层契约、权限/安全、核心状态机，或由 DSH 完成的中大型功能改动，必走 Codex (`gpt-6.2-sol`) 独立审查与门禁验收；
   - 纯文档、Trellis 治理、极小单点改动或极小样式调整，由总指挥自行核验即可。
5. **并行与隔离策略**：
   - 目录严格互斥的 WP 默认 `isolation: "shared"` 并行（单批 ≤ 3 个）；
   - 可能触碰重叠文件或高风险探索使用 `isolation: "worktree"` 隔离，验收后合入主分支。
6. **标准化派单契约与四阶段闭环**：
   - 固化 6 要素派单模板（任务锚点、严格目录所有权、可勾选交付清单、约束红线、必跑验证门禁、统一回报格式）与 Phase 1–4（规划拆包 → 分包派发 → 独立验收/修复 → 本地提交与 Trellis 归档，确认后再 `git push`），并覆盖 T3 Code Windows 下 `delegate_task` 派发与不轮询纪律。

## 验收条件

- [x] `.trellis/spec/shared/multi-agent-workflow.md` 内容完整、精简克制、可直接指导新接手的总指挥与子智能体落地执行，参数名与枚举值和 T3 Code 实际能力 100% 对齐。
- [x] `AGENTS.md`、`.trellis/spec/shared/index.md`、`.trellis/spec/README.md` 均已挂载唯一入口指针，`<!-- TRELLIS:START -->` 块保持未改动，无重复冗余拷贝。
- [x] 经 Codex (`gpt-6.2-sol`) 独立冷启动视角审查通过，确认无歧义、无与 `.trellis/workflow.md` 或 `AGENTS.md` 冲突之处。
  - 复审收口注记：经 Codex WP2/WP4 两轮冷启动审查，WP4 剩余 2 处措辞对齐由总指挥微调、`\uXXXX` 字节核实为单反斜杠，用户已确认直接收口。
- [x] 根目录、文档与 `.trellis/spec/` 全部本地链接 0 断链。
