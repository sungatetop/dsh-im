/**
 * dsh-im — HTTP 服务器模块。
 *
 * 为需要 HTTP 回调的渠道提供统一挂载点：
 *  - 飞书 Webhook（/feishu）
 *  - 企业微信回调（/wecom，GET 校验 + POST 消息）
 *  - 微信桥接入口（/weixin）
 *  - mock 测试端点（/mock 注入、/mock/sent 查看）
 *
 * 使用 Node 内置 http 模块，无第三方依赖。
 */

import http from 'node:http';

export class ImHttpServer {
  /**
   * @param {object} opts
   * @param {string} opts.host  绑定地址，默认 0.0.0.0
   * @param {number} opts.port  端口，默认 8080
   */
  constructor(opts = {}) {
    this.host = opts.host ?? '0.0.0.0';
    this.port = opts.port ?? 8080;
    /** @type {Map<string, Function>} path -> handler */
    this.routes = new Map();
    this.server = null;
  }

  /** 注册一个路径处理器。 */
  route(path, handler) {
    this.routes.set(path, handler);
  }

  async start() {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
      const handler = this.routes.get(url.pathname);
      if (!handler) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      // 统一解析 body
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        try {
          const out = await handler({ req, res, url, body, query: Object.fromEntries(url.searchParams) });
          if (out !== undefined && !res.writableEnded) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(typeof out === 'string' ? out : JSON.stringify(out));
          }
        } catch (err) {
          if (!res.writableEnded) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        }
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
    this.actualPort = this.server.address().port;
    return this.actualPort;
  }

  async stop() {
    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
      this.server = null;
    }
  }
}
