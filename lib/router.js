/**
 * dsh-im — 统一 IM 路由核心。
 *
 * 职责：
 *  1. 维护渠道适配器注册表（registerChannel / resolveChannel）；
 *  2. 把入站消息路由到按 `ch-<channel>-<peerId>` 命名的 agent 会话；
 *  3. 监听 `session/event` 把 agent 的 assistant 输出聚合回传对应 IM；
 *  4. 监听 `approval/request` 把审批请求推送到 IM，等待用户应答；
 *  5. 对外提供主动推送服务（push / task）。
 *
 * 本模块只面向 ChannelAdapter 契约编程，不依赖任何具体平台。
 */

import { randomUUID } from 'node:crypto';

/**
 * SessionId 是一个品牌类型（branded string），运行时只是一个字符串。
 * 这里用本地 branding 函数替代对 @deepseek-ai/dsh-session 的运行时依赖，
 * 便于独立测试；在 dsh 运行时中该值仍满足 SessionId 的结构约定。
 */
function brandSessionId(id) {
  return id;
}

/** 会话 id 前缀：`ch-<channel>-<peerId>`。 */
export function sessionIdFor(channel, peerId) {
  return `ch-${channel}-${peerId}`;
}

/** 从会话 id 反解渠道名。 */
export function channelFromSessionId(sessionId) {
  if (!sessionId || !sessionId.startsWith('ch-')) return null;
  const rest = sessionId.slice(3);
  const idx = rest.indexOf('-');
  if (idx < 0) return null;
  return rest.slice(0, idx);
}

/** 按渠道默认规则判断会话 id 归属。 */
export function defaultMatchSessionId(channel) {
  return (sessionId) => sessionId.startsWith(`ch-${channel}-`);
}

export class ImRouter {
  /**
   * @param {object} ctx  cordis Context（需已注入 agents / sessionPersistence / approval）。
   * @param {object} opts
   * @param {object} opts.config 插件配置。
   */
  constructor(ctx, opts) {
    this.ctx = ctx;
    this.config = opts.config;
    /** @type {Map<string, object>} 渠道名 -> 适配器 */
    this.channels = new Map();
    /** @type {Map<string, {handle:any, lastActive:number}>} 会话 id -> 活跃 agent */
    this.agents = new Map();
    /** @type {Map<string, Promise>} 会话串行化 busy 链 */
    this.busy = new Map();
    /** @type {Map<string, {resolve:Function, timer:any}>} 审批 id -> 等待应答 */
    this.pendingApprovals = new Map();
    /** 每会话输出聚合缓冲：sessionId -> {text, timer, turnOpen} */
    this.outBuffer = new Map();

    this._onSessionEvent = this._onSessionEvent.bind(this);
    this._onApprovalRequest = this._onApprovalRequest.bind(this);
  }

  /** 注册一个渠道适配器。重复注册同名渠道会抛错。 */
  registerChannel(adapter) {
    if (this.channels.has(adapter.name)) {
      throw new Error(`[dsh-im] duplicate channel: ${adapter.name}`);
    }
    const wrapped = { ...adapter };
    wrapped.onMessage = (msg) => this.handleInbound(msg);
    this.channels.set(adapter.name, wrapped);
    this.ctx.logger?.info?.(`[dsh-im] channel registered: ${adapter.name}`);
    return () => {
      this.channels.delete(adapter.name);
    };
  }

  /** 取某渠道适配器。 */
  resolveChannel(channel) {
    return this.channels.get(channel);
  }

  /** 反向解析会话 id 属于哪个渠道/对端。 */
  resolveSession(sessionId) {
    const channel = channelFromSessionId(sessionId);
    if (!channel) return null;
    const adapter = this.channels.get(channel);
    if (!adapter) return null;
    const peerId = sessionId.slice(3 + channel.length + 1);
    return { channel, peerId };
  }

