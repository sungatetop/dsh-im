/**
 * dsh-im — Mock 渠道适配器（测试用）。
 *
 * 不连接任何真实平台。通过标准输入或本地 HTTP 端点注入消息，用于在
 * 无真实凭证的环境下验证 dsh-im 的会话路由、审批与推送闭环。
 */

import http from 'node:http';

export function createMockAdapter(config = {}) {
  const port = config.port ?? 0;
  let server = null;
  let onMessage = null;
  const sent = [];

  const adapter = {
    name: 'mock',
    async start() {
      onMessage = adapter.onMessage;
      server = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/mock') {
          let body = '';
          req.on('data', (c) => (body += c));
          req.on('end', () => {
            try {
              const data = JSON.parse(body);
              const peerId = String(data.chatId ?? data.peerId ?? 'test');
              const text = String(data.text ?? '');
              onMessage?.({ channel: 'mock', peerId, text, senderId: data.senderId ?? peerId });
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } catch (err) {
              res.writeHead(400, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: err.message }));
            }
          });
          return;
        }
        if (req.method === 'GET' && req.url === '/mock/sent') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ sent }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      adapter.httpPort = server.address().port;
      return adapter.httpPort;
    },
    async stop() {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
        server = null;
      }
    },
    async send(peerId, text) {
      sent.push({ peerId, text, at: Date.now() });
      return 'ok';
    },
    getSent() {
      return sent;
    },
  };

  return adapter;
}
