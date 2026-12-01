# 单发探针结果（破坏性 / 一次性端点）

| 端点 | 方法 | 响应码 | 耗时(ms) | 结果 | 说明 |
|---|---|---|---|---|---|
| supplemental_cloudflare_login_stub | POST | 200 | 529.4 | 通过 | 用配置指定的无害短命二进制替代 cloudflared，仅验证登录路由不触发真实授权 |
| supplemental_dispatch_test_wrong_tool_type | POST | 400 | 186.1 | 通过 | 已知 openaiCompat 工具在 gateway 类型校验处拒绝，不发起网络请求 |
| supplemental_events_hello | GET | 200 | 27.4 | 通过 | 仅验证 SSE 握手与 hello 首帧，读两行后立即关闭，不构成长连接负载 |
| supplemental_jenkins_token_clear | POST | 200 | 23.8 | 通过 | 仅清理隔离库中的 Jenkins 令牌配置 |
| supplemental_push_test_no_subscriptions | POST | 400 | 3.1 | 通过 | 隔离种子无推送订阅，sendTest 在投递前拒绝，不向真实设备发消息 |
| supplemental_test_budget_preserve | PUT | 200 | 16.9 | 通过 | 读取当前预算后原值写回（隔离库） |
| supplemental_test_rbac_preserve | PUT | 200 | 2.9 | 通过 | 读取当前 RBAC 开关后原值写回（隔离库） |
| supplemental_tunnel_reset_token_clear | POST | 200 | 16.6 | 通过 | 生成令牌后立即清空，结果不记录明文令牌 |
| supplemental_tunnel_start_guard | POST | 400 | 2.0 | 通过 | 先在隔离库清空访问令牌，验证无令牌启动被 400 闸门拒绝（不启动隧道） |
| supplemental_tunnel_stop_stopped | POST | 200 | 2.6 | 通过 | 对未运行隧道执行停止，验证幂等路由且不启动进程 |
| supplemental_update_check_auto | POST | 200 | 1697.6 | 通过 | 自动静默更新检查；只读外部版本信息，失败按产品设计降级为 200 skipped |
