# Windows 安装与项目导入

[⬇️ 下载 Windows x64 安装包 (v0.60.1)](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/Argus-AI-Setup-0.60.1-x64.exe) · [🎬 5 分钟教程视频](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/Argus-AI-Tutorial-zh-CN-0.60.1.mp4) · [📖 使用手册 PDF](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/Argus-AI-Guide-zh-CN-0.60.1.pdf) · [🔒 校验文件](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/SHA256SUMS.txt)

## 第一次打开

1. 在发布页下载 EXE 与 SHA256SUMS.txt。在下载目录打开 PowerShell，使用下方命令比对文件哈希。当前安装包没有代码签名，哈希只用于检查文件一致性，不能验证发布者身份。若系统策略拦截，请遵守组织的安装策略。
2. 启动安装程序，建议选择「仅为我安装」，保留默认目录。安装程序写入桌面与开始菜单快捷方式。无需另装 Python、Node.js、Docker 或数据库。
3. 打开 Argus AI。想先看看效果，可以选择「免登录体验审查」再打开「公开评测」。实际导入项目前注册本地账号。第一个注册者为管理员，没有预置密码。每次重新启动需重新登录。
4. 进入「质量工作台 → 代码图谱」。随交接包提供的示例可直接选择「示例/orders」目录，勾选 4 个文件，确认导入。再读取「示例/changes.diff」，点击「分析影响」，查看上下游和建议复跑的测试。

~~~powershell
Get-FileHash -Algorithm SHA256 .\Argus-AI-Setup-0.60.1-x64.exe
Select-String -Path .\SHA256SUMS.txt -Pattern 'Argus-AI-Setup'
~~~

## 在 AI 工作区编辑项目

如果导入后出现 Internal Server Error 或文件数变成 0，请先保存手头的修改，退出旧版，安装 v0.59.2 后登录原账号。工作区现在能读取本地项目快照与 GitHub 导入文件。无需清空数据库或再次导入。

- 在工作区的文件树里打开已导入的项目，保存会更新工作区副本。GitHub 上的仓库不会跟着改动。
- 选择「打开本地文件夹」并授权后，保存会直接修改所选目录里的原文件。请先确认目录与待发送给模型的内容。建议先用版本控制备份，退出前保存所有需要保留的修改。桌面版每次启动的端口可能变化，草稿无法保证跨重启恢复。
- 窄窗口下从左侧文件夹图标或顶部 AI 助手按钮展开面板，按 Esc 收起。保存请求尚未完成时可以继续编辑，新输入的内容需要再次保存。

## 在自己的仓库里使用

- 先从改动、调用方和相关测试选择一个小范围，最多 20 个 UTF-8 源文件，每个 60 KB，总计 500 KB。支持 Python、Java、Go、JavaScript 和 TypeScript。勾选前会过滤隐藏文件、依赖和构建目录，内容扫描可能误判或遗漏敏感信息。确认前请自行核对。
- 在仓库根目录运行下面的命令，输出文件名请选未占用的路径。它包含已跟踪文件相对 HEAD 的暂存与未暂存改动。选取的项目目录应是相同根目录的改后快照。未跟踪文件、旧版删除行以及动态调用需要额外核对。
- 每次导入创建个人工作区副本，保留原文件。最近列表可重新打开 8 个导入目录。要刷新本机改动，重新选择文件并导入。Web 部署时副本传给部署端，安装版写入当前 Windows 账号的本地数据库。
- 检查影响无需模型。点「带入新审查」只创建待确认的表单。请核对仓库名、分支、补丁和模型设置后提交。配置第三方模型、GitHub 导入等在线功能会产生对外请求，模型可能收费。GitHub 导入使用选定提交，建议只提供只读权限。
- 桌面版仅供单机使用。内置服务绑定随机回环端口，默认禁用执行沙箱和 WebSocket 终端。要执行隔离测试、使用远程终端或多人协作，请采用仓库里的服务端部署方案。

~~~bash
git diff HEAD --output=changes.diff
~~~

## 数据、更新与排错

| 项目 | 说明 |
| --- | --- |
| 数据目录 | %APPDATA%\Argus AI Desktop\profile\data |
| 数据库 | workspace.sqlite3，包含工作区和账户数据。退出应用后备份整个数据目录，妥善保管。 |
| 启动记录 | %APPDATA%\Argus AI Desktop\startup.log，只记录最近一次的启动状态 |
| 更新 | 完全退出，先备份数据，确认新安装包来源，运行新版安装包。独立安装版与旧便携版、Docker 部署分别存储，不自动迁移。 |
| 卸载 | Windows 设置 → 应用 → 已安装的应用 → Argus AI。卸载保留用户数据，共享电脑需另行管理本地资料。 |

启动失败时，确认磁盘空间、用户目录写入权限和安装文件是否完整。报告问题时可附启动状态、应用版本和复现步骤，请勿上传数据库、密钥或工作区源码。

## 从源码构建

Windows x64 构建机需有 Python 3.12 x64 和 Node.js。请使用干净检出。构建会从 Python 官方下载固定校验值的嵌入式运行时，并安装锁定版本的依赖。首次构建需要网络。

~~~powershell
npm --prefix frontend ci
npm --prefix desktop ci
npm --prefix desktop run dist:windows
python desktop/standalone/verify.py
~~~

安装包位于 desktop/dist/installed。验证脚本使用独立临时目录，测试访问限制、数据库、首次注册、源码导入、图谱以及重启后的账号和项目。脚本不会使用日常工作区数据。

可选的界面回归测试需安装 Playwright 和 Chromium，也可通过 CHROME_PATH 指定本机 Chrome。运行以下命令可检查三个窗口尺寸、面板、导入项目、保存期间输入及刷新后的文件内容。测试使用临时账号，禁用页面外部网络请求。

~~~powershell
python -m pip install playwright
python -m playwright install chromium
python desktop/standalone/verify.py --ui
node --test desktop/standalone/file-access.test.cjs
~~~
