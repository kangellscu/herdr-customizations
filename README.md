# Herdr 个人定制

这个仓库供各台 Mac 上的 agent 按需应用 Herdr 定制。当前代码来自 Herdr 0.1.21。目标机器可以选择任意组合。

| 定制 ID | 效果 | 应用说明 | 预览 |
| --- | --- | --- | --- |
| `git-graph` | Changes 增加提交图、分支视图、提交详情和文件 diff | [Changes](features/changes/APPLY.md) | [截图](features/changes/images/git-graph.png) |
| `side-by-side-diff` | 工作区与提交详情里的双栏 diff、语法高亮和工作区文件头 | [Changes](features/changes/APPLY.md) | [截图](features/changes/images/side-by-side-diff.png) |
| `automation` | Automation 侧栏和本机调度工具 | [Automation](features/automation/APPLY.md) | [截图](features/automation/images/automation.png) |
| `files-open` | Files 里通过 Cmd+点击或按钮用默认应用打开本机文件 | [Files](features/files-open/APPLY.md) | [截图](features/files-open/images/files-open.png) |

每台机器安装自己的 Herdr 和依赖，保留自己的布局、任务及运行记录。仓库保存 mod 源码和应用说明。

## 在另一台 Mac 上使用

把仓库链接和所选定制 ID 发给那台 Mac 的 agent。例如：

> 请从本仓库应用 git-graph 和 files-open。按 AGENTS.md 检查当前 Herdr 版本和已有布局，合入选中的功能并验证。

只想更新已安装的定制时，可以说：

> 更新这台 Mac 已应用的 Herdr 定制，保留本机现在启用的功能组合，合入上游改动并验证。

`git-graph` 和 `side-by-side-diff` 共用一个模组，各有独立开关。Automation 的功能代码可以单独安装。具体任务、提示词、目录和调度状态都由各台机器管理。

## 许可证

项目采用 [Apache License 2.0](LICENSE)。Herdr 上游来源和改动见 [NOTICE](NOTICE)，随附的 Lucide 和 Feather 图标沿用其各自的 [ISC 和 MIT 许可证](licenses/Lucide-Feather.txt)。
