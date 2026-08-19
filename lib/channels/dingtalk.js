/**
 * dsh-im — 钉钉(DingTalk) 渠道适配器。
 *
 * 基于钉钉开放平台「机器人 Stream 模式」实现（WebSocket 长连接，无需公网
 * 回调地址），收发文本消息。这是 dsh-im 的差异化亮点渠道之一。
 *
 * 依赖：
 *  - 钉钉开放平台自定义机器人（企业内部应用），开启「Stream 模式」；
 *  - appKey / appSecret（应用凭证）；
 *  - 机器人具备 im:message 相关权限。
 *
 * 消息模型：
 *  - 入站：单聊 / 群聊 @机器人 的文本消息；
 *  - 出站：通过机器人发送单聊 / 群聊文本。
 *
 * 参考协议（钉钉 Stream 模式）：
 *  - 建立连接：GET https://api.dingtalk.com/v1.0/gateway/connections/open
 *  - 鉴权：Authorization: Bearer <accessToken>，accessToken 由 appKey/appSecret 换取
 *  - 帧格式：JSON 行协议（每行一个 JSON 对象）
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const DINGTALK_API = 'https://api.dingtalk.com';

export function createDingTalkAdapter(config = {}) {
  const appKey = config.appKey || '';
  const appSecret = config.appSecret || '';
  let accessToken = null;
  let tokenExpiresAt = 0;
  let ws = null;
  let onMessage = null;
  let stopped = false;
  let reconnectTimer = null;
  const maxReconnectDelay = 30_000;

  async function getAccessToken() {
    if (accessToken && Date.now() < tokenExpiresAt - 60_000) return accessToken;
    const res = await fetch(`${DINGTALK_API}/v1.0/oauth2/accessToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appKey, appSecret, grantType: 'client_credentials' }),
    });
    if (!res.ok) throw new Error(`钉钉 token 获取失败: HTTP ${res.status}`);
    const data = await res.json();
    accessToken = data.accessToken;
    tokenExpiresAt = Date.now() + (data.expireIn ?? 7200) * 1000;
    return accessToken;
  }

  async function openConnection() {
    const token = await getAccessToken();
    const res = await fetch(`${DINGTALK_API}/v1.0/gateway/connections/open`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        clientId: appKey,
        clientSecret: appSecret,
        subscriptions: [{ topic: '/v1.0/im/bot/messages/get', eventType: 'im.message.receive' }],
      }),
    });
    if (!res.ok) throw new Error(`钉钉连接打开失败: HTTP ${res.status}`);
    const data = await res.json();
    return data;
  }

  function connect() {
    if (stopped) return;
    openConnection()
      .then((conn) => {
        if (stopped) return;
        const url = conn.endpoint?.url ?? conn.url;
        if (!url) throw new Error('钉钉连接端点缺失');
        ws = new WebSocket(url, { headers: { authorization: `Bearer ${accessToken}` } });
        ws.onopen = () => {
          console.log('[dsh-im] dingtalk stream connected');
        };
        ws.onmessage = (event) => {
          let frame;
          try {
            frame = JSON.parse(String(event.data));
          } catch {
            return;
          }
          handleFrame(frame);
        };
        ws.onclose = () => {
          ws = null;
          scheduleReconnect();
        };
        ws.onerror = () => {
          try { ws?.close(); } catch {}
        };
      })
      .catch((err) => {
        console.warn(`[dsh-im] dingtalk connect error: ${err.message}`);
        scheduleReconnect();
      });
  }

  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 3000);
  }

  async function handleFrame(frame) {
    // 心跳
    if (frame.type === 'keepalive' || frame.headers?.topic === 'keepalive') {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'keepalive', data: {} }));
      }
      return;
    }
    // 消息事件
    if (frame.headers?.topic === '/v1.0/im/bot/messages/get') {
      const body = frame.data?.data ?? frame.data ?? {};
      const msg = body.data ?? body;
      const msgType = msg.msgtype ?? msg.msgType ?? 'text';
      if (msgType !== 'text') return;
      const text = msg.text?.content ?? '';
      const conversationType = msg.conversationType ?? 'single';
      const senderId = msg.senderStaffId ?? msg.senderId ?? '';
      // 群聊需要 @ 机器人，这里只处理单聊与群聊文本
      if (text) {
        const peerId = conversationType === 'groupchat' ? `group:${msg.conversationId}` : `single:${msg.senderStaffId ?? msg.senderId}`;
        onMessage?.({
          channel: 'dingtalk',
          peerId,
          text,
          senderId,
          raw: JSON.stringify(msg),
        });
      }
      // 应答
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'response', code: 200, data: {}, headers: { topic: frame.headers.topic } }));
      }
    }
  }

  /** 发送单聊/群聊文本消息。 */
  async function sendText(peerId, text) {
    let conversationId;
    let target;
    if (peerId.startsWith('group:')) {
      conversationId = peerId.slice(6);
      target = { conversationId, msgKey: 'sampleText', msgParam: { content: text } };
    } else {
      const staffId = peerId.slice(7); // 'single:'
      target = { senderStaffId: staffId, msgKey: 'sampleText', msgParam: { content: text } };
    }
    const token = await getAccessToken();
    const res = await fetch(`${DINGTALK_API}/v1.0/robot/oToMessages/batchSend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'x-acs-dingtalk-access-token': token,
      },
      body: JSON.stringify(target),
    });
    if (!res.ok) throw new Error(`钉钉发送失败: HTTP ${res.status}`);
    return 'ok';
  }

  const adapter = {
    name: 'dingtalk',
    async start() {
      onMessage = adapter.onMessage;
      if (!appKey || !appSecret) {
        throw new Error('[dsh-im] dingtalk 需要 appKey 与 appSecret');
      }
      stopped = false;
      connect();
    },
    async stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      try { ws?.close(); } catch {}
      ws = null;
    },
    async send(peerId, text) {
      return sendText(peerId, text);
    },
  };

  return adapter;
}