  /** 启动：挂事件监听。返回清理函数。 */
  start() {
    const ctx = this.ctx;
    ctx.on('session/event', this._onSessionEvent);
    ctx.on('approval/request', this._onApprovalRequest);
    return () => {
      ctx.off('session/event', this._onSessionEvent);
      ctx.off('approval/request', this._onApprovalRequest);
    };
  }

  /** 入站消息入口。 */
  async handleInbound(msg) {
    const { channel, peerId, text, senderId } = msg;
    if (!channel || !peerId || text === undefined) return;

    const adapter = this.channels.get(channel);
    if (!adapter) return;

    // 白名单校验
    const allowed = this.config.whitelist?.[channel] ?? this.config.allowedUserIds ?? [];
    if (Array.isArray(allowed) && allowed.length > 0) {
      const who = senderId ?? peerId;
      if (!allowed.includes(who)) {
        this.ctx.logger?.warn?.(`[dsh-im] blocked message from ${channel}:${who}`);
        await adapter.send(peerId, '⛔ 你不在白名单中，无法使用本机器人。');
        return;
      }
    }

    // 命令处理
    const trimmed = String(text).trim();
    if (trimmed.startsWith('/')) {
      await this.handleCommand(adapter, channel, peerId, trimmed);
      return;
    }

    // 审批应答拦截：当存在待处理审批时，「批准/拒绝」等关键字被消费
    if (this.pendingApprovals.size > 0 && this.handleApprovalReply(channel, peerId, trimmed)) {
      return;
    }

    const sessionId = sessionIdFor(channel, peerId);
    const content = String(text);

    // 串行化同一会话的轮次，避免交错
    const prev = this.busy.get(sessionId) ?? Promise.resolve();
    const run = prev.then(() => this.dispatch(sessionId, content));
    this.busy.set(sessionId, run.catch(() => {}));
    try {
      await run;
    } catch (err) {
      this.ctx.logger?.error?.(`[dsh-im] dispatch error ${sessionId}: ${err.message}`);
      await adapter.send(peerId, `⚠️ 处理出错：${err.message}`);
    }
  }

  /** 命令处理。 */
  async handleCommand(adapter, channel, peerId, cmd) {
    const sessionId = sessionIdFor(channel, peerId);
    const [name, ...rest] = cmd.slice(1).split(/\s+/);
    const arg = rest.join(' ');

    switch (name) {
      case 'help': {
        const lines = [
          '/help   显示帮助',
          '/reset  清空本会话上下文',
          '/status 查看会话状态',
          '/model  查看当前模型',
          '/stop   中断正在执行的任务',
          '直接发送文字即可开始对话',
        ];
        await adapter.send(peerId, lines.join('\n'));
        break;
      }
      case 'reset': {
        await this.disposeAgent(sessionId);
        await adapter.send(peerId, '✅ 已清空本会话上下文。');
        break;
      }
      case 'status': {
        const agentInfo = this.agents.get(sessionId);
        const status = agentInfo
          ? '运行中（会话已创建）'
          : '空闲（尚未创建会话）';
        await adapter.send(peerId, `📡 ${status}\n渠道: ${channel}\n已注册渠道: ${[...this.channels.keys()].join(', ')}`);
        break;
      }
      case 'model': {
        const agentInfo = this.agents.get(sessionId);
        const model = agentInfo?.handle?.agent?.options?.model ?? this.config.agent?.model ?? '（默认）';
        const provider = agentInfo?.handle?.agent?.options?.provider ?? this.config.agent?.provider ?? '（默认）';
        await adapter.send(peerId, `🧠 模型: ${model}\n提供方: ${provider}`);
        break;
      }
      case 'stop': {
        const agentInfo = this.agents.get(sessionId);
        if (agentInfo?.handle?.agent) {
          agentInfo.handle.agent.cancel({ kind: 'user' });
          await adapter.send(peerId, '🛑 已发送中断指令。');
        } else {
          await adapter.send(peerId, '当前没有正在执行的任务。');
        }
        break;
      }
      default:
        await adapter.send(peerId, `未知命令 /${name}，发送 /help 查看帮助。`);
    }
  }

