# 开发约定

把整个项目当作一件精简的艺术品：结构清楚，代码可读，表达克制。

- 桌宠是整个应用的主入口。Agent 服务是内置插件，默认由桌宠在本地部署，退出桌宠时一并停止；连接远端 Agent 时，退出桌宠只断开连接。
- 气泡和设置页由内置界面插件提供扩展接口。业务插件通过这些接口注册自己的引导和设置栏。首次引导全程留在气泡里：必填信息（含远端地址和管理令牌）在气泡内填完，按步骤显示真实的启动、连接结果，成功后再进入下一步，不跳转设置页；设置页用于日后查看和修改同一份配置。

## 代码

- 优先最直接、最容易读懂的实现。少一层间接，少一个概念。
- 只解决已确认的需求和真实出现的问题，不为假想场景堆积防护。
- 必要校验集中在边界完成，内部遵循明确契约，不层层重复检查。
- 不随手增加兜底、重试、兼容层、状态、缓存或抽象；先说明它解决什么实际问题。
- 错误处理简短明确，不吞异常，不静默猜测或制造成功。
- 先考虑删除、合并和简化，再考虑新增。注释解释原因，不复述代码。
- 测试关注核心行为和真实回归，避免围绕实现细节堆叠重复用例。
- 涉及用户可见的行为，交付前先自己从用户实际使用的入口走一遍，确认用户最终看到的结果；构建成功或进程存活不等于验收通过。能自行复现和验证的，不让用户代查；确实无法实测就明确标为待验收。
- 模拟用户第一次使用时，双击 [Start Pet First Use.cmd](<qa/Start Pet First Use.cmd>) 从全新资料启动，并按[首次使用验收说明](qa/first-use-entry/README.md)逐轮启动和退出。

## 文档与交流

- 先给结论，只补必要事实和取舍。
- 不反复免责声明，不层层罗列防御性边界、风险和保留条款。
- 未完成项和重要限制一次说清，不包装、不重复。
- 一处维护、一处引用，避免多份文档重复同一套说明。需求、交接、验收证据与长期规范按 [Trellis 归档约定](.trellis/spec/shared/project-baseline.md#documentation-and-evidence)保存。
- 按任务需要选用相关技能。
- 本项目固定多智能体协同，总指挥（主入口）只做需求对齐、拆包派单、把关与汇总；除 1–3 处单点小修外，不直接改业务代码、样式或构建脚本。任何新加入的 Agent 动手前先读[多智能体协同开发规范](.trellis/spec/shared/multi-agent-workflow.md)，按其中的角色、模型、强度分级与派单契约执行；Windows 派单直接用 `.trellis/scripts/delegate_task.py`。

每次改动都问：还能删掉什么？还能更清楚吗？
<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->
