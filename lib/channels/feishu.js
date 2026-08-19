/**
 * dsh-im — 飞书(Feishu/Lark) 渠道适配器。
 *
 * 基于飞书开放平台官方 API 实现：
 *  - 入站：通过 WebSocket 长连接（官方推荐，无需公网 URL）或 Webhook 接收
 *    `im.message.receive_v1` 事件；
 *  - 出站：通过 `im/v1/messages` API 发送文本。
 *
 * 依赖：
 *  - 企业自建应用（appId / appSecret），开启机器人能力；
 *  - 订阅 `im.message.receive_v1` 事件，授权 im:message 相关权限。
 *
 * 长连接模式（默认）：POST /open-apis/bot/v2/hook/... 不适用；使用
 * 官方 WebSocket 长连接端点：
 *   GET  /open-apis/bot/v2/hook/{token}   （建立长连接）
 * 实际推荐使用官方 SDK 或长连接协议，这里实现 REST + Webhook 以及
 * 基于官方「长连接」的简化接入。
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const FEISHU_API = 'https://open.feishu.cn/open-apis';

export function createFeishuAdapter(config = {}) {
  const appId = config.appId || '';
  const appSecret = config.appSecret || '';
  const mode = config.mode ?? 'webhook';
  const webhookPath = config.webhookPath ?? '/feishu';
  const verificationToken = config.verificationToken ?? '';
  let tenantAccessToken = null;
  let tokenExpiresAt = 0;
  let ws = null;
  let onMessage = null;
  let stopped = false;
  let reconnectTimer = null;

  async function getTenantAccessToken() {
    if (tenantAccessToken && Date.now() < tokenExpiresAt - 60_000) return tenantAccessToken;
    const res = await fetch(`${FEISHU_API}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    });
    if (!res.ok) throw new Error(`飞书 token 获取失败: HTTP ${res.status}`);
    const data = await res.json();
    if (data.code !== 0) throw new Error(`飞书 token 错误: ${data.msg}`);
    tenantAccessToken = data.tenant_access_token;
    tokenExpiresAt = Date.now() + (data.expire ?? 7200) * 1000;
    return tenantAccessToken;
  }

  /** 建立 WebSocket 长连接。 */
  async function openLongConnection() {
    const token = await getTenantAccessToken();
    const res = await fetch(`${FEISHU_API}/bot/v2/hook/ws/endpoint`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    if (!res.ok) throw new Error(`飞书长连接端点失败: HTTP ${res.status}`);
    const data = await res.json();
    if (data.code !== 0) throw new Error(`飞书长连接错误: ${data.msg}`);
    return data.data;
  }

  function connectLong() {
    if (stopped) return;
    openLongConnection()
      .then((endpoint) => {
        if (stopped) return;
        ws = new WebSocket(endpoint.url);
        ws.onopen = () => {
          console.log('[dsh-im] feishu long-connection opened');
        };
        ws.onmessage = (event) => {
          let frame;
          try {
            frame = JSON.parse(String(event.data));
          } catch {
            return;
          }
          handleLongFrame(frame);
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
        console.warn(`[dsh-im] feishu long-connection error: ${err.message}`);
        scheduleReconnect();
      });
  }

  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectLong, 3000);
  }

  function handleLongFrame(frame) {
    // 长连接握手/心跳
    if (frame.type === 'url_verification') {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'url_verification', challenge: frame.challenge }));
      }
      return;
    }
    if (frame.type === 'event_callback' || frame.header?.event_type) {
      const header = frame.header ?? frame;
      if (header.event_type === 'im.message.receive_v1') {
        handleMessageEvent(frame.event ?? frame);
      }
    }
  }

  /** 处理 Webhook 事件（POST body）。 */
  async function handleWebhook(body) {
    if (body.type === 'url_verification') {
      return { challenge: body.challenge };
    }
    if (body.header?.event_type === 'im.message.receive_v1') {
      handleMessageEvent(body.event);
    }
    return { code: 0 };
  }

  function handleMessageEvent(event) {
    const message = event.message ?? {};
    const msgType = message.message_type ?? 'text';
    if (msgType !== 'text') return;
    const content = message.content ? JSON.parse(message.content) : {};
    const text = content.text ?? '';
    const chatType = message.chat_type ?? 'p2p';
    const chatId = message.chat_id ?? '';
    const senderId = event.sender?.sender_id?.open_id ?? '';
    const peerId = chatType === 'group' ? `group:${chatId}` : `single:${senderId}`;
    if (text) {
      onMessage?.({
        channel: 'feishu',
        peerId,
        text,
        senderId,
        raw: JSON.stringify(message),
      });
    }
  }

  /** 发送文本（单聊/群聊）。 */
  async function sendText(peerId, text) {
    const token = await getTenantAccessToken();
    const receiveIdType = peerId.startsWith('group:') ? 'chat_id' : 'open_id';
    const receiveId = peerId.startsWith('group:') ? peerId.slice(6) : peerId.slice(7); // 'single:'
    const body = {
      receive_id: receiveId,
      msg_type: 'text',
      content: JSON.stringify({ text }),
    };
    const res = await fetch(`${FEISHU_API}/im/v1/messages?receive_id_type=${receiveIdType}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`飞书发送失败: HTTP ${res.status}`);
    const data = await res.json();
    if (data.code !== 0) throw new Error(`飞书发送错误: ${data.msg}`);
    return 'ok';
  }

  const adapter = {
    name: 'feishu',
    async start() {
      onMessage = adapter.onMessage;
      if (!appId || !appSecret) {
        throw new Error('[dsh-im] feishu 需要 appId 与 appSecret');
      }
      stopped = false;
      if (mode === 'websocket') {
        connectLong();
      }
      // webhook 模式由 HTTP 服务器在 index.js 挂载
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
    getWebhookPath() {
      return webhookPath;
    },
    handleWebhook,
    getVerificationToken() {
      return verificationToken;
    },
  };

  return adapter;
}
