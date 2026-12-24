# Changes 面板

## 效果预览

### Git Graph

![Git Graph 展示分支、合并和所选提交的文件列表](images/git-graph.png)

### 双栏 diff

![左栏显示修改前的代码，右栏显示修改后的代码，并用颜色标记增删](images/side-by-side-diff.png)

## 应用

两个定制共用 [my-changes](mods/my-changes)。将它安装到个人模组目录，并在当前个人布局中找到呈现 Changes 面板的块。通常是终端旁边的面板堆栈。保留其节点 ID、尺寸和原有 props，将模组引用改为安装后的名称。

| 想启用的功能 | 合入 `content.props` 的字段 |
| --- | --- |
| `git-graph` | `"git_graph": true` |
| `side-by-side-diff` | `"side_by_side_diff": true` |

两个字段可以同时为 true。缺省和 false 均表示关闭。更新已应用的组合时保留本机已有开关。现有旧版 `my-changes` 的两个功能一直开启，若要保留原有组合，升级时需显式写入两个 true。例如：

```json
{
  "mod": "my-changes",
  "props": { "bare": true, "git_graph": true, "side_by_side_diff": true }
}
```

若双栏太窄，检查包含 Changes 的分栏上限。来源布局上限为 1600 px，请按本机窗口和布局调整。只启用 Graph 时，工作区和提交详情均用单列 diff。只启用双栏时，面板只显示 Changes。

依赖 Herdr 的 GPUI API 与目标空间所在机器的 Git。Graph 查询提交历史和文件 diff。同源的 Changes 提交按钮会在用户点击时运行 Git add 和 commit。

验证时在有提交历史与未提交改动的 Git 仓库打开面板。针对 Graph，检查分支切换、提交选择、提交文件 diff。针对双栏，检查有增删的文本文件和窄窗口，确认左右列与所选组合对应。验证用仓库无需提交。
