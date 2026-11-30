# 多智能体协同开发规范

> 本文件是 `dsh-pet` 多智能体协同开发的唯一权威规范：角色、模型、推理强度、派单与验收只在这里维护，其他文档只链接、不复制。

## 1. 定位与首次接手必读

任何新加入的 Agent 先读本文件，再动手。按入口认出自己的身份：

- **主入口总指挥（T3 Code · Antigravity `gemini-4-neon`）**：先查 Trellis 活跃任务与 `.trellis/spec/`，再按本规范做需求对齐、拆包派发、分级验收与收口。
- **被派发子智能体（Codex / DSH / Antigravity 子任务）**：先读派单锚点里的 Trellis 文档与对应 `.trellis/spec/`，严格在授权目录内执行、实测门禁并按第 6 节回报，绝不递归派生子 Agent。

### Trellis 原生派发与 T3 派单的边界

[workflow.md](../../workflow.md) 的 Phase 2.1/2.2 写的是平台原生形态：Antigravity 等 inline 平台在主会话里直接实现与自检；Codex 原生模式用 `.codex/agents/` 的 `trellis-implement` / `trellis-check`，由原生 hook 注入上下文，原生 `trellis-check` 默认边审边改。

`dsh-pet` 的 T3 总指挥不走这条原生链路：除第 2 节允许直办的极小改动外，Phase 2.1 通过 `delegate_task` 派发实现任务；触发 Phase 3 独立审查时，Phase 2.2 另起只读的审查任务，不改码（未触发的按 Phase 3 由总指挥自验）。`.codex/agents/` 与原生 hook 只服务原生 Codex 子智能体；T3 子任务没有 hook 注入，上下文全部来自派单锚点（任务文档 + 对应 spec），并严格按派单写明的权限执行。

固定阅读顺序：`AGENTS.md` → [workflow.md](../../workflow.md)（Phase 1–3）→ [project-baseline.md](./project-baseline.md)（真实边界与验证）→ 改动所在层的 spec 分册。

本规范只定义“谁做、做到什么强度、怎么派、怎么收”。架构边界、验证命令与提交格式继续以 [project-baseline.md](./project-baseline.md)、[git-conventions.md](./git-conventions.md) 和 [workflow.md](../../workflow.md) 为准。

## 2. 角色与真实模型映射

| 角色 | Provider / Model ID | Option 与合法枚举 | 职责 | 禁区 |
| --- | --- | --- | --- | --- |
| **Antigravity 总指挥** | `antigravity` / `gemini-4-neon` | `thought_level`: `low` `medium` `high` `xhigh` | 唯一用户接口；需求分析；Trellis 规划（`prd.md` / `design.md` / `implement.md`）；拆包定级；协调与汇总 | 原则上不写大段业务代码。允许不拆包直接处理 1–3 处单点文案、断链或明显小修（不涉跨层与架构改动），以及极小审查微调 |
| **Codex 核心编码与独立验收官** | `codex` / `gpt-6.2-sol` | `reasoningEffort`: `low` `medium` `high` `xhigh` `max` `ultra` | 复杂后端、跨层契约、并发状态机、权限安全、疑难 Bug 根因修复；分级触发的独立代码审查与成果验收 | 不改需求、不对接用户；不越出授权目录审查或顺带重构 |
| **DSH 执行主力与常规前端/UI** | `dsh` / `["magpie","group/deepseek-v4.1-flash"]` | `reasoning_effort`: `off` `minimal` `low` `medium` `high` `xhigh` `max`（默认 `xhigh`） | 清晰具体的执行型任务；沿用既有设计系统（`minimal-ui` / `@pet/ui-kit`）的常规前端页面、表单联调、交互补全、样式微调；明确拆解后的单模块编码与单测；批量清理；文档刷新；按模块本地提交与 Trellis 归档 | 不承担 L4；不做 0→1 视觉与复杂交互定稿；不擅自换模型或降档 |
| **Antigravity 复杂设计子智能体** | `antigravity` / `gemini-4-neon` | `thought_level`: 同上 | 0→1 视觉方向、复杂交互范式（桌宠气泡新体验、复杂动效、多方案对比）、大型架构与技术选型深度调研；定稿或产出核心界面后交 DSH 落地收尾 | 不长期持有实现分支；不绕过总指挥直接对接用户 |

DSH 备选：官方直连 `["deepseek-official","deepseek-v4-pro"]`，`reasoning_effort` 仅 `off` `low` `high` `max`（无 `xhigh`），只在用户确认后切换，并同步说明强度档位变化。Magpie 选择器的空值表示默认档（T3 内部记作 `_t3/empty`），不作为强度档位使用。

**子智能体共性红线**

- 不递归派生子 Agent。
- 不修改授权目录以外的文件。
- 未经授权不 `git commit`、不 `git push`。
- 未实测的门禁不得写成通过；确实无法实测的，标注「待验收」并说明原因。
- 遇到需求矛盾、授权不足或必须改授权外文件时，立即停工并在回报里写明阻塞点，等总指挥决定，不自行扩大范围。

