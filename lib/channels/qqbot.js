/**
 * dsh-im — QQ 开放平台机器人 渠道适配器。
 *
 * 基于腾讯 QQ 开放平台官方 WebSocket 通道实现：
 *  - 鉴权：POST /v2/users/me 获取 access_token（AppID + AppSecret）；
 *  - 连接：GET  /v2/gateway/bot（或 wss 端点）建立 WebSocket；
 *  - 入站：接收 C2C 私聊 / 群聊消息事件；
 *  - 出站：调用发送消息 API。
 *
 * 依赖：
 *  - QQ 开放平台机器人应用（AppID / AppSecret）；
 *  - 主动消息需申请「主动消息权限」。
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const QQ_API = 'https://bots.qq.com/app';
const QQ_GATEWAY = 'wss://api.sgroup.qq.com';

export function createQQAdapter(config = {}) {
  const appId = config.appId || '';
  const appSecret = config.appSecret || '';
  let accessToken = null;
  let tokenExpiresAt = 0;
  let ws = null;
  let onMessage = null;
  let stopped = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;

  async function getAccessToken() {
    if (accessToken && Date.now() < tokenExpiresAt - 60_000) return accessToken;
    const res = await fetch(`${QQ_API}/getAppAccessToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId, clientSecret: appSecret }),
    });
    if (!res.ok) throw new Error(`QQ token 失败: HTTP ${res.status}`);
    const data = await res.json();
    accessToken = data.access_token;
    tokenExpiresAt = Date.now() + (data.expires_in ?? 7200) * 1000;
    return accessToken;
  }

  async function openGateway() {
    const token = await getAccessToken();
    const res = await fetch(`${QQ_GATEWAY}/v2/gateway/bot`, {
      headers: { authorization: `QQBot ${token}` },
    });
    if (!res.ok) throw new Error(`QQ gateway 失败: HTTP ${res.status}`);
    const data = await res.json();
    return data.url;
  }

  function connect() {
    if (stopped) return;
    openGateway()
      .then((url) => {
        if (stopped) return;
        ws = new WebSocket(url, { headers: { authorization: `QQBot ${accessToken}` } });
        ws.onopen = () => {
          console.log('[dsh-im] qq gateway connected');
          startHeartbeat();
        };
        ws.onmessage = (event) => {
          let payload;
          try {
            payload = JSON.parse(String(event.data));
          } catch {
            return;
          }
          handlePayload(payload);
        };
        ws.onclose = () => {
          ws = null;
          stopHeartbeat();
          scheduleReconnect();
        };
        ws.onerror = () => {
          try { ws?.close(); } catch {}
        };
      })
      .catch((err) => {
        console.warn(`[dsh-im] qq connect error: ${err.message}`);
        scheduleReconnect();
      });
  }

  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 3000);
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ op: 1, d: Date.now() }));
      }
    }, 30_000);
  }

  function stopHeartbeat() {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function handlePayload(payload) {
    // 识别需要 ack 的事件
    if (payload.op === 0 && payload.t) {
      // 事件消息
      if (payload.t === 'GROUP_AT_MESSAGE_CREATE' || payload.t === 'C2C_MESSAGE_CREATE') {
        handleMessage(payload.d);
      }
      // ack
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ op: 6, d: payload.s }));
      }
    }
  }

  function handleMessage(d) {
    const content = d.content ?? '';
    const msgType = d.message_type ?? 0; // 0 文本
    if (msgType !== 0) return;
    const text = content.replace(/<@!?\d+>/g, '').trim();
    const chatType = d.chat_type ?? 2; // 1 群 2 C2C
    const peerId =
      chatType === 1
        ? `group:${d.group_openid ?? d.group_id}`
        : `single:${d.author?.user_openid ?? d.user_openid}`;
    if (text) {
      onMessage?.({
        channel: 'qqbot',
        peerId,
        text,
        senderId: d.author?.user_openid ?? d.user_openid,
        raw: JSON.stringify(d),
      });
    }
  }

  /** 发送消息。 */
  async function sendText(peerId, text) {
    const token = await getAccessToken();
    let body;
    if (peerId.startsWith('group:')) {
      body = {
        group_openid: peerId.slice(6),
        msg_type: 0,
        msg_id: '',
        content: text,
      };
      const res = await fetch(`${QQ_GATEWAY}/v2/groups/${peerId.slice(6)}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `QQBot ${token}` },
        body: JSON.stringify({ content: text, msg_type: 0 }),
      });
      if (!res.ok) throw new Error(`QQ 群消息失败: HTTP ${res.status}`);
    } else {
      const openid = peerId.slice(7); // 'single:'
      const res = await fetch(`${QQ_GATEWAY}/v2/users/${openid}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `QQBot ${token}` },
        body: JSON.stringify({ content: text, msg_type: 0 }),
      });
      if (!res.ok) throw new Error(`QQ C2C 消息失败: HTTP ${res.status}`);
    }
    return 'ok';
  }

  const adapter = {
    name: 'qqbot',
    async start() {
      onMessage = adapter.onMessage;
      if (!appId || !appSecret) {
        throw new Error('[dsh-im] qqbot 需要 appId 与 appSecret');
      }
      stopped = false;
      connect();
    },
    async stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      stopHeartbeat();
      try { ws?.close(); } catch {}
      ws = null;
    },
    async send(peerId, text) {
      return sendText(peerId, text);
    },
  };

  return adapter;
}
