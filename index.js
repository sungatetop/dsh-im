/**
 * dsh-im — DeepSeek Harness 统一 IM 渠道插件入口。
 *
 * 整合飞书 / 企业微信 / 微信 / QQ / 钉钉 / Telegram 等 IM 渠道，把 dsh agent
 * 暴露到 IM 中对话，并提供远程审批、主动推送、统一适配器 SDK 能力。
 *
 * 插件形态：函数形式，inject: ['agents', 'approval', 'tools']。
 */

import Schema from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ImRouter } from './lib/router.js';
import { ImHttpServer } from './lib/server.js';
import { createFeishuAdapter } from './lib/channels/feishu.js';
import { createWeComAdapter } from './lib/channels/wecom.js';
import { createWeixinAdapter } from './lib/channels/weixin.js';
import { createQQAdapter } from './lib/channels/qqbot.js';
import { createDingTalkAdapter } from './lib/channels/dingtalk.js';
import { createMockAdapter } from './lib/channels/mock.js';

export const name = 'dsh-im';

export const inject = ['agents', 'approval', 'tools'];

const channelSchema = (label, fields = {}) =>
  Schema.object({
    enabled: Schema.boolean().default(false).description(`启用 ${label} 渠道`),
    ...fields,
  }).description(`${label} 渠道配置`);

export const Config = Schema.object({
  agent: Schema.object({
    cwd: Schema.string().description('agent 会话工作目录（默认 dsh 的 cwd）'),
    provider: Schema.string().description('覆盖模型提供方'),
    model: Schema.string().description('覆盖模型'),
    maxTokens: Schema.number().description('每次请求最大输出 token'),
    idleTimeoutMs: Schema.number().default(30 * 60 * 1000).description('空闲会话回收时间（毫秒，0=不回收）'),
    taskTimeoutMs: Schema.number().default(5 * 60 * 1000).description('主动任务超时（毫秒）'),
  }),
  approval: Schema.object({
    timeoutMs: Schema.number().default(5 * 60 * 1000).description('远程审批超时（毫秒），超时按拒绝处理'),
  }),
  http: Schema.object({
    host: Schema.string().default('0.0.0.0').description('HTTP 回调服务器绑定地址'),
    port: Schema.number().default(8080).description('HTTP 回调服务器端口'),
  }),
  whitelist: Schema.object({}).description('按渠道的用户白名单，如 { feishu: ["ou_xxx"] }；空数组=所有人').default({}),
  adapters: Schema.object({
    feishu: channelSchema('飞书', {
      appId: Schema.string().description('飞书应用 App ID'),
      appSecret: Schema.string().description('飞书应用 App Secret'),
      mode: Schema.union(['webhook', 'websocket']).default('websocket').description('接收模式'),
      webhookPath: Schema.string().default('/feishu'),
      verificationToken: Schema.string().description('Webhook 验证 token'),
    }),
    wecom: channelSchema('企业微信', {
      corpId: Schema.string().description('企业 ID'),
      corpSecret: Schema.string().description('应用 Secret'),
      agentId: Schema.string().description('应用 AgentId'),
      token: Schema.string().description('回调 Token'),
      encodingAESKey: Schema.string().description('回调 EncodingAESKey'),
      path: Schema.string().default('/wecom'),
    }),
    weixin: channelSchema('微信', {
      path: Schema.string().default('/weixin'),
      botId: Schema.string().default('default'),
      outbound: Schema.any().description('外部桥接出站回调函数（可选）'),
    }),
    qqbot: channelSchema('QQ', {
      appId: Schema.string().description('QQ 开放平台 AppID'),
      appSecret: Schema.string().description('QQ 开放平台 AppSecret'),
    }),
    dingtalk: channelSchema('钉钉', {
      appKey: Schema.string().description('钉钉应用 appKey'),
      appSecret: Schema.string().description('钉钉应用 appSecret'),
    }),
    mock: Schema.object({
      enabled: Schema.boolean().default(false).description('启用 mock 测试渠道'),
      port: Schema.number().default(0).description('mock HTTP 端口（0=随机）'),
    }),
  }),
});