## 3. 复杂度 → 推理强度分级（L1–L4）

同一任务按最高风险点定级，不逐层叠加。最低使用 `medium`，最高使用 `max`。

| 级别 | 典型工作 | Antigravity | Codex | DSH Magpie |
| --- | --- | --- | --- | --- |
| **L1 轻量** | 单文件小改、配置/文档/链接同步、Git 提交与 Trellis 归档、常规单测补齐 | `medium` | `medium` / `high` | `high` / `xhigh` |
| **L2 标准** | 既有设计系统下的常规前端页面/组件、清晰拆解的单模块实现、标准代码审查 | `high` / `xhigh` | `high` / `xhigh` | `xhigh` / `max` |
| **L3 复杂** | 跨层协议/状态机/权限边界实现、0→1 复杂 UI 与交互设计、大型重构、关键功能独立验收 | `xhigh` | `xhigh` / `max` | `max`（仅限清晰拆解后的执行子包） |
| **L4 攻坚** | 疑难竞态/崩溃/安全边界根因定位、核心架构深度审计、发版前全量深度审查 | `xhigh` | `max` | 不承担，升级交 Codex 或 Antigravity |

- Antigravity (`gemini-4-neon`) 的 `thought_level` 接口上限就是 `xhigh`，不含 `max`；L3/L4 封顶即该上限。
- Codex 最高只用 `max`，不自动使用 `ultra`；只有用户明确要求时才用。
- 指定 Provider/模型不可用（实例禁用、配额、能力缺失）时，先告知用户并等待确认，绝不静默降级、替换或跨 Provider 顶替。

## 4. 前端/UI 边界速判

| 情形 | 交给谁 | 判据 |
| --- | --- | --- |
| 在 `minimal-ui` / `@pet/ui-kit` 既有体系内加页面、表单、设置栏、状态展示 | DSH | 设计已定，只是按现有组件与 CSS 变量落地 |
| 交互补全、样式微调、文案与空态、窗口尺寸对齐 | DSH | 不新增交互范式，不引入新的组件体系 |
| 从 0 到 1 的视觉方向、桌宠气泡新体验、复杂动效、多方案对比 | Antigravity 设计子 Agent | 需要先出方向与方案，再决定怎么落地 |
| 大型前端架构或技术选型调研 | Antigravity 设计子 Agent | 结论影响多个包或长期维护方式 |
| 跨层契约变化（preload 桥、插件贡献点、IPC 形状） | Codex | 边界与权限在渲染层之外 |

设计子 Agent 定稿或产出核心界面后，实现与收尾交 DSH；不要在 DSH 里重做视觉决策。

## 5. 标准四阶段协同闭环

与 [workflow.md](../../workflow.md) 的 Phase 1–3 对齐：Phase 1 = Plan，Phase 2–3 = Execute，Phase 4 = Finish。

### Phase 1 需求对齐与拆包（总指挥）

- 建立或续接 Trellis 任务，写 `prd.md`；复杂任务补 `design.md` 与 `implement.md`。
- `implement.md` 逐个 WP 标明：Agent、Provider/模型、推理强度、独占目录、必跑门禁、回报格式。
- 拆包标准：每个 WP 能独立验证、目录互斥、改动量可控。边界说不清的先拆再派。
- 需求没确认前不派单；派单前把用户已确认的决定写进任务文档，不靠对话记忆。

### Phase 2 分包派发与并行隔离（总指挥）

触发独立审查时，Phase 2.1 实现与 Phase 2.2 检查在两个独立任务里完成：实现任务按派单目录写入，审查任务只读；未触发的按 Phase 3 由总指挥自验（平台差异见第 1 节边界）。

- 目录严格互斥的 WP 默认 `isolation: "shared"` 并行，单批不超过 3 个。
- 可能触碰重叠文件或高风险探索用 `isolation: "worktree"` 隔离，验收后合入。
- `worktree` 从总指挥当前 `HEAD` 拉分支，未提交的 `prd.md` / `design.md` / `implement.md` 不会带过去。派发前先把规划文档提交，或把必需的需求与上下文直接写进派单。
- `worktree` 子任务回报必须带：worktree 路径或分支、基线 commit、实际可审改动（含新增未跟踪文件）；验收通过后总指挥才把它合入主分支。
- 首次派发前调用 `orchestrator_capabilities` 核对 Provider、模型与 option 枚举；缺能力按第 3 节先问用户。
- 派单第一行写 `Active task: <任务路径>`，与 Trellis 约定保持一致。
- 用 `delegate_task` 派发后不轮询：不反复查状态、不 sleep、不循环等待；靠完成通知唤醒，期间推进不依赖该结果的下一步。
- Windows 上 `delegate_task` 未直接暴露为 MCP 工具、但设置了 `T3_ACP_MCP_CALL` 时，优先用仓库内 [`.trellis/scripts/delegate_task.py`](../../scripts/delegate_task.py) 传入 UTF-8 JSON 派单（脚本内部自动做 ASCII 转义，避免 PowerShell 编码破坏 JSON）；也可等价使用 `'<JSON>' | & $env:T3_ACP_MCP_CALL delegate_task -`。派发后同样不轮询。
- 被替换或不再需要的派发用 `task_cancel` 收掉，不留悬挂任务。
- 子 Agent 看不到总指挥的对话，派单本身就是它的全部上下文；按第 6 节写全。

