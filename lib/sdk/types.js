/**
 * dsh-im — 统一 IM 渠道适配器 SDK 类型定义。
 *
 * 这里定义了一个「渠道(Channel)」的最小闭环契约。任何 IM 平台（飞书/企微/
 * 微信/QQ/钉钉/Telegram…）只要实现这个契约，就能接入 dsh-im 统一的
 * 会话路由、输出回传、远程审批与主动推送能力。
 *
 * 设计目标（对齐 dsh 官方「Service Definition / Provider / Consumer」分层）：
 *  - 本模块只定义契约与类型，不依赖任何具体平台 SDK；
 *  - 各渠道适配器是 Provider，只依赖本契约；
 *  - 会话路由/审批/推送是 Consumer，只面向本契约编程。
 */

/**
 * 一条从 IM 平台进入 dsh 的入站消息（用户发给机器人）。
 * @typedef {Object} InboundMessage
 * @property {string} channel   渠道名，如 'feishu' | 'wecom' | 'dingtalk' …
 * @property {string} peerId    会话对端标识（用户 open_id / 群 id / chat id…）。
 *                               同一 channel 下，peerId 唯一决定一个 agent 会话。
 * @property {string} text      文本内容（已去除 @机器人 前缀等）。
 * @property {string} [senderId] 发送者标识（用于白名单校验；缺省回退 peerId）。
 * @property {string} [raw]     平台原始消息（调试用）。
 */

/**
 * 出站消息的发送结果。
 * @typedef {'ok'|'dropped'} SendResult
 *  - 'ok'      已成功投递
 *  - 'dropped' 被适配器主动丢弃（如超长被截断、平台限制），不视为错误
 */

/**
 * 渠道适配器接口。每个渠道实现一个该形状的对象，并通过 registerChannel 注册。
 * @typedef {Object} ChannelAdapter
 * @property {string} name         唯一渠道名（与注册键一致）。
 * @property {(msg: InboundMessage)=>Promise<void>|void} [onMessage]
 *   dsh-im 路由层注入的入站消息回调。适配器收到平台消息后调用它。
 * @property {(peerId: string, text: string)=>Promise<SendResult>} send
 *   向指定对端发送文本。必须实现；超长文本由适配器自行分片或截断。
 * @property {()=>Promise<void>|void} [start]   启动（可选）。
 * @property {()=>Promise<void>|void} [stop]    停止/清理（可选）。
 * @property {(peerId: string)=>boolean} [matchSessionId]
 *   可选：判断一个 agent 会话 id 是否属于本渠道。默认按 `ch-<channel>-` 前缀。
 */

/**
 * 主动推送服务（dsh-im 对外提供）。
 * @typedef {Object} PushService
 * @property {(channel: string, peerId: string, text: string)=>Promise<SendResult>} push
 *   向任意已注册渠道的对端推送文本。
 * @property {(channel: string, peerId: string, prompt: string)=>Promise<string|null>} task
 *   唤醒该对端的 agent 会话执行 prompt，并把最终回复文本回传 IM（返回回复文本）。
 * @property {(channel: string)=>ChannelAdapter|undefined} resolveChannel
 *   按渠道名取适配器。
 * @property {(sessionId: string)=>Promise<{channel: string, peerId: string}|null>} resolveSession
 *   反向解析一个 agent 会话 id 属于哪个渠道/对端。
 */

export {};
