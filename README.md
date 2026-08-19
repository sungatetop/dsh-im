# dsh-im

DeepSeek Harness 统一 IM 渠道插件：把 dsh agent 暴露到飞书 / 企业微信 / 微信 / QQ / 钉钉等 IM 平台，提供**会话路由、输出回传、远程审批、主动推送**与**统一适配器 SDK**。

```
IM 用户 → 渠道适配器 → dsh-im 路由层 → dsh agent 会话 → 输出回传 → 渠道适配器 → IM 用户
```

## 特性

- **多渠道统一接入**：飞书 / 企业微信 / 微信 / QQ(QQ 机器人) / 钉钉，外加 `mock` 测试渠道。
- **会话路由**：每个 `channel + peerId` 唯一对应一个 agent 会话（session id 形如 `ch-<channel>-<peerId>`），自动创建、复用、空闲回收。
- **输出回传**：聚合 agent 的流式输出，在回合结束时回传 IM。
- **远程审批**：对接 dsh 的 `approval/request` 事件，把审批请求推送到 IM，用户在聊天里回复「批准 / 拒绝」即可远程决策。
- **主动推送**：注册 `im_push` 模型工具，并对外提供 `dsh-im` 服务（`push` / `task`），供其他插件、定时任务驱动。
- **统一适配器 SDK**：任何 IM 平台只要实现一个 `ChannelAdapter` 契约即可接入。
- **Web 设置入口**：在 dsh web 设置页注入「IM 渠道」菜单项，展示各渠道启停状态。

## 前置条件

- 一个可运行的 DeepSeek Harness profile（建议 `dsh web`，以获得 Web 设置入口；headless 环境亦可运行，仅跳过 Web 注入）。
- 各 IM 平台的应用凭证（见各渠道配置）。

## 安装

### 方式 A：tarball（推荐）

```sh
dsh plugin --profile web add ./dsh-im-0.1.0.tgz
```

### 方式 B：本地目录

```sh
dsh plugin --profile web add <本目录绝对路径>
```

安装后验证配置层生效（无需启动）：

```sh
dsh --profile web --dump-config
```

重启 `dsh web` 即生效。插件加载时会打印：

```
[dsh-im] loaded（已注册渠道: mock）
[dsh-im] Web 设置「IM」菜单项已注入
```

## 配置

在 profile 的 `cordis.patch.yml`（或 home 级 `$DSH_HOME/cordis.patch.yml`）覆盖。插件默认 `disabled: true`，启用并填写所需渠道：

```yaml
- id: dsh-im
  name: dsh-im
  disabled: false
  config:
    agent:
      # cwd: /path/to/workspace   # agent 会话工作目录（默认 dsh 的 cwd）
      # provider: deepseek        # 覆盖模型提供方
      # model: deepseek-chat      # 覆盖模型
      # maxTokens: 4096           # 每次请求最大输出 token
      idleTimeoutMs: 1800000      # 空闲会话回收（毫秒，0=不回收，默认 30min）
      taskTimeoutMs: 300000       # 主动任务超时（毫秒，默认 5min）
    approval:
      timeoutMs: 300000           # 远程审批超时（毫秒），超时按拒绝处理（默认 5min）
    http:
      host: 0.0.0.0               # HTTP 回调服务器绑定地址
      port: 8080                  # HTTP 回调服务器端口
    whitelist: {}                 # 按渠道的用户白名单，如 { feishu: ["ou_xxx"] }；空=所有人
    adapters:
      mock:
        enabled: true
        port: 19090               # 0=随机
```

> 注意：patch 覆盖是**整行替换 config**，覆盖时需重述所有键。

### 各渠道配置

每个渠道都有 `enabled` 开关；未启用则忽略其余字段。

**飞书（feishu）** — 自建应用，开启机器人能力，订阅 `im.message.receive_v1` 事件并授权 `im:message` 权限：

```yaml
adapters:
  feishu:
    enabled: true
    appId: cli_xxx
    appSecret: xxx
    mode: websocket        # websocket（默认，免公网）| webhook
    webhookPath: /feishu   # mode=webhook 时的回调路径
    verificationToken: xxx # mode=webhook 时的验证 token
```

**企业微信（wecom）** — 回调模式（需公网可达的 HTTP 地址），自实现 WXBizMsgCrypt 加解密：

```yaml
adapters:
  wecom:
    enabled: true
    corpId: ww_xxx
    corpSecret: xxx
    agentId: '1000002'
    token: xxx             # 回调 Token
    encodingAESKey: xxx    # 回调 EncodingAESKey
    path: /wecom           # 回调路径（须与企微后台一致）
```

**微信（weixin）** — 简化适配器：HTTP 入站入口 + 外部桥接出站回调：

```yaml
adapters:
  weixin:
    enabled: true
    path: /weixin
    botId: default
    # outbound: 外部桥接出站回调函数（可选，配置为可序列化的占位符）
```

**QQ（qqbot）** — QQ 开放平台机器人，WebSocket 网关 + 心跳：

```yaml
adapters:
  qqbot:
    enabled: true
    appId: '102000000'
    appSecret: xxx
```

