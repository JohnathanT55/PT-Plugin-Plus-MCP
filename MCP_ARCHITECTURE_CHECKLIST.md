# PT-Plugin-Plus MCP 架构清单

## 目标定义

- [x] 明确目标是让 PTPP 的业务能力、按钮动作和输入字段可被 MCP 工具调用。
- [x] 明确 MCP 不是 Chrome Extension CDP 或 computer-use 的封装。
- [x] 明确 MCP 关闭后 PTPP 必须保持现有行为。
- [x] 移除错误的浏览器调试端点测试实现。

## PTPP 内部工具层

- [x] 在主插件中建立 capability registry。
- [x] 为已注册业务定义稳定的 capability、输入和 action 标识，不依赖 DOM 坐标；未覆盖页面仍列在 PTPP 的覆盖清单中。
- [ ] 让按钮和表单先调用共享 command/service，再由 MCP 调用同一 command/service。（注：主线核心页面与 `refactor` 已完成主要业务 commandBus 收口，仅剩长尾页面/即时偏好项待后续迭代。）
- [x] 为站点、搜索、用户数据、签到、下载器、收藏、辅种、备份建立当前范围内的工具分组。
- [x] 提供 capability discovery：工具名称、参数、返回值、权限等级和当前可用状态。
- [x] 当前 capability 复用 PTPP 已有站点和下载器消息入口，不复制站点和下载器业务逻辑；完整 UI command/service 收口仍待后续批次。

## 内置 AI

- [x] 内置 AI 通过当前 bridge session 使用 PTPP 工具，不依赖浏览器调试插件。
- [x] 支持有限轮次的 OpenAI-compatible tool calling。
- [x] 对不支持 tool calling 的模型提供只读数据 fallback，不假称搜索已执行。
- [x] 限制每次对话的工具调用轮数、结果字节数和最大工具数量。
- [x] 搜索、用户数据分析和解释类操作按用户意图开放；搜索启动仅在用户明确要求时提供。
- [x] 仅读工具进入 AI allowlist；刷新、签到执行、推送、删除、恢复和配置修改不向 AI 暴露。
- [x] action/ptpp_call 的确认级操作首调会转发到 PTPP，由扩展生成 confirmationId/差异；后续调用只原样转发用户提供的一次性令牌，MCP 不伪造审批。
- [x] 对服务端 `finish_reason=length` 执行一次有界续写，并过滤内部 `<COMPLETE>` 标记；不会因句末标点跳过可能缺失的回答尾部。

## 外部 MCP 连接

- [x] 评估 Native Messaging 作为正式桥接方式（已决议：PTPP `3444b7e4` 移除遗留 NativeBridge stub，v1.0.0 正式采用本机回环 HTTP bridge，暂不引入 Native Messaging）。
- [x] 经过随机令牌认证的 localhost HTTP bridge 已作为第一阶段开发桥接方式实现。
- [x] capability session 的 open/poll/request/response/close 通道已实现，并限制为已注册能力。
- [x] 明确扩展无法自行提供标准 stdio MCP 服务（已在 [`docs/PRODUCT_OVERVIEW.md`](./docs/PRODUCT_OVERVIEW.md) 及 README 明确）。
- [x] 外部桥接关闭或不可用时，不影响 PTPP 正常启动。
- [x] 标准 MCP stdio 适配器提供 session discovery、capability discovery 和受控通用调用。
- [x] 多个 PTPP profile 同时连接时要求显式 `sessionId`，不会跨 profile 广播调用。
- [x] MCP tool 请求复用 bridge capability session，不直接访问浏览器、DOM、CDP 或 computer-use。

## 本轮业务能力验收

- [x] 标准 `ptpp_query`、`ptpp_action` 与兼容 `ptpp_call` 复用 PTPP capability registry，并按 descriptor.kind 做路由。
- [x] 多会话必须显式选择 session；只读投影和分页能力通过 PTPP bridge 返回，敏感 URL、磁链、路径和凭据不跨边界。
- [x] confirmation-required action 的首次 proposal 可到达 PTPP 生成 confirmationId；MCP 仅透传后续用户令牌。
- [x] PTPP 搜索运行态使用搜索代际保护，外部 MCP 的异步页面交接不会让旧搜索覆盖新搜索结果。

