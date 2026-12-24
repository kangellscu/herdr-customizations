# Files 用默认应用打开

## 效果预览

![Files 预览示例代码，标题栏右侧显示 Open 按钮](images/files-open.png)

点击 **Open ↗**，或在文件列表里按住 Cmd 点击，用 macOS 默认应用打开文件。

## 应用

将 [my-files](mods/my-files) 安装到本机模组目录，将个人布局里呈现 Files 的块改为引用该模组。合并时保留块 ID、原有 props 和尺寸。如果该块已引用个人 Files 模组，检查已实现的点击逻辑，合入本功能。

实现通过 macOS 的 `open` 打开本机文件。查看远程空间时隐藏这些操作。验证 Cmd+点击本机文件行和预览标题栏的打开按钮。