  /** 把用户文本投递给会话 agent。 */
  async dispatch(sessionId, text) {
    let entry = this.agents.get(sessionId);
    if (!entry) {
      const handle = await this.createAgent(sessionId);
      entry = { handle, lastActive: Date.now() };
      this.agents.set(sessionId, entry);
    }
    entry.lastActive = Date.now();

    const agent = entry.handle.agent;
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: 'dsh-im', form: 'relay' },
    };
    agent.followup(message);
    return agent.whenIdle();
  }

  /** 创建（或复用）一个 agent 会话。 */
  async createAgent(sessionId) {
    const ctx = this.ctx;
    const sessionIdBrand = brandSessionId(sessionId);
    const agentOptions = {};
    if (this.config.agent?.provider) agentOptions.provider = this.config.agent.provider;
    if (this.config.agent?.model) agentOptions.model = this.config.agent.model;
    if (this.config.agent?.maxTokens) agentOptions.maxTokens = this.config.agent.maxTokens;

    const handle = await ctx.agents.create({
      sessionId: sessionIdBrand,
      meta: {
        cwd: this.config.agent?.cwd || process.cwd(),
      },
      agentOptions,
    });
    return handle;
  }

  /** 释放（销毁）一个会话 agent。 */
  async disposeAgent(sessionId) {
    const entry = this.agents.get(sessionId);
    if (entry) {
      try {
        await entry.handle.dispose();
      } catch (err) {
        this.ctx.logger?.warn?.(`[dsh-im] dispose ${sessionId}: ${err.message}`);
      }
      this.agents.delete(sessionId);
      this.outBuffer.delete(sessionId);
    }
  }

  /** 空闲回收：定期销毁长期空闲的会话。 */
  startIdleReaper() {
    const idleTimeout = this.config.agent?.idleTimeoutMs ?? 30 * 60 * 1000;
    if (!idleTimeout || idleTimeout <= 0) return () => {};
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [sessionId, entry] of this.agents) {
        if (now - entry.lastActive > idleTimeout) {
          this.ctx.logger?.info?.(`[dsh-im] reaping idle session ${sessionId}`);
          this.disposeAgent(sessionId);
        }
      }
    }, Math.min(idleTimeout, 60_000));
    return () => clearInterval(timer);
  }

  /**
   * 会话事件回调：聚合 assistant 输出，回合结束时回传对应 IM。
   * @param {import('@deepseek-ai/dsh-session').Session} session
   * @param {import('@deepseek-ai/dsh-session').SessionEvent} event
   */
  _onSessionEvent(session, event) {
    const sessionId = String(session.id);
    const route = this.resolveSession(sessionId);
    if (!route) return;
    const adapter = this.channels.get(route.channel);
    if (!adapter) return;

    const buf = this.outBuffer.get(sessionId) ?? { text: '', timer: null, turnOpen: false };
    this.outBuffer.set(sessionId, buf);

    switch (event.type) {
      case 'turn/start':
        buf.turnOpen = true;
        break;
      case 'assistant/chunk': {
        const text = event.data?.text ?? event.data?.delta ?? '';
        if (text) buf.text += text;
        break;
      }
      case 'assistant/message': {
        // 有些实现只发 message 不发 chunk，兜底取全文
        const text = event.data?.text ?? '';
        if (text && !buf.text) buf.text = text;
        break;
      }
      case 'turn/end': {
        buf.turnOpen = false;
        const out = buf.text.trim();
        buf.text = '';
        if (out) {
          adapter.send(route.peerId, out).catch((err) => {
            this.ctx.logger?.error?.(`[dsh-im] send to ${route.channel}:${route.peerId}: ${err.message}`);
          });
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * 审批请求回调（waterfall）：把审批请求推送到 IM，等待用户应答。
   * @param {import('@deepseek-ai/dsh-user-approval').ApprovalRequest} req
   * @param {()=>Promise<string>} next
   */
  async _onApprovalRequest(req, next) {
    const sessionId = String(req.agent.id);
    const route = this.resolveSession(sessionId);
    if (!route) return next();

    const adapter = this.channels.get(route.channel);
    if (!adapter) return next();

    const approvalId = randomUUID();
    const timeoutMs = this.config.approval?.timeoutMs ?? 5 * 60 * 1000;

    const prompt = [
      `🔐 需要你的审批`,
      `工具: ${req.toolName}`,
      req.reason ? `原因: ${req.reason}` : null,
      `请回复「批准」继续，或「拒绝」取消（${Math.round(timeoutMs / 60000)} 分钟内有效）。`,
    ].filter(Boolean).join('\n');

    const outcomePromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(approvalId);
        resolve('rejected');
      }, timeoutMs);
      this.pendingApprovals.set(approvalId, { resolve, timer });
    });

    // 推送到 IM
    await adapter.send(route.peerId, prompt).catch(() => {});

    const outcome = await outcomePromise;
    return outcome === 'allowed-once' ? 'allowed-once' : 'rejected';
  }

  /** 处理来自 IM 的审批应答（「批准」/「拒绝」）。返回是否消费了该消息。 */
  handleApprovalReply(channel, peerId, text) {
    const sessionId = sessionIdFor(channel, peerId);
    const answer = String(text).trim();
    let decided = false;
    let outcome = null     ;

    if (/^批准|^同意|^允许|^yes|^y$/i.test(answer)) {
      outcome = 'allowed-once';
      decided = true;
    } else if (/^拒绝|^不同意|^no|^n$/i.test(answer)) {
      outcome = 'rejected';
      decided = true;
    }
    if (!decided) return false;

    for (const [id, pending] of this.pendingApprovals) {
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(id);
      pending.resolve(outcome);
      return true;
    }
    return false;
  }

  /**
   * 主动推送：向任意渠道的对端发文本。
   * @param {string} channel
   * @param {string} peerId
   * @param {string} text
   */
  async push(channel, peerId, text) {
    const adapter = this.channels.get(channel);
    if (!adapter) throw new Error(`[dsh-im] unknown channel: ${channel}`);
    return adapter.send(peerId, text);
  }

  /**
   * 主动任务：唤醒对端 agent 会话执行 prompt，返回最终回复文本。
   * @param {string} channel
   * @param {string} peerId
   * @param {string} prompt
   * @returns {Promise<string|null>}
   */
  async task(channel, peerId, prompt) {
    const adapter = this.channels.get(channel);
    if (!adapter) throw new Error(`[dsh-im] unknown channel: ${channel}`);
    const sessionId = sessionIdFor(channel, peerId);

    // 捕获本次任务的输出
    const captured = new Promise((resolve) => {
      const prev = this.outBuffer.get(sessionId);
      const text = prev?.text ?? '';
      const handler = (session, event) => {
        if (String(session.id) !== sessionId) return;
        if (event.type === 'assistant/chunk') {
          text += event.data?.text ?? event.data?.delta ?? '';
        } else if (event.type === 'assistant/message') {
          if (!text) text += event.data?.text ?? '';
        } else if (event.type === 'turn/end') {
          this.ctx.off('session/event', handler);
          resolve(text.trim() || null);
        }
      };
      this.ctx.on('session/event', handler);
      // 兜底超时
      setTimeout(() => {
        this.ctx.off('session/event', handler);
        resolve(text.trim() || null);
      }, this.config.agent?.taskTimeoutMs ?? 5 * 60 * 1000);
    });

    await this.dispatch(sessionId, prompt);
    return captured;
  }

  /** 停止并清理所有会话与审批。 */
  async disposeAll() {
    for (const [id, pending] of this.pendingApprovals) {
      clearTimeout(pending.timer);
    }
    this.pendingApprovals.clear();
    const entries = [...this.agents.entries()];
    this.agents.clear();
    for (const [sessionId] of entries) {
      await this.disposeAgent(sessionId);
    }
    this.outBuffer.clear();
  }
}
