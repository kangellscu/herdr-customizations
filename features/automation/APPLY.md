# Automation

## 效果预览

![Automation 侧栏显示已暂停的示例任务，右侧是新建任务表单](images/automation.png)

截图中的任务、提示词和路径均为演示数据。

## 应用

将 [面板](mods/automation) 安装至 `<Herdr 配置目录>/mods/automation`，将 [调度工具](bin/herdr-automation) 安装至 `~/.local/bin/herdr-automation` 并保持可执行。参考 [sidebar-block.json](sidebar-block.json) 将 Automation 块加进个人布局的侧栏列表，按本机布局合入。

核对目标机器的 Python 3、`hc` 和 `herdr-app`。调度工具默认通过 PATH 找 Python。Herdr 的进程环境若找不到合适的 Python，可把本机副本的 shebang 改为已验证的解释器路径。面板用 `home()` 找调度工具。调度器数据默认在 `~/.config/herdr-app/automation`，也支持 `HERDR_AUTOMATION_HOME`。如果已有实例，检查 GUI 和调度器的数据目录是否一致，保留原有目录及任何已配置环境。若已有 launchd 正在调用同名本地工具，先把候选工具装到单独的临时路径验证，处理兼容性后再合并更新。

应用本项后，新机器从空列表开始。已有机器的任务和运行历史归该机器管理。安全的验证方法是在临时目录设置 `HERDR_AUTOMATION_HOME` 运行候选工具的 `list`，再在 Herdr 检查面板能读取空列表或原有本机列表。不要用创建任务、运行任务、`tick` 或安装 launchd 来验收。

若用户另行要求启用定时调度，先复核本机任务、工作目录、运行所需 agent 和环境。若本机已有使用旧标签的调度服务，先确认其状态并安排停用，避免两个服务同时调度，再用安装路径上的 `herdr-automation install-launchd` 生成本机 plist。该命令会加载带 RunAtLoad 的 LaunchAgent。

## 删除任务

在任务详情页点击 **Delete…**，核对任务名后点击 **Delete automation**。任务会从调度和列表中移除，运行历史及日志也会删除，关联终端会随之清理。仍有运行中的实例时，先等待其结束或取消该次运行。任务已移除但仍有数据清理失败时，界面会显示警告。
