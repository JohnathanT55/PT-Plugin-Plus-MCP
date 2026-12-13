# PT-Plugin-Plus MCP

PT-Plugin-Plus MCP 是 PT-Plugin-Plus（PTPP）的可选本机助手服务。

它负责两件事：

- 让 PTPP 的 AI 助手使用 OpenAI-compatible API；
- 让经过授权的 MCP 客户端查询 PTPP 已公开的业务能力。

PTPP 本身仍然是浏览器扩展。MCP 服务不读取浏览器配置文件、不操作 Chrome 调试端口，也不会代替 PTPP 保存站点 Cookie、下载器密码或备份凭据。关闭这个服务后，PTPP 仍可作为普通扩展使用。

## 适合谁

如果你只使用 PTPP 的搜索、下载和站点工具栏，不需要安装本项目。

如果你希望在 PTPP 中使用 AI 助手，或者希望让兼容 MCP 的桌面客户端查询 PTPP 数据，再安装本服务即可。

## Windows 桌面版

适配 PTPP 2.2.0、Windows x64。在 [GitHub Releases](https://github.com/JohnathanT55/PT-Plugin-Plus-MCP/releases) 选择一种方式。两种包都包含 Node.js，无需另装开发环境。下载后可用 PowerShell 的 `Get-FileHash` 与同名 `.sha256` 核对。

- **EXE 安装版**。运行 `-setup.exe`，默认安装到当前用户的 `%LOCALAPPDATA%\Programs\PTPP-MCP`。从开始菜单打开 PTPP-MCP，可选创建桌面快捷方式。
- **ZIP 绿色版**。完整解压到独立目录，保留 `app`、`runtime` 和 `web`。双击 `PTPP-MCP.exe`。

**已有命令行配对时，请在第一次打开桌面版前导入。** 先停止自己启动的旧服务，安装向导结束时保持「运行」未勾选。在安装或解压目录运行以下命令，将示例路径替换为旧配置文件。

```powershell
.\PTPP-MCP.exe --import-env "D:\PT-Plugin-Plus-MCP\.env"
```

导入仅在桌面配置尚未创建时执行，读取配对令牌、端口和四个模型字段，保留原文件。端口范围为 1024 到 65535，超时为 1 到 60 秒，模型地址须为无查询参数和账号信息的 HTTP 或 HTTPS 地址。导入失败时请检查这些字段，退出托盘后重试。已有配置不会被覆盖。

### 第一次配对

1. 新用户双击 `PTPP-MCP.exe`。程序在系统托盘运行，默认浏览器打开本机管理页。重复启动会打开同一实例的管理页。
2. 在「概览 → 配对浏览器」分别复制服务地址和配对令牌，在每个 PTPP 配置的「常规设置 → AI 助手」中启用并填写。点击「测试连接」会保存设置。旧配置导入成功后，原有扩展应自动重连。
3. 在概览核对浏览器、版本、能力数与活动时间。超过 65 秒没有扩展活动的会话显示待确认，服务在 10 分钟无活动后将其过期。持续停用某个浏览器请关闭该扩展的连接开关。
4. 按需在「设置」填写模型。保存时运行中的桥会重启，修改端口后还需更新每个扩展。留空密钥沿用现有值，更换模型地址需重新输入或清除密钥。只有点击「测试模型」才会发出固定短请求，可能产生费用。该测试不附带浏览器数据和工具。

### 日常使用

- 关闭网页后桥仍在运行。双击托盘图标重新打开页面，或右键选择启动、停止、重启、退出。停止服务仍可打开管理页。自启默认关闭，可在托盘菜单选择登录 Windows 时启动。服务意外退出会有限重试，端口被占用不会接管已有进程。
- 管理页使用单独的本机临时端口。打开链接单次有效，60 秒后失效。已打开标签页的管理授权最多保留 8 小时。请从托盘重新进入，勿转发或收藏启动链接。配对令牌仅在主动复制时读出，请注意系统剪贴板历史。
- 桌面配置由 Windows 当前用户的 DPAPI 加密，位于 `%LOCALAPPDATA%\PTPP-MCP\settings.dat`。安装版和绿色版共用这份配置。切换版本或目录前，关闭原版的登录自启并退出托盘和使用随包运行时的客户端，之后按新位置更新自启和客户端路径。
- 升级前先退出托盘和客户端。安装版运行新版安装程序即可覆盖升级，在 Windows「已安装的应用」中卸载。绿色版解压到新目录，移除旧版时只删除原程序目录。卸载保留独立配置，手动删除配置会丢失配对及模型设置。
- 诊断下载仅含版本、运行状态、内存和浏览器连接摘要。业务日志和确认操作仍在 PTPP 扩展内查看。

### 接入外部 MCP 客户端

先启动桌面版，再按实际安装或解压位置填写客户端的 stdio 配置。每个客户端单独运行适配器，共用一个本机桥。多连接时先用 `ptpp_sessions` 查询并显式指定 `sessionId`。修改端口后重启对应客户端。

```json
{
  "mcpServers": {
    "ptpp": {
      "command": "D:\\PTPP-MCP\\runtime\\node.exe",
      "args": ["D:\\PTPP-MCP\\app\\connect.js"]
    }
  }
}
```

### 从源码构建桌面版

使用 Windows x64、官方 Node.js 24 x64 发行包、pnpm 11 和 Visual Studio 2022 C++ 桌面生成工具（含 Windows SDK）。先退出该输出目录中的托盘。构建会重建 `dist/windows-x64`，请勿将个人文件放在输出目录。

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm package:desktop
pnpm test:desktop
```

`dist` 中生成免安装程序目录、ZIP 和 SHA-256。桌面测试使用临时配置和本地模拟模型。

制作安装版时另需 [Inno Setup 7](https://jrsoftware.org/inno-setup/downloads) 和 PowerShell 7。将 `ISCC.exe` 所在目录加入 PATH，或将环境变量 `ISCC` 设为编译器完整路径。运行 `pnpm package:installer` 从校验通过的 ZIP 生成安装 EXE 和对应的 SHA-256。

在没有安装版的 Windows 测试账户中运行 `pnpm test:installer`。该测试会在临时目录执行安装和覆盖修复，验证当前用户的开始菜单与卸载注册，然后卸载。完整结果见 [Windows 发布验收](docs/WINDOWS_STABILITY_v1.0.0.md)。

## 命令行版（独立运行）

### 1. 准备环境

安装 Node.js 22 或更高版本以及 pnpm（建议通过 `corepack enable` 启用，或与当前工作区一致的 pnpm 11+），并确认 PowerShell 中可以运行：

```powershell
node --version
pnpm --version
```

然后在本仓库目录执行：

```powershell
pnpm install
Copy-Item .env.example .env
```

### 2. 编辑 `.env`

打开 `.env`，至少填写以下项目：

```text
PTPP_MCP_BRIDGE_TOKEN=请替换为随机长字符串
PTPP_MCP_AI_ENDPOINT=https://你的模型服务/v1
PTPP_MCP_AI_MODEL=你的模型名称
PTPP_MCP_AI_API_KEY=你的模型服务密钥
```

`PTPP_MCP_BRIDGE_TOKEN` 是 PTPP 与本服务之间的本地连接令牌，不是模型服务的 API Key。端口默认使用 `19799`；如果你修改了 `PTPP_MCP_BRIDGE_PORT`，稍后也要在 PTPP 的 AI 助手设置中填写相同端口。

不要把 `.env` 发给别人，也不要提交到 Git。仓库已经将它加入忽略列表。

### 3. 启动服务

在项目目录中使用后台启动脚本，或直接运行 `pnpm start`。不要与桌面版占用相同端口。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-bridge.ps1
```

脚本会在后台启动服务，日志保存在本地 `logs/` 目录。需要在当前窗口查看输出时，也可以运行：

```powershell
pnpm start
```

### 4. 在 PTPP 中连接

1. 打开 PTPP 的“常规设置 → AI 助手”。
2. 打开 MCP AI 助手开关。
3. 填写本机地址，例如 `http://127.0.0.1:19799`。
4. 填入与 `.env` 完全相同的 bridge token。
5. 点击“测试连接”，保存设置并确认连接状态。

连接成功后，PTPP 页面右下角会出现 AI 助手入口。没有连接成功时，入口会自动隐藏；这不会影响 PTPP 的其他功能。

## 能做什么

AI 助手可以在 PTPP 已开放的范围内：

- 查看站点列表和用户数据摘要；
- 分析等级要求和当前差额；
- 查看下载器状态；
- 按明确请求发起搜索并把结果展示到 PTPP；同名影片可先选择候选。
- 查询受限的影片/剧集推荐，并可在确认候选后继续搜索；
- 按需暂停、继续、取消或重试当前对话中的搜索，也可以预览所选结果的下载目标。预览不会下载。
- 查看签到状态。签到操作仍由扩展管理。
- 查看备份服务和历史摘要；
- 根据当前页面给出搜索、筛选或数据分析建议。

删除备份、恢复备份和实际推送下载不会交给 AI 自动执行。所有业务能力都由 PTPP 显式注册，未注册的能力不会被调用。

## 安全说明

- 服务只监听本机回环地址，不接受局域网或公网连接。
- 模型 API Key 由桌面版加密存储，命令行版从本机环境或 `.env` 读取。它不会进入 PTPP 配置、备份或 Chrome Sync。
- PTPP 和 MCP 都会过滤 Cookie、密码、认证头、下载器凭据和完整下载链接。
- 页面上下文和对话只按当前请求发送给 MCP；上游模型是否保存请求由模型服务自己的隐私政策决定。
- 请为 bridge token 使用随机值，并不要把日志、`.env` 或真实备份上传到公共位置。

## 常见问题

### PTPP 显示“连接失败”

确认后台服务仍在运行，并检查 PTPP 中的地址、端口和 token 是否与 `.env` 完全一致。修改 `.env` 后需要重新启动服务。

### 服务启动后马上退出

命令行版在当前窗口运行 `pnpm start` 查看错误。请检查是否设置了 `PTPP_MCP_BRIDGE_TOKEN`、端口是否被占用。单独使用 MCP 工具可以不配置模型。

### AI 没有回答或回答超时

先用模型服务自己的接口确认 endpoint 和 API Key 有效，再检查模型名称是否正确。长回答可能需要更长的模型服务超时时间；默认限制会避免服务无限等待。

### 如何停止后台服务

结束对应的 Node 进程即可。日志文件只用于本机排查，删除日志不会影响 PTPP 数据。

## 项目关系

本项目是 PTPP 的独立可选组件，不是浏览器插件。PTPP 项目主页：<https://github.com/JohnathanT55/PT-Plugin-Plus>。

更多说明见 [`docs/PRODUCT_OVERVIEW.md`](./docs/PRODUCT_OVERVIEW.md) 和 [GitHub Wiki](https://github.com/JohnathanT55/PT-Plugin-Plus-MCP/wiki)。需要 stdio 的高级接入方式请参阅 [配置模型与令牌](https://github.com/JohnathanT55/PT-Plugin-Plus-MCP/wiki/CONFIGURATION)。

## 版本兼容矩阵与发布

本仓库独立发布 Windows x64 安装 EXE、绿色 ZIP 和两份 SHA-256 校验文件。兼容关系如下。

| PTPP | PT-Plugin-Plus-MCP | 状态 |
|---|---|---|
| `2.2.0-rc1` | `1.0.0-rc1` | RC 联调 |
| `2.2.0` | `1.0.0` | 正式兼容组合 |

- 浏览器支持口径：PTPP 官方发布目标为 Chrome Manifest V3；Edge 属于 Tier 2（社区可用），已验证与本服务的独立 session 路由与重载替换。
- 默认端口：`19799`（仅监听 `127.0.0.1`），通过 `.env` 中的 `PTPP_MCP_BRIDGE_TOKEN` 鉴权；使用 `pnpm start` 或 `scripts/start-bridge.ps1` 启动。

## License

[MIT](./LICENSE)
