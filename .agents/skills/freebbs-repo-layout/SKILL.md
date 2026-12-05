---
name: freebbs-repo-layout
description: 检查 FreeBBS 的文件组织，判断新增代码、测试、资料或本机工具应放在哪里，审查批量移动后的引用。适用于仓库结构巡检、目录整理和涉及文件归属的变更。
---

# FreeBBS 仓库文件组织

先确定谁加载、运行或分发这个文件，再与同一入口下的相邻文件比较。用户只要求检查时，给出发现和建议位置；要求整理时，再移动文件、更新引用并验证。

## 文件归属

| 文件的使用方 | 仓库中的落点与判断依据 |
| --- | --- |
| 主站浏览器 | HTML 放在 `public/pages/`；某项功能自己的 JS、CSS 放在 `public/features/<功能>/`；导航、会话等全站外壳放在 `public/shell/`；多个功能复用且与页面无关的小工具放在 `public/shared/`。图片和字体、静态数据、下载交付物分别放在 `assets/`、`data/`、`downloads/`，均位于 `public/` 下。详见[前端目录约定](../../../public/README.md)。 |
| 主站服务端 | 根目录的 `server.js` 提供页面与静态资源，`page-shell.js` 在服务端拼装页面；主站业务 API 在 `backend/`。根目录辅助模块应能追溯到具体入口，例如 `static-response.js` 被静态服务加载。独立运行或部署的组件随其运行入口放在 `services/<服务>/`。 |
| 数据库与发展端 | 主站首次建库和种子在 `database/`，增量 SQL 在 `database/migrations/`。发展端是独立 npm 工作区：以 `development/` 为根，页面在 `apps/web/`，API 在 `apps/api/`，共享契约在 `packages/contracts/`，迁移在 `database/migrations/`。见[主站数据库说明](../../../database/README.md)和[发展端说明](../../../development/README.md)。 |
| 工程工具与测试 | 主站构建、预览、验收脚本在 `scripts/`，业务模块的测试常与源码同放在 `backend/`，页面或集成契约测试常在 `scripts/`。移动测试前核对 `package.json` 的命令和测试发现路径。随独立服务运行的测试、发展端自己的测试保留各自归属。根 `test/fixtures/` 有受版本控制的夹具。部署工作流在 `.github/workflows/`，主站 systemd 单元在 `deploy/systemd/`。 |
| 文档、演示与技能 | 项目资料在 `docs/`，可独立打开的课程演示在 `demo/`。部分文档目录装有交付给用户的工具：`docs/course-authoring/tools/` 和 `skills/freebbs-course-upload/` 有明确的[下载包构建入口](../../../scripts/build-course-authoring-downloads.js)。仓库维护用的 Codex skill 放在 `.agents/skills/`。 |
| 本机调试与生成物 | 这份 Windows 检出的双击入口在 `本机调试/`，复用 `scripts/start-local.ps1`。启动日志、进程记录、验收输出分别使用 `logs/`、`pids/`、`output/`。用 `git check-ignore -v -- <路径>` 核对本机忽略规则；仅核对 `backend/.env` 的路径与跟踪状态，勿读取其值。 |

## 如何检查

从仓库根目录运行。全仓巡检先看 `git ls-files` 和 `git status --short --untracked-files=all`；审查某次变更时先看 `git diff --name-status -M` 和 `git diff --cached --name-status -M`，如已给出基线则比较对应提交。

```sh
node .agents/skills/freebbs-repo-layout/scripts/check-layout.js
```

命令只读检查 Git 已跟踪及未忽略的新增文件。可追加仓库相对路径缩小范围，例如 `public/ development/database/`。计划新增的文件先按上表判断，创建后再跑检查。脚本检查公开目录里的测试和 SQL、散落的主站前端源码、放错层级的编号迁移，以及误入版本管理范围的本机运行文件。涉及主站前端时，再运行 `npm run check:frontend-structure`，由现有检查核对外壳依赖和页面声明。

路径检查通过后，对所审范围内归属不明的文件，核对实际调用方：

- 改页面位置要同时查路由表、外壳清单和预览入口。例如 `/course` 是用户网址，物理文件是 `public/pages/course.html`。
- 用 `rg -F -- <文件名>` 找显式引用；对素材和按需加载的模块，再查路径拼接、CSS URL、Worker、构建清单和下载包。若仍无法确定使用方，把疑点留下供确认。
- 看到跨目录引用时先核对消费者。例如发展端会导入主站请求运行时；移动这类文件时一并检查类型声明和两端入口。

报告给出**实际路径、归属证据、建议位置或处理方式**。把可以复现的错放与尚待核实的文件分开。没有发现时说明检查范围和已运行的命令。