**钉钉（dingtalk）** — Stream 模式（WebSocket 长连接，无需公网 URL）：

```yaml
adapters:
  dingtalk:
    enabled: true
    appKey: dingxxx
    appSecret: xxx
```

**mock（测试）** — 本地 HTTP 注入渠道，用于联调：

```yaml
adapters:
  mock:
    enabled: true
    port: 19090            # 0=随机；HTTP 服务器上挂 /mock 与 /mock/sent
```

## 提供的工具与服务

### 模型工具

| 工具 | 作用 |
|---|---|
| `im_push` | 向已配置渠道的指定对端主动推送一条文本消息 |

### dsh-im 服务

插件通过 `ctx.provide('dsh-im', ...)` 对外提供服务，供其他插件 / 定时任务调用：

| 方法 | 作用 |
|---|---|
| `push(channel, peerId, text)` | 向任意已注册渠道的对端推送文本 |
| `task(channel, peerId, prompt)` | 唤醒该对端 agent 会话执行 prompt，并把最终回复回传 IM（返回回复文本） |
| `resolveChannel(channel)` | 按渠道名取适配器 |
| `resolveSession(sessionId)` | 反向解析会话 id 属于哪个渠道 / 对端 |
| `registerChannel(adapter)` | 注册自定义渠道适配器 |
| `listChannels()` | 列出已注册渠道名 |

## 统一适配器 SDK

任何 IM 平台实现下面的 `ChannelAdapter` 契约即可接入，无需改动路由层：

```js
// 入站消息
const msg = {
  channel: 'feishu',   // 渠道名
  peerId: 'ou_xxx',    // 会话对端标识（同 channel 下唯一决定一个 agent 会话）
  text: '你好',        // 文本内容（已去除 @机器人 前缀）
  senderId: 'ou_xxx',  // 可选，发送者标识（白名单用）
};

// 适配器对象
const adapter = {
  name: 'feishu',
  onMessage(msg) {},                 // 路由层注入的回调：收到平台消息时调用
  async send(peerId, text) { return 'ok'; },  // 必须实现，返回 'ok' | 'dropped'
  async start() {},                  // 可选
  async stop() {},                   // 可选
  matchSessionId(sessionId) {},      // 可选，默认按 ch-<channel>- 前缀
};

// 在插件 apply 中注册
ctx.provide('dsh-im').registerChannel(adapter);
// 或直接调用路由层
router.registerChannel(adapter);
```

契约类型定义见 `lib/sdk/types.js`。设计上对齐 dsh 官方「Service Definition / Provider / Consumer」分层：本 SDK 只定义契约、不依赖任何具体平台 SDK。

## 开发与测试

```sh
pnpm install                                  # 安装 schemastery 及 peer 依赖
npm test                                      # 运行 router 单元测试（node:test）
```

冒烟测试（本地 mock 渠道，无需真实 IM 凭证）：

```sh
dsh --profile imtest --patch ./smoke.overlay.yml
```

启动后可用 `mock` 渠道联调：

```sh
# 注入一条消息（等价于 IM 用户发消息给机器人）
curl -X POST http://127.0.0.1:18080/mock \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"test-user","text":"你好 dsh-im"}'
# 查看适配器出站记录
curl http://127.0.0.1:18080/mock/sent
```

> `imtest` 为独立测试 profile，不占用正式的 `web` profile。

## 目录结构

```
dsh-im/
├── package.json            # dsh.bundle 声明 + 依赖
├── cordis.patch.yml        # 插入插件行（默认 disabled）
├── smoke.overlay.yml       # 冒烟测试 overlay（mock 渠道）
├── index.js                # 插件入口（Config / apply / im_push 工具 / Web 注入）
├── lib/
│   ├── router.js           # ImRouter：会话路由、输出回传、远程审批、push/task
│   ├── server.js           # ImHttpServer：webhook / 回调 / mock HTTP 服务器
│   ├── channels/           # 各渠道适配器
│   │   ├── feishu.js
│   │   ├── wecom.js
│   │   ├── weixin.js
│   │   ├── qqbot.js
│   │   ├── dingtalk.js
│   │   └── mock.js
│   ├── sdk/
│   │   └── types.js        # ChannelAdapter / InboundMessage / PushService 契约
│   └── client.js           # 浏览器端插件：注册「IM 渠道」设置菜单（settings.section slot）
└── test/
    └── router.test.js      # 单元测试（8 例）
```

## Web 设置入口

dsh-im 通过 **dsh web 客户端插件机制**（`dsh.client.platform: "web"` + `exports["./client"]`）注入设置页菜单，而非 DOM 注入。插件在浏览器端注册 `settings.section` slot，在设置页左侧导航新增「IM 渠道」菜单项，右侧面板展示各渠道状态与配置指引。这是 dsh 官方支持的扩展方式，与 React 渲染树兼容。

## 兼容性

- 各渠道适配器仅依赖 Node 22 内置能力（`fetch` / `WebSocket` / `node:crypto`），无需额外平台 SDK。
- 插件在 headless 环境（无 web 客户端）可运行，仅不加载浏览器端设置菜单。
- 真实渠道联调需要各平台应用凭证与相应的事件订阅 / 权限配置。