### Phase 3 分级独立验收与修复闭环

满足任一条件，必须交 Codex `gpt-6.2-sol` 独立审查：

- 涉及后端逻辑、跨层契约、权限/安全、核心状态机。
- 由 DSH 完成的中大型功能改动。

以下由总指挥自行核验：纯文档、Trellis 治理、极小单点改动、极小样式调整。

- 实现者本身是 Codex 也要独立审查：新起一个只读的 Codex 审查任务（全新上下文），附上实际 diff 与验收范围；在实现线程里自审不算。修复后同样再起新的审查任务，复核修复与重跑的门禁。
- 验收只看三件事：`prd.md` 验收条件、门禁实测结果、授权目录内的实际 diff。
- 审查发现问题：新起 `delegate_task`，附问题清单与复现步骤发回修复；不复用旧线程追问，不在旧上下文里叠补丁。
- 修复后重新跑门禁再验收，不靠口头确认。
- 用户可见改动按 `AGENTS.md` 从实际用户入口走一遍；构建成功或进程存活不算通过。

### Phase 4 版本提交、Trellis 归档与远端同步

- 按 [workflow.md](../../workflow.md) Phase 3.4/3.5 收口：先汇总本轮已验证的改动，把分批提交计划（含未识别的脏文件）一次性交用户确认；用户已预授权本任务本地提交时可直接执行。遵循 [git-conventions.md](./git-conventions.md)，禁 `--amend`，不夹带无关文件。
- 按确认的计划分批提交；不自动 `git push`，用户确认后再推。
- 提交后运行 `python ./.trellis/scripts/task.py archive <name>` 归档，再运行 `python ./.trellis/scripts/add_session.py ...` 记录会话日志。
- [.trellis/config.yaml](../../config.yaml) 默认 `session_auto_commit: true`，上面两个脚本各会自动提交一次（归档、日志）。授权 DSH 执行 Phase 4 收口时要写明：该授权同样覆盖这两笔自动提交。
- 收口回报：提交范围、实测门禁、遗留限制，一次说清。

### 阻塞与回退

- 验收不通过：退回 Phase 2 重派修复包；问题出在需求本身则退回 Phase 1 改 `prd.md`，不直接改代码绕过。
- 阻塞（等待用户决定、上游契约未定）：在 `progress.md` 写明阻塞点与所需决定并回报总指挥，不空转、不臆测。

## 6. 标准化派单契约（6 要素）

缺一不派。任务路径固定写在第一行，其余 6 要素可直接复制下面清单填空。

```text
Active task: .trellis/tasks/<任务>/

① 任务锚点
   Trellis: 上述任务目录下的 prd.md、design.md（如有）、implement.md（复杂任务或已拆包时提供）
   Spec: <改动所在层的 .trellis/spec/ 路径>
   子任务从这些锚点直接加载上下文，不依赖原生 hook 注入。

② 严格目录所有权
   允许: <精确目录或文件>
   禁止: <其余全部；含 .trellis/workflow.md、其他 spec、他人 WP 目录>

③ 可勾选交付清单
   - [ ] <产物 1>
   - [ ] <产物 2>

④ 约束红线
   不递归派生子 Agent；不改授权外文件；未经本派单明确授权不得 git commit（含归档与日志脚本的自动提交），未单独授权不得 git push；不伪造门禁结果。

⑤ 必跑验证门禁
   - pnpm typecheck
   - pnpm lint
   - <该包测试命令>
   Windows: pnpm check 不适用，改用各包分组命令，见 project-baseline.md#verification；
   桌面套件加 --maxWorkers=4。

⑥ 统一回报格式
   改动摘要 + 实测门禁表 + 下游交接点（见下方模板）
```

门禁与平台差异的完整说明见 [project-baseline.md#verification](./project-baseline.md#verification)：Windows 上 `pnpm check` 不适用，按其中列出的分组命令执行。

### 统一回报格式

```text
改动摘要
- <文件/模块>：<改了什么，为什么>

实测门禁
| 命令 | 结果 | 说明 |
| --- | --- | --- |
| pnpm typecheck | 通过 | 全工作区 |
| pnpm lint | 通过 | 0 error / 0 warning |
| <测试命令> | 通过 / 待验收 | <如实写，含平台差异> |

下游交接点
- <契约变化、需要谁接着做、仍未验收的项>
```

## 7. 交付前自检

- [ ] 只改了授权文件，`git status --short` 里没有意外路径。
- [ ] 门禁命令都实际跑过，结果如实写。
- [ ] 文档里新增的本地链接都能打开。
- [ ] 没把“构建通过”当成“用户可见行为验收通过”。
- [ ] 回报里写清了下一个 Agent 要接什么。
