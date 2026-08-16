# dsh-per-turn-stats

**DSH (DeepSeek Harness) 插件**：在每条 assistant 消息下方显示 token 用量统计行，类似 pi TUI 的 `145 in · 400 out · 226,176 cache R · $0.000`。

```
你发: 帮我看看代码
回复: ...
     113 in · 84 out · 15.1K cache R · $0.0001   ← 消息下方的统计行
```

## 功能

- **每条回复一行统计**：输入 / 输出 / 缓存读取（/ 缓存写入）token
- **可选成本估算**：按 pricing 配置计算（`$0.0001` 风格）
- **历史消息也显示**：从持久化会话日志读取，旧消息同样有统计
- **不阻塞 dsh**：异步 zstd 解压 + 内存缓存（命中 <0.2s）
- **不碰 dsh 核心**：只挂 `conversation.chat.assistant-actions` slot + 只读会话日志

## 安装

```bash
dsh plugin --profile web add "link:<本包路径>"
# 或 npm 发布后:
dsh plugin --profile web add dsh-per-turn-stats
# 重启 dsh
```

## 配置

```yaml
# cordis.patch.yml
- insert:
    - id: per-turn-stats
      name: 'dsh-per-turn-stats'
      config:
        enabled: true
        pricing:              # 可选；启用后显示 $ 成本
          input: 0.14         # per 1M tokens
          output: 0.28
          cacheRead: 0.0028
```

> ⚠️ pricing 是**估算**（deepseek 官方 API 价，来自 pi-ai catalog）。opencode go 套餐是**订阅制**（不按 token 计费），$ 数字仅作"若按 API 价价值多少"的参考。

## 原理

```
Host: assistant/message → 消息持久化到 session.jsonl.zstd
      请求 /api/per-turn-stats/message/<messageId>
      → 异步解压最近会话日志 → 找到该消息的 usage → 返回统计行

Client: conversation.chat.assistant-actions slot
      → fetch 上面的 API → 渲染 "113 in · 84 out · 15.1K cache R · $0.0001"
```

### 关键技术决策

| 决策 | 原因 |
|------|------|
| **读日志而非实时事件** | assistant/message 事件的 host 运行时名与持久化类型可能不同；读日志 100% 可靠且历史消息也能显示 |
| **异步 execFile 而非 spawnSync** | spawnSync 在 HTTP handler 里同步解压 30MB 日志会阻塞整个 dsh 进程（曾导致消息发不出） |
| **zstd 绝对路径** | dsh 进程环境 PATH 可能不含 zstd；用 `C:\msys64\ucrt64\bin\zstd.exe` |
| **串行 + 缓存** | 30 会话并行扫描有并发 bug；串行最近优先 + 内存缓存（首次 3.7s，命中 0.2s） |
| **prefix 路由不带尾斜杠** | webServer 匹配逻辑 `startsWith(prefix + '/')`，带尾斜杠永远匹配不到 |

## 踩坑记录

1. **client 插件会导致前端假死**——若 client 端 slot 注册失败或组件抛错，整个 web UI 卡死（消息发不出）。本插件 client 端极简（只 fetch + div），且 Host 路由失败时静默隐藏
2. **webServer 路由**：`kind: 'exact'` 精确匹配（无参数）；`kind: 'prefix'` 前缀匹配（**不带尾斜杠**），剩余路径从 `req.url` 解析
3. **inject 必须声明**：`export const inject = ['webServer']`——不声明则 `ctx.get('webServer')` 拿不到
4. **client 格式**：`window.__ModuleLoader__.load({id, factory: (require) => {...}})`，内部 `require('react')`（不是 ESM export）

## 平台

- Windows / Linux / macOS（zstd 需在 PATH，或设 `PER_TURN_ZSTD` 环境变量指定路径）

## License

MIT

> 发布于 GitHub: [yinxiaoge2025/dsh-per-turn-stats](https://github.com/yinxiaoge2025/dsh-per-turn-stats)
