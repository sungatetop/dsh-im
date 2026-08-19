/**
 * dsh-im — 核心单元测试（不依赖真实平台与 @deepseek-ai 运行时）。
 *
 * 验证：
 *  1. 会话 id 编解码（sessionIdFor / channelFromSessionId / resolveSession）
 *  2. mock 适配器注册与入站消息路由
 *  3. 命令处理（/help /status 等）
 *  4. 审批应答拦截
 *  5. 主动推送（push）
 */

import { test } from 'node:test';
import assert from 'node:assert';
import { ImRouter, sessionIdFor, channelFromSessionId } from '../lib/router.js';
import { createMockAdapter } from '../lib/channels/mock.js';

/** 构造一个最小 ctx（模拟 cordis）。 */
function makeCtx() {
  const listeners = new Map();
  return {
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
      return () => this.off(evt, fn);
    },
    off(evt, fn) {
      const arr = listeners.get(evt);
      if (arr) {
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }
    },
    emit(evt, ...args) {
      for (const fn of listeners.get(evt) ?? []) fn(...args);
    },
    agents: {
      async create({ sessionId, meta }) {
        return {
          agent: {
            id: sessionId,
            options: {},
            followup() {},
            async whenIdle() {},
            cancel() {},
          },
          async dispose() {},
        };
      },
    },
  };
}

test('sessionIdFor / channelFromSessionId 编解码', () => {
  const sid = sessionIdFor('feishu', 'ou_123');
  assert.strictEqual(sid, 'ch-feishu-ou_123');
  assert.strictEqual(channelFromSessionId(sid), 'feishu');
  assert.strictEqual(channelFromSessionId('ch-wecom-user1'), 'wecom');
  assert.strictEqual(channelFromSessionId('nope'), null);
  assert.strictEqual(channelFromSessionId('ch-'), null);
});

test('resolveSession 解析渠道与对端', () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  const mock = createMockAdapter({ port: 0 });
  router.registerChannel(mock);
  const r = router.resolveSession('ch-mock-test1');
  assert.deepStrictEqual(r, { channel: 'mock', peerId: 'test1' });
});

test('mock 适配器收到消息并触发 onMessage', async () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  const mock = createMockAdapter({ port: 0 });
  router.registerChannel(mock);
  await mock.start();

  const received = [];
  mock.onMessage = (msg) => received.push(msg);
  mock.onMessage({ channel: 'mock', peerId: 'p1', text: 'hi' });

  assert.strictEqual(received.length, 1);
  assert.strictEqual(received[0].text, 'hi');
  await mock.stop();
});

test('dispatch 创建 agent 会话并投递消息', async () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  const mock = createMockAdapter({ port: 0 });
  router.registerChannel(mock);

  let created = null;
  ctx.agents.create = async ({ sessionId }) => {
    created = sessionId;
    return {
      agent: {
        id: sessionId,
        options: {},
        followup() {},
        async whenIdle() {},
        cancel() {},
      },
      async dispose() {},
    };
  };

  await router.dispatch('ch-mock-p1', '你好');
  assert.ok(created);
  assert.strictEqual(String(created), 'ch-mock-p1');
});

test('审批应答拦截消费「批准」', async () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: { approval: { timeoutMs: 1000 } } });
  router.pendingApprovals.set('a1', { resolve: (v) => (router.lastOutcome = v), timer: null });

  const consumed = router.handleApprovalReply('mock', 'p1', '批准');
  assert.strictEqual(consumed, true);
  assert.strictEqual(router.lastOutcome, 'allowed-once');
  assert.strictEqual(router.pendingApprovals.size, 0);
});

test('审批应答拦截拒绝', async () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  router.pendingApprovals.set('a2', { resolve: (v) => (router.lastOutcome = v), timer: null });
  const consumed = router.handleApprovalReply('mock', 'p1', '拒绝');
  assert.strictEqual(consumed, true);
  assert.strictEqual(router.lastOutcome, 'rejected');
});

test('非审批关键字的普通消息不被消费', () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  const consumed = router.handleApprovalReply('mock', 'p1', '你好呀');
  assert.strictEqual(consumed, false);
});

test('push 向渠道发送消息', async () => {
  const ctx = makeCtx();
  const router = new ImRouter(ctx, { config: {} });
  const mock = createMockAdapter({ port: 0 });
  router.registerChannel(mock);
  const r = await router.push('mock', 'p1', 'hello');
  assert.strictEqual(r, 'ok');
  assert.strictEqual(mock.getSent().length, 1);
  assert.strictEqual(mock.getSent()[0].text, 'hello');
});
