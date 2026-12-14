![Compass 会话指南针。切回对话，记得最初要做的事。](docs/compass.jpg)

# Compass · 会话指南针

在 Orca 里同时开了几个聊天，切回来时，光标还在，最初想问的事却忘了。

**Compass 把这件事放在右栏。** 点右下角的小旗，看看这次对话的目标。方向变了，就把新目标固定下来。还记得成果文件名，却忘了当时是怎么定的？点「定位」，回到那段对话。

[下载 Windows 版](https://github.com/myworld998/orca-compass/releases/latest) · [安装](#安装) · [数据与权限](#数据与权限) · [English](#english) · [MIT](LICENSE)

![同一个虚构摄影展会话，展示首问提取、目标固定、便签、待确认问题、进展及成果定位。](docs/panel.jpg)

*界面由插件面板使用虚构数据渲染。图中把同一会话的两种状态并排展示。*

## 安装

适用于 **Windows 桌面版 Orca 1.4.309 起**的本地工作区 Chat。非官方插件，界面为中文。依赖 Orca 内部数据结构，后续版本可能改变兼容性。

1. 启动 Orca。确认系统里可以运行 `orca` 命令。先阅读下方[数据与权限](#数据与权限)。
2. 在 PowerShell 中指定发布版本安装。

   ```powershell
   orca plugin install myworld998/orca-compass@v1.1.5 --json
   ```

3. 首次安装遇到 `approval_required` 时，核对来源、版本、提交、执行类型和权限。确认信任后，在同一条安装命令末尾加上 `--approve` 和刚才返回的完整指纹，再执行一次。包内容变动后请重新核对。
4. 运行 `orca plugin list --json` 核对状态。打开一个本地工作区聊天，点右下角的小旗或右栏的四芒星。命令面板中也可以搜索「会话指南针 · 查看当前目标」。

<details>
<summary>用 ZIP 安装、停用或更新</summary>

从 [Releases](https://github.com/myworld998/orca-compass/releases) 下载 `orca-compass-1.1.5.zip` 和对应的 SHA-256 校验文件，在下载目录核对哈希后解压。进入含 `orca-plugin.json` 的目录执行以下命令。

```powershell
orca plugin inspect . --json
orca plugin install . --json
```

按上面的流程核对权限。目录安装请保留解压后的源目录。GitHub 与目录安装的发布者标识不同，建议只用一种来源。切换来源时，原有便签和目标不会自动迁移。

更新用 `orca plugin update <plugin-key>`，停用用 `orca plugin disable <plugin-key>`。将 `<plugin-key>` 换成 `orca plugin list --json` 中实际显示的完整标识。固定到标签的用户如需升级，请核对目标版本及来源。

</details>

## 在一场对话里试试

| 想做的事 | 怎么用 |
| --- | --- |
| 找回开头的问题 | 「核心目标」用本地规则从首条本人文字提问中摘取。想看完整语境，往下展开「原始提问」。 |
| 调整方向 | 点「编辑目标」，写下当前要完成的一件事。按 Ctrl + Enter 保存，Esc 放弃。随时可以恢复自动提取。 |
| 给自己留话 | 「给自己的便签」随会话保存。内容不会发进聊天。 |
| 接着上次的进度 | 切走再回来，或手动「暂离」。看新增回复摘录和「等我拍板」，可以标记已处理或重开。 |
| 回看成果的来历 | 「成果」从近期回复中的本地路径、链接和变更记录里收集线索。「定位」回看对话，「文件夹」在资源管理器中选中受支持的本地文件。 |

问题和进展采用规则提取，可能漏掉内容或误判。成果最多列出 32 项，路径被提及不代表文件已经生成。重要决定请回看原文。

## 数据与权限

- **信任模型**　清单声明 `storage:own`。执行类型为 `trusted-worker`，代码拥有本机进程能力，清单权限无法限制其所有系统访问。请先检查源码，再决定是否安装。
- **读取**　[会话读取](source.mjs)与[进展摘录](journal.mjs)以 SQLite 只读模式查询本机 Orca 的工作区状态和当前聊天记录，包括首问、可见回复、问题标题、时间及文件变更路径。插件不修改聊天库，不调用外部模型，不上传对话。
- **保存**　[控制器](controller.mjs)在插件自己的存储中按会话区分固定目标、便签、已处理问题的标识和离开记录。插件不会另存一份完整聊天。状态栏可能显示简短目标，录屏或共享屏幕前请留意。
- **本机动作**　点击状态栏会调用本地 Orca CLI 打开面板。「定位」按需调用 PowerShell 7 和 Windows UI Automation，在当前聊天内滚动或使用提问导航。「文件夹」只在点击时调用资源管理器，不执行目标文件。详见 [worker](worker.mjs)、[定位](navigate.ps1)与[路径检查](files.mjs)。

## 使用边界

- 只支持一个本地配置档。Bot、远程会话和非聊天标签页不在支持范围。面板没有跟随时，先点刷新，再核对当前聊天和配置档数量。
- 状态栏快捷入口依赖默认位置的 Orca CLI。找不到时请直接使用右栏图标。
- 「定位」需要默认安装位置的 PowerShell 7、单个 Orca 窗口及一个可见聊天。界面语言、折叠内容、加载状态和布局都会影响定位。找不到准确回复时可能回到该轮提问，或提示定位失败。
- 「文件夹」限制在 C 盘或 D 盘用户主目录下的 Desktop、Documents、Downloads、Pictures、Music、Videos 等标准子目录。敏感路径、重解析点和不支持的文件类型等会被拒绝。

## 开发与测试

使用 Node.js 24、PowerShell 7 和 Orca CLI。在项目根目录运行以下命令。测试使用虚构会话。

```powershell
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
pwsh -NoProfile -NonInteractive -File tests/navigation.ps1
```

面板回归测试另需 Playwright Core 和 Chromium。将 `PLAYWRIGHT_CORE` 指向已安装的模块目录，`CHROMIUM_EXE` 指向浏览器可执行文件，然后运行 `node tests/panel.mjs`。生成的本地截图由 Git 忽略。提交问题时请用虚构例子复现，并删去个人信息、聊天内容及本机路径。

## English

**Compass** is an unofficial Chinese-language sidebar for **Orca on Windows**. Return to your first question, pin a revised goal, leave a private note, and catch up on recent replies. Use **定位** to jump back to the conversation behind an artifact, or **文件夹** to reveal an eligible local file in Explorer.

Install with `orca plugin install myworld998/orca-compass@v1.1.5 --json`. Review the source and the exact approval fingerprint before granting access. Use the status bar flag or the four-point star in the sidebar.

Requires a single local profile and a local workspace chat. Targets Orca 1.4.309 and later, subject to changes in internal database layouts. Jumping uses PowerShell 7 and Windows UI Automation in a single visible chat and may fall back to the originating turn.

This is a **trusted worker** with native process access. It reads local Orca SQLite databases in read-only mode, extracts information using local rules, and stores user notes, pinned goals, handled-item IDs and visit markers in plugin storage. No external model, telemetry or chat upload. The status bar may show your goal.

[MIT License](LICENSE) · Copyright © 2026 myworld998
