/**
 * dsh-im — 企业微信(WeCom) 渠道适配器。
 *
 * 基于企业微信「接收消息服务器」回调实现：
 *  - 入站：HTTP 回调（GET 校验 + POST 消息），使用 WXBizMsgCrypt 的
 *    AES-256-CBC 解密 + SHA1 签名校验；
 *  - 出站：通过「发送应用消息」API 主动回复。
 *
 * 依赖：
 *  - 企业微信应用（corpId / corpSecret / agentId）；
 *  - 回调配置：Token / EncodingAESKey，回调 URL 指向插件挂载的 HTTP 路由。
 *
 * 本实现自带 WXBizMsgCrypt 的 Node 实现（AES + 签名），无第三方依赖。
 */

import crypto from 'node:crypto';

/** 企业微信 API 基址。 */
const WECOM_API = 'https://qyapi.weixin.qq.com/cgi-bin';

/** PKCS7 填充。 */
function pkcs7Pad(buf, blockSize = 32) {
  const pad = blockSize - (buf.length % blockSize);
  const padding = Buffer.alloc(pad, pad);
  return Buffer.concat([buf, padding]);
}

function pkcs7Unpad(buf) {
  if (buf.length === 0) return buf;
  const pad = buf[buf.length - 1];
  if (pad < 1 || pad > 32) return buf;
  return buf.subarray(0, buf.length - pad);
}

/** 企业微信消息加解密（WXBizMsgCrypt）。 */
class WXBizMsgCrypt {
  constructor(token, encodingAESKey, corpId) {
    this.token = token;
    this.corpId = corpId;
    // EncodingAESKey 是 43 位 base64，去掉末尾 '=' 后解码为 32 字节 AES Key
    const aesKey = Buffer.from(encodingAESKey + '=', 'base64');
    this.aesKey = aesKey;
    this.iv = aesKey.subarray(0, 16);
  }

  /** SHA1 签名。 */
  getSignature(timestamp, nonce, encrypt) {
    const arr = [this.token, timestamp, nonce, encrypt].sort();
    const str = arr.join('');
    return crypto.createHash('sha1').update(str).digest('hex');
  }

  /** 解密消息体。 */
  decrypt(encrypt) {
    const decipher = crypto.createDecipheriv('aes-256-cbc', this.aesKey, this.iv);
    decipher.setAutoPadding(false);
    let decrypted = Buffer.concat([decipher.update(Buffer.from(encrypt, 'base64')), decipher.final()]);
    decrypted = pkcs7Unpad(decrypted);
    // 结构: random(16) + msgLen(4, 网络序) + msg + corpId
    const msgLen = decrypted.readUInt32BE(16);
    const msg = decrypted.subarray(20, 20 + msgLen).toString('utf8');
    const fromCorpId = decrypted.subarray(20 + msgLen).toString('utf8');
    if (fromCorpId !== this.corpId) throw new Error('corpId 不匹配');
    return msg;
  }
}

export function createWeComAdapter(config = {}) {
  const corpId = config.corpId || '';
  const corpSecret = config.corpSecret || '';
  const agentId = config.agentId || '';
  const token = config.token || '';
  const encodingAESKey = config.encodingAESKey || '';
  const path = config.path ?? '/wecom';
  let accessToken = null;
  let tokenExpiresAt = 0;
  let onMessage = null;
  let crypt = null;

  if (token && encodingAESKey && corpId) {
    crypt = new WXBizMsgCrypt(token, encodingAESKey, corpId);
  }

  async function getAccessToken() {
    if (accessToken && Date.now() < tokenExpiresAt - 60_000) return accessToken;
    const url = `${WECOM_API}/gettoken?corpid=${corpId}&corpsecret=${corpSecret}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.errcode !== 0) throw new Error(`企微 token 错误: ${data.errmsg}`);
    accessToken = data.access_token;
    tokenExpiresAt = Date.now() + (data.expires_in ?? 7200) * 1000;
    return accessToken;
  }

  /** 校验 GET 请求（URL 验证）。 */
  function verifyUrl(msgSignature, timestamp, nonce, echostr) {
    if (!crypt) throw new Error('企微回调加解密未配置');
    const signature = crypt.getSignature(timestamp, nonce, echostr);
    if (signature !== msgSignature) throw new Error('签名校验失败');
    return crypt.decrypt(echostr);
  }

  /** 处理 POST 回调消息。 */
  function handleCallback(msgSignature, timestamp, nonce, encryptedXml) {
    if (!crypt) throw new Error('企微回调加解密未配置');
    const signature = crypt.getSignature(timestamp, nonce, encryptedXml);
    if (signature !== msgSignature) throw new Error('签名校验失败');
    const xml = crypt.decrypt(encryptedXml);
    // 解析 XML 中的 MsgType / FromUserName / Content
    const extract = (tag) => {
      const m = xml.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`));
      return m ? m[1] : null;
    };
    const msgType = extract('MsgType');
    const fromUser = extract('FromUserName');
    const content = extract('Content');
    if (msgType === 'text' && fromUser && content) {
      onMessage?.({
        channel: 'wecom',
        peerId: `single:${fromUser}`,
        text: content,
        senderId: fromUser,
        raw: xml,
      });
    }
    return '';
  }

  /** 发送应用消息。 */
  async function sendText(peerId, text) {
    const token = await getAccessToken();
    const touser = peerId.startsWith('single:') ? peerId.slice(7) : peerId;
    const body = {
      touser,
      msgtype: 'text',
      agentid: Number(agentId),
      text: { content: text },
    };
    const res = await fetch(`${WECOM_API}/message/send?access_token=${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.errcode !== 0) throw new Error(`企微发送错误: ${data.errmsg}`);
    return 'ok';
  }

  const adapter = {
    name: 'wecom',
    async start() {
      onMessage = adapter.onMessage;
      if (!corpId || !corpSecret || !agentId) {
        throw new Error('[dsh-im] wecom 需要 corpId / corpSecret / agentId');
      }
    },
    async stop() {},
    async send(peerId, text) {
      return sendText(peerId, text);
    },
    getPath() {
      return path;
    },
    verifyUrl,
    handleCallback,
    getSignature(timestamp, nonce, encrypt) {
      if (!crypt) throw new Error('企微回调未配置');
      return crypt.getSignature(timestamp, nonce, encrypt);
    },
  };

  return adapter;
}