export function apply(ctx, config) {
  const router = new ImRouter(ctx, { config });

  // 启动路由核心（挂事件监听）
  const stopRouter = router.start();

  // 空闲回收
  const stopReaper = router.startIdleReaper();

  // HTTP 服务器（webhook / 回调 / mock）
  const httpServer = new ImHttpServer({ host: config.http.host, port: config.http.port });

  // 注册渠道
  const adapters = [];
  const cleanupChannels = [];

  const registerIf = (enabled, factory) => {
    if (!enabled) return;
    try {
      const adapter = factory();
      const unregister = router.registerChannel(adapter);
      adapters.push(adapter);
      cleanupChannels.push(unregister);
    } catch (err) {
      ctx.logger?.error?.(`[dsh-im] 渠道注册失败: ${err.message}`);
    }
  };

  registerIf(config.adapters?.feishu?.enabled, () =>
    createFeishuAdapter(config.adapters.feishu));
  registerIf(config.adapters?.wecom?.enabled, () =>
    createWeComAdapter(config.adapters.wecom));
  registerIf(config.adapters?.weixin?.enabled, () =>
    createWeixinAdapter(config.adapters.weixin));
  registerIf(config.adapters?.qqbot?.enabled, () =>
    createQQAdapter(config.adapters.qqbot));
  registerIf(config.adapters?.dingtalk?.enabled, () =>
    createDingTalkAdapter(config.adapters.dingtalk));
  registerIf(config.adapters?.mock?.enabled, () =>
    createMockAdapter(config.adapters.mock));

  // 挂载 HTTP 路由
  const mountRoutes = () => {
    for (const adapter of adapters) {
      if (adapter.name === 'feishu' && config.adapters?.feishu?.mode === 'webhook') {
        const path = adapter.getWebhookPath();
        httpServer.route(path, async ({ body }) => {
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            return { code: 400, msg: 'invalid json' };
          }
          const vt = config.adapters.feishu.verificationToken;
          if (vt && parsed.header?.token !== vt) {
            return { code: 403, msg: 'invalid token' };
          }
          return adapter.handleWebhook(parsed);
        });
      }
      if (adapter.name === 'wecom') {
        const path = adapter.getPath();
        httpServer.route(path, async ({ req, query, body }) => {
          const msgSignature = query.msg_signature ?? '';
          const timestamp = query.timestamp ?? '';
          const nonce = query.nonce ?? '';
          const echostr = query.echostr ?? '';
          if (req.method === 'GET') {
            return adapter.verifyUrl(msgSignature, timestamp, nonce, echostr);
          }
          if (req.method === 'POST') {
            const m = body.match(/<Encrypt><!\[CDATA\[([\s\S]*?)\]\]><\/Encrypt>/);
            const encrypted = m ? m[1] : body;
            return adapter.handleCallback(msgSignature, timestamp, nonce, encrypted);
          }
          return { ok: false };
        });
      }
      if (adapter.name === 'weixin') {
        const path = adapter.getPath();
        httpServer.route(path, async ({ body }) => {
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            return { ok: false, error: 'invalid json' };
          }
          return adapter.handleInbound(parsed);
        });
      }
      if (adapter.name === 'mock') {
        httpServer.route('/mock', async ({ body }) => {
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            return { ok: false, error: 'invalid json' };
          }
          const peerId = String(parsed.chatId ?? parsed.peerId ?? 'test');
          const text = String(parsed.text ?? '');
          router.handleInbound({ channel: 'mock', peerId, text, senderId: parsed.senderId ?? peerId });
          return { ok: true };
        });
        httpServer.route('/mock/sent', async () => {
          return { sent: adapter.getSent ? adapter.getSent() : [] };
        });
      }
    }
  };

  // 启动所有适配器 + HTTP 服务器（effect-scoped，卸载时清理）
  ctx.effect(async () => {
    let stopped = false;
    let httpPromise = null;
    const startPromises = [];

    for (const adapter of adapters) {
      if (typeof adapter.start === 'function') {
        startPromises.push(
          adapter.start().catch((err) => {
            if (!stopped) ctx.logger?.error?.(`[dsh-im] 渠道 ${adapter.name} 启动失败: ${err.message}`);
          }),
        );
      }
    }

    // 需要 HTTP 的渠道存在时才启动服务器
    const needsHttp = adapters.some(
      (a) => ['mock', 'weixin'].includes(a.name)
        || (a.name === 'feishu' && config.adapters?.feishu?.mode === 'webhook')
        || a.name === 'wecom',
    );
    if (needsHttp) {
      mountRoutes();
      httpPromise = httpServer.start().catch((err) => {
        if (!stopped) ctx.logger?.error?.(`[dsh-im] HTTP 服务器启动失败: ${err.message}`);
      });
    }

    await Promise.all(startPromises.filter(Boolean));

    return async () => {
      stopped = true;
      for (const adapter of adapters) {
        try { await adapter.stop?.(); } catch {}
      }
      if (httpPromise) await httpPromise.catch(() => {});
      await httpServer.stop().catch(() => {});
      for (const unregister of cleanupChannels) unregister();
      await router.disposeAll();
      stopReaper();
      stopRouter();
      stopProvide();
    };
  });

  // 对外提供推送服务（供其他插件/定时任务调用）
  const stopProvide = ctx.provide('dsh-im', {
    push: (channel, peerId, text) => router.push(channel, peerId, text),
    task: (channel, peerId, prompt) => router.task(channel, peerId, prompt),
    resolveChannel: (channel) => router.resolveChannel(channel),
    resolveSession: (sessionId) => router.resolveSession(sessionId),
    registerChannel: (adapter) => router.registerChannel(adapter),
    listChannels: () => [...router.channels.keys()],
  });

  // 注册 im_push 工具：让模型能主动向 IM 推送消息
  ctx.tools.register(defineTool({
    name: 'im_push',
    description: '向已配置的 IM 渠道（飞书/企业微信/微信/QQ/钉钉）的指定对端主动推送一条文本消息。',
    parameters: {
      channel: { type: 'string', required: true, description: '目标渠道名，如 feishu / wecom / weixin / qqbot / dingtalk / mock' },
      peerId: { type: 'string', required: true, description: '目标对端标识（该渠道下的用户或群 id）' },
      text: { type: 'string', required: true, description: '要推送的文本内容' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          channel: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.ok ? `已推送到 ${value.channel}` : '推送失败' }],
    },
    async execute(args) {
      await router.push(args.channel, args.peerId, args.text);
      return { ok: true, channel: args.channel };
    },
  }));

  ctx.logger?.info?.(
    `[dsh-im] loaded（已注册渠道: ${[...router.channels.keys()].join(', ') || '无'}）`,
  );
}
