/**
 * dsh-im — 微信(WeChat/Weixin) 渠道适配器。
 *
 * 微信没有面向开发者的官方机器人 API。本适配器基于社区常见的
 * 「ilinkai 模拟网页协议」（扫码登录后通过协议收发消息）实现，用于
 * 个人微信号接入。注意：模拟协议存在账号风控风险，建议低频使用。
 *
 * 由于 ilinkai 协议依赖第三方服务且变化较快，本实现提供一个清晰的
 * 适配器骨架 + HTTP 回调入口：
 *  - 通过 `hooks` 配置提供一个可插拔的收发实现；
 *  - 默认实现使用简单的本地 HTTP 端点接收消息（配合第三方桥接程序）。
 *
 * 依赖：
 *  - 一个可用的微信消息桥（如 ilinkai / wechaty 等），把消息 POST 到
 *    插件挂载的 HTTP 路由，并接收出站消息。
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export function createWeixinAdapter(config = {}) {
  const path = config.path ?? '/weixin';
  const botId = config.botId ?? 'default';
  let onMessage = null;

  const adapter = {
    name: 'weixin',
    async start() {
      onMessage = adapter.onMessage;
    },
    async stop() {},
    /** 由外部桥接程序调用：注入一条入站消息。 */
    handleInbound(payload) {
      const text = String(payload?.text ?? '');
      const peerId = String(payload?.peerId ?? payload?.from ?? '');
      const senderId = String(payload?.senderId ?? peerId ?? '');
      if (text && peerId) {
        onMessage?.({
          channel: 'weixin',
          peerId: `single:${peerId}`,
          text,
          senderId,
          raw: JSON.stringify(payload),
        });
        return { ok: true };
      }
      return { ok: false, error: 'missing text/peerId' };
    },
    getPath() {
      return path;
    },
    /** 出站：交给外部桥接程序（通过配置的 outbound 回调）。 */
    async send(peerId, text) {
      const rawPeer = peerId.startsWith('single:') ? peerId.slice(7) : peerId;
      if (typeof config.outbound === 'function') {
        await config.outbound({ botId, peerId: rawPeer, text });
        return 'ok';
      }
      // 无 outbound 配置时，记录到内置队列，由桥接程序轮询
      adapter.outboundQueue.push({ peerId: rawPeer, text, at: Date.now() });
      return 'ok';
    },
    getOutboundQueue() {
      return adapter.outboundQueue;
    },
  };
  adapter.outboundQueue = [];

  return adapter;
}
