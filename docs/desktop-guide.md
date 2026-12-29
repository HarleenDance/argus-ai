# Argus AI 桌面端与插件机制使用手册

> 适用版本：Argus AI Desktop `v0.43.0`（Windows x64）  
> 核心特点：**零 Docker 开箱即用（内置 SQLite WAL） · 端云双模切换 · DSH 同款双协议插件引擎 · 多 Profile 隔离自愈 · 安全沙箱与高危审批 · 秘钥脱敏诊断包**

---

## 目录

1. [一、如何启动（两种方式）](#一如何启动两种方式)
2. [二、三种运行模式怎么选](#二三种运行模式怎么选)
3. [三、本地项目、Git 与流式终端](#三本地项目git-与流式终端)
4. [四、插件机制怎么用（重点）](#四插件机制怎么用重点)
   - [4.1 管理与安装插件（含直接挂载 DSH 插件）](#41-管理与安装插件含直接挂载-dsh-插件)
   - [4.2 内置「自进化 Skill 中心」怎么玩](#42-内置自进化-skill-中心怎么玩)
   - [4.3 3 分钟写一个你自己的 Argus 插件](#43-3-分钟写一个你自己的-argus-插件)
   - [4.4 插件写坏了 / 进不去界面怎么救](#44-插件写坏了--进不去界面怎么救)
5. [五、多 Profile 环境隔离与自动回滚](#五多-profile-环境隔离与自动回滚)
6. [六、安全沙箱与高危命令审批](#六安全沙箱与高危命令审批)
7. [七、脱敏诊断包、日志与版本更新](#七脱敏诊断包日志与版本更新)
8. [八、命令行 CLI 速查表](#八命令行-cli-速查表)
9. [九、数据存在哪里 & 常见问题排查](#九数据存在哪里--常见问题排查)

---

## 一、如何启动（两种方式）

| 启动入口 | 文件位置 | 特点 | 适用场景 |
| --- | --- | --- | --- |
| **免解压秒开版（日常推荐）** | `desktop\dist\win-unpacked\Argus AI.exe` | 已解压，**1~2 秒弹出窗口**，5 秒进入工作台 | 本机日常高频使用，可右键「发送到桌面快捷方式」 |
| **单文件便携版** | `desktop\dist\Argus-AI-Desktop.exe` | 单个 `.exe`（约 92MB），首次双击需自解压 **15~20 秒** 后弹窗 | 发给同事或放 U 盘拷贝使用（解压期间请勿反复双击） |
| **开发者命令行启动** | `cd desktop` 后运行 `npm start` | 直接读取最新源码启动 | 开发调试桌面端主进程或插件 |
| **安全模式启动（救砖）** | `cd desktop` 后运行 `npm run start:safe` | 跳过所有非核心插件，仅加载核心桌面引擎 | 某个外部插件异常导致卡顿或启动异常时使用 |

### 首次进入系统
1. 双击启动后，应用会自动拉起本地 Python FastAPI 后端与 SQLite 数据库（**无需安装或启动 Docker Desktop**）。
2. 自动进入登录/注册页后，**第一个注册的账号自动成为管理员**。
3. 顶部栏右侧会出现一个带状态指示灯的按钮（显示 `本机单机` / `团队服务` / `本地 Docker`），点击可随时管理运行环境。

---

## 二、三种运行模式怎么选

你可以在 **启动页点「切换模式」**，或在进入系统后点 **顶部栏右侧桌面状态按钮** 随时切换：

1. **本机单机模式（默认 · 零 Docker）**
   - 自动复用本机 `.venv` 或系统 Python，数据落盘在本机 SQLite（已开启 WAL 并发模式）。
   - 数据完全不出本机，适合个人日常审查代码、写需求、调试本地项目。
2. **连接团队服务器模式**
   - 填入团队部署地址（例如 `http://192.168.1.10:8080` 或 `https://argus.company.com`）。
   - 本地不启动 Python 后端，直接复用团队共享数据库与项目空间，**同时继续享有桌面端原生本地文件、Git、流式终端和本地插件能力**。
3. **本地 Docker 模式**
   - 兼容原有 `docker-compose.yml`（PostgreSQL）部署方式，启动时自动检查并拉起 Docker Desktop 与容器。

---

## 三、本地项目、Git 与流式终端

在桌面端中，**无需手动运行 `python tools/local_agent.py`**，也**无需手动输入磁盘绝对路径**：

1. 进入左侧导航 **「② AI 工作区」**，点击 **「打开本地项目」**。
2. 系统会弹出原生文件夹选择框；选完后自动记住绝对路径，重启桌面端后直接无感恢复，无需反复授权。
3. 右侧面板可直接切换：
   - **内嵌终端**：命令实时流式输出，支持 `cd` / `clear` / 上下键翻历史；遇到卡住或长耗时任务（如 `pytest` / `npm run build`），直接点右上角红色 **「停止」** 按钮即可强杀整棵进程树，不留后台残留进程。
   - **Git 面板**：直接查看变更文件、Diff、切换分支、**AI 生成提交说明**、一键暂存提交与 Push。
   - **AI 助手工具调用**：对话里触发读文件/写文件/跑命令时，全部通过安全本地桥接直接作用于当前工作区。

> 安全边界：桌面端默认强制拦截系统目录（如 `C:\Windows`）与敏感凭据目录（`.ssh` / `.aws` / `.gnupg` / `.kube`），写入采用原子落盘防写坏代码。

---

## 四、插件机制怎么用（重点）

Argus AI 桌面端内置了与 DSH Desktop 同构的插件引擎，同时兼容 **Argus 原生插件** 与 **DSH Cordis 插件**。

### 入口位置（4 个地方都能进）
- 左侧导航栏 → **「智能辅助 → 桌面插件与环境」**
- 快捷键：**`Ctrl + Shift + P`**
- 右下角系统托盘右键 → **「打开桌面插件中心」**
- 原「插件市场」右上角 → **「管理本地桌面插件 (DSH 兼容)」**

---

### 4.1 管理与安装插件（含直接挂载 DSH 插件）

进入 **「桌面插件与环境 → 本地插件」** Tab：

1. **安装本地目录插件（Link 模式 · 推荐）**
   - 点击 **「Link 安装本地插件目录」**，选择插件文件夹即可。
   - **直接兼容 DSH 插件**：例如直接选择 `D:\software\ds harnesss\DSH Desktop\dsh-skill-evolution`，引擎会通过内置 Cordis 兼容垫片自动识别并挂载运行。
   - Link 模式不会复制源码；你改完插件代码后点 **「热重载全部」** 立即生效。卸载 Link 插件时**绝对不会删除你的源码目录**。
2. **安装 `.zip` 插件包**
   - 点击 **「从 .zip 安装」**，选择打包好的插件压缩包，自动解压到当前 Profile 的托管目录并启用。
3. **安全启用 / 禁用（两阶段确认）**
   - 点击某个插件卡片上的 **「禁用」** 或 **「启用」**，系统会先签发一个带 5 分钟有效期的一次性确认令牌（Preview），你点击 **「确认执行」** 后原子写盘并**立即热生效**（无需重启整个客户端）。
   - 核心插件（如 `Argus 桌面核心引擎`）带有 **「核心不可变」** 保护，无法被误禁用。
4. **可视化配置插件参数**
   - 带有 `settingsSchema` 的插件卡片会显示 **「配置」** 按钮，点开直接用表单修改参数，保存即热重载生效。
5. **在线调试插件工具**
   - 页面底部自带 **「插件工具实时调试器」**：下拉选择任意已激活插件注册的工具（如 `skill_center_snapshot`），输入 JSON 参数点击 **「调用」**，立刻查看返回值。

---

### 4.2 内置「自进化 Skill 中心」怎么玩

桌面端默认内置并激活了官方示范插件 **`argus-skill-evolution`**（移植自 `dsh-skill-evolution`）：

- **打开方式**：
  1. 左侧栏底部 **「已挂载插件面板 → Skill 自进化面板」**；
  2. 或在原「Skill 技能中心」右上角点 **「本地自进化面板 (DSH)」**；
  3. 弹窗支持按 `Esc` 关闭，点击右上角刷新按钮可重载面板。
- **推荐工作流（提炼与发布分离）**：
  1. **注册 Skill**：填名称、用途、触发词（逗号分隔），点 **「保存到本地记忆」**。
  2. **积累真实证据**：每次在任务中使用后，点 **「+ 成功反馈」** 或 **「- 失败反馈」**，系统用贝叶斯公式（`alpha / beta / confidence`）动态更新评分与置信度，达到样本门槛后自动从 `draft` 晋级为 `validated`。
  3. **提炼 vNext 草案（不写盘）**：点 **「提炼 vNext 草案」**，在下方「最近提炼草案」区人工核对生成的 Markdown 内容。
  4. **确认发布到真实目录**：核对无误后点 **「确认发布到真实 SKILL.md」**，自动写入 `~/.argus/skills/<skill-slug>/SKILL.md`（也可在插件「配置」里自定义发布目录），覆盖旧文件前会自动在 `.rollback/` 建立备份链。
  5. **一键回滚**：如果新版本效果不如上一版，直接点该 Skill 的 **「回滚 SKILL.md」** 瞬间恢复旧版。

---

### 4.3 3 分钟写一个你自己的 Argus 插件

在任意位置新建一个文件夹（例如 `D:\my-argus-plugin`），放入下面两个文件，然后到「桌面插件与环境」点 **「Link 安装本地插件目录」** 选中它即可立刻生效！

#### 文件 1：`argus-plugin.json`
```json
{
  "id": "my-hello-plugin",
  "name": "我的示例插件",
  "version": "1.0.0",
  "description": "演示自定义工具、动态面板、侧边栏入口与配置表单",
  "author": "YourName",
  "main": "index.js",
  "sidebar": {
    "label": "我的示例面板",
    "title": "我的示例插件面板",
    "panelPath": "/plugins/my-hello-plugin"
  },
  "settingsSchema": [
    {
      "key": "greeting",
      "label": "欢迎语",
      "type": "string",
      "default": "你好，Argus 插件！"
    }
  ]
}
```

#### 文件 2：`index.js`
```js
'use strict';

module.exports = {
  apply(ctx, config) {
    const greeting = config.greeting || '你好，Argus 插件！';

    // 1. 注册一个可执行 Agent 工具（可在「插件工具实时调试器」直接调用）
    ctx.tools.register({
      name: 'my_hello_echo',
      description: '返回带欢迎语的回显结果',
      handler: (args) => ({
        greeting,
        input: args || {},
        time: new Date().toISOString(),
      }),
    });

    // 2. 注册动态 HTTP 路由（供侧边栏浮窗 iframe 加载）
    ctx.webServer.register({
      kind: 'exact',
      path: '/plugins/my-hello-plugin',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`
          <!doctype html>
          <html lang="zh-CN">
          <body style="background:#0c0d12;color:#e4e4e7;font-family:system-ui;padding:24px;">
            <h2>${greeting}</h2>
            <p>当前 Profile：${ctx.profileName}</p>
            <p>插件数据目录：${ctx.profileDataDir}</p>
          </body>
          </html>
        `);
      },
    });

    // 3. 可选：注册 System Prompt 指导段
    ctx.systemPrompt.section({
      name: 'plugin:my-hello-plugin',
      order: 120,
      text: '已加载示例插件 my-hello-plugin，可调用 my_hello_echo 测试回显。',
    });

    // 4. 可选：注册卸载清理函数（禁用/重载/退出时自动调用）
    ctx.effect(() => {
      return () => {
        // 在此释放定时器或外部句柄
      };
    }, 'cleanup');
  },
};
```

---

### 4.4 插件写坏了 / 进不去界面怎么救

Argus 桌面端做了三层防崩兜底：
1. **单插件异常隔离**：插件报错只影响它自身（卡片标红显示 `加载异常（已隔离）` 与错误原因），不影响主窗口和其他插件。
2. **安全模式启动**：命令行进入 `desktop` 目录执行 `npm run start:safe`（或给 `Argus AI.exe` 加参数 `--safe-mode`），跳过所有外部插件后进界面禁用/卸载问题插件。
3. **命令行直接禁用**：连界面都不需要打开，直接跑：
   ```powershell
   cd "d:\studying\python\Argus AI\desktop"
   npm run cli -- plugins disable <插件ID>
   ```

---

## 五、多 Profile 环境隔离与自动回滚

适合把 **「个人试验环境」「正式项目环境」「只读演示环境」** 完全隔离开：

- 每个 Profile 拥有自己独立的：
  - SQLite 数据库（`profiles/<name>/data/argus.db`）
  - 已安装插件清单、启用/禁用状态与插件配置
- **如何操作**：
  - 在 **「桌面插件与环境 → 多 Profile」** 中新建（支持从现有 Profile 克隆插件配置）、一键切换、删除（默认 `desktop` 不可删）。
  - 也可以在 **右下角系统托盘右键 → 「当前 Profile」** 里直接单选切换。
- **自动回滚保护（`lastKnownGood`）**：切换到新 Profile 如果启动失败，桌面端会自动回退到上一个确认可用的稳定 Profile 并给出回退原因提示。

---

## 六、安全沙箱与高危命令审批

在 **「桌面插件与环境 → 安全沙箱与审批」** 中配置：

| 预设档位 | 能力边界 | 建议场景 |
| --- | --- | --- |
| **只读模式（最安全）** | 禁止写本地文件、禁止 `git commit/push/checkout`、仅放行白名单只读命令（`git status/diff/log`、`dir`、`ls`、`cat` 等） | 浏览陌生仓库、做纯代码审计 |
| **工作区受限模式（推荐 · 默认）** | 允许在授权工作区内正常读写文件、Git 与开发命令；遇到高危命令弹窗要求人工确认 | 日常全流程研发 |
| **完全访问模式** | 放行常规及多数运维命令，仅对极端破坏性命令弹窗拦截 | 熟悉环境的高阶自动化操作 |

- **高危命令自动拦截清单**：`rm -rf`、`Remove-Item -Recurse -Force`、`rmdir /s`、`format`、`diskpart`、`curl/irm ... | sh/iex`、`git push --force`、`git reset --hard`、关机/注册表修改等。
- 触发审批时系统会弹出原生确认对话框，展示工作目录、命中的风险原因与完整命令，由你点击 **「拒绝执行」** 或 **「确认放行」**，所有判定都会记入下方审计日志。

---

## 七、脱敏诊断包、日志与版本更新

### 1. 一键导出脱敏诊断包（`.zip`）
- **触发位置**：托盘右键 → **「导出脱敏诊断包」**、顶栏菜单 **「服务与诊断」**、或 **「桌面插件与环境 → 诊断与日志」**。
- **自动脱敏**：所有日志和环境报告在写入与打包时都会自动隐藏 `sk-...`、`ghp_...`、`Bearer/Basic Token`、`Cookie`、`Authorization`、URL 账号密码和敏感 query 参数，放心发给研发排障。
- 导出后会自动在 Windows 资源管理器中选中该 `.zip` 文件，并自动只保留最新 3 份。

### 2. 版本更新
- 在 **「桌面插件与环境 → 版本更新」** 或托盘右键点 **「检查应用更新」**，自动对比 GitHub Releases 最新版本；支持开启/关闭启动后自动静默检查。

---

## 八、命令行 CLI 速查表

在 PowerShell 进入 `desktop` 目录后，可直接通过 CLI 管理桌面端：

```powershell
cd "d:\studying\python\Argus AI\desktop"

# 查看 / 创建 / 切换 / 删除 Profile
npm run cli -- profiles list
npm run cli -- profiles create work --clone desktop
npm run cli -- profiles select work
npm run cli -- profiles delete work

# 查看 / 安装 / 启停 / 卸载插件
npm run cli -- plugins list
npm run cli -- plugins install "D:\my-argus-plugin"            # Link 模式（推荐）
npm run cli -- plugins install "D:\my-argus-plugin" --copy     # 复制模式
npm run cli -- plugins install "D:\plugin-bundle.zip"          # ZIP 模式
npm run cli -- plugins disable argus-skill-evolution
npm run cli -- plugins enable argus-skill-evolution
npm run cli -- plugins uninstall my-hello-plugin

# 查看 / 切换沙箱权限预设
npm run cli -- sandbox get
npm run cli -- sandbox set read-only
npm run cli -- sandbox set workspace-write

# 命令行一键导出脱敏诊断包
npm run cli -- diagnostics export
```

---

## 九、数据存在哪里 & 常见问题排查

### 本机数据目录
所有用户数据默认保存在：`%APPDATA%\argus-ai-desktop\`（可在桌面插件中心一键打开）：
- `config.json`：运行模式、窗口位置、沙箱预设、随机生成的本地 JWT 密钥
- `profiles\<name>\data\argus.db`：该 Profile 独立的 SQLite 数据库（定期备份此文件即可备份全部本地数据）
- `profiles\<name>\plugins\`：该 Profile 托管安装的插件
- `logs\argus-desktop-YYYY-MM-DD.log`：按天轮转且自动脱敏的运行日志
- `diagnostics\diagnostics-*.zip`：导出的脱敏诊断包

### 常见问题
1. **双击 `Argus-AI-Desktop.exe` 半天没弹窗？**
   - 便携版单文件每次启动要先解压 92MB，大约需要 **15~20 秒**。日常请直接双击免解压的 `desktop\dist\win-unpacked\Argus AI.exe`（1~2 秒秒开）。
2. **提示找不到 Python 环境？**
   - 桌面端会优先自动查找项目根目录的 `.venv\Scripts\python.exe`，其次查找系统 Python。如果你把 `.exe` 单独拷到没有 `.venv` 的新电脑上，要么在启动页切到「连接团队服务器」，要么在目标机器安装 `backend/requirements.txt` 中的 Python 依赖。
3. **关闭窗口后想在后台托盘继续跑？**
   - 点顶部栏右侧桌面状态按钮 → 勾选 **「关闭主窗口时最小化到系统托盘」** → 保存并应用；彻底退出时在右下角托盘图标右键点 **「完全退出 Argus AI」**。
4. **界面渲染异常或遇到显卡驱动黑屏？**
   - 桌面端已内置 React 顶层防白屏错误边界与 GPU 连续崩溃自动降级软件渲染机制；你也可以手动编辑 `%APPDATA%\argus-ai-desktop\config.json`，将 `"disableHardwareAcceleration": true` 后重启。