## 安全和隐私

- [x] 默认关闭外部 MCP 桥接。
- [x] Cookie、密码、API Key、WebDAV 凭据永不进入 AI 请求上下文或工具返回值。
- [x] 已注册写操作使用 allowlist 和 PTPP 签发的一次性确认令牌；扩展侧 operation journal 保存脱敏结果摘要、去重关系及中断后的 `unknown` 状态。
- [ ] 尚未把所有页面表单、恢复/清理、站点/下载器配置和内容页动作纳入同一审计/确认闭环。（注：核心写操作与确认链路已闭环，剩余直接写 store 的长尾即时偏好留待后续全量审计批次。）
- [x] MCP adapter 不为确认级操作伪造确认令牌；此类操作要求 PTPP 拥有者确认流程。
- [x] 已注册写操作要求二次确认；删除、批量下载提交和下载历史重试已完成确认接入。备份恢复/清理已在真实 Chrome/MCP 中完成 config-only 恢复与批量清理写入验收，并保留对应审计记录。
- [x] 站点搜索和签到设置限流，并保留 `needs_manual` 状态（PTPP `1889553c` 已接入 `siteRateLimiter` 与串行去重门禁）。

## 只读回归工具

- [x] 按下载器、备份分项记录实际尝试与通过次数。两个下载器与一台备份服务共计 7 项，跳过不计入已执行。备份文件清单与清理预览缺失必要字段时判失败。

- [x] 只读 runner 严格校验连接业务状态、页面可用性与必要返回形状：已注册能力请求错误判定为 FAIL，未打开页面记录为 SKIP。
- [x] 逐个检查已配置下载器；`--skip-remote` 仅跳过远程网络操作，仍保留本地配置、备份清单和历史读取。
- [x] 默认测试包含 loopback fake bridge 场景，覆盖失败状态、能力错误、无备份配置和远程跳过；真实回归已通过，但不代表写操作的全量验收。

## AI/前十案例真实回归（2026-12-06）

- [x] 新 OpenAI-compatible endpoint 已在 bridge 重启后生效；真实 `assistant.test` 返回短回答。
- [x] 同一真实 Chrome session 连续完成两轮独立搜索与结果展示；任务引用由 bridge 本地绑定，模型输出不包含 job、request、result 或 presentation 内部标识。
- [x] 长站点表格回答完成真实模型请求；有界续写协议和 `<COMPLETE>` 过滤由自动测试覆盖，真实响应未泄露内部引用。
- [x] 设置修改草案真实生成并进入 pending，随后取消，pending 清零且没有写入设置。
- [x] 真实浏览器浮窗回归完成：长回答渲染与滚动、确认卡取消/确认/恢复均通过；续写不再重复表头，模型可见的毫秒时间戳改为 ISO 日期。

## Windows 1.0.0 发布验收

- [x] Win32 托盘、浏览器管理页、原有环境导入、当前用户加密设置与外部 stdio 复用通过。管理页通过一次真实短模型请求。
- [x] EXE 和 ZIP 共用 30 个程序文件。独立构建、配置迁移、移动目录与运行时占用保护通过。
- [x] 当前用户安装、开始菜单、模拟旧版升级、同版修复和系统卸载通过。卸载时保留用户添加的文件。
- [x] 实际 Chrome 与 Edge 分端只读查询、同一 Chrome 两份独立配置、后台断线恢复和 55 项含模拟远程服务的隔离只读回归通过。
- [x] 受控工作进程连续退出、手动停服、重复启动、端口冲突、写入失败恢复和并发压力测试通过。
- [x] Windows 登录后托盘自动启动，Chrome 和 Edge 均在桥进程启动后 22 秒内恢复连接。实测环境和开发扩展自重载限制见 [Windows 发布验收](docs/WINDOWS_STABILITY_v1.0.0.md)。
