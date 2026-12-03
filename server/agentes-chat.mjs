import crypto from 'node:crypto';
import { db, uid } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';

const API_VERSION_PATH = '/api/v1';
const REPLY_TIMEOUT_MS = Math.max(10_000, Number(process.env.AGENTES_CHAT_REPLY_TIMEOUT_MS) || 45_000);
const webhookReplies = new Map();

db.exec(`
  CREATE TABLE IF NOT EXISTS agentes_chat_threads (
    contact_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

function readConfig() {
  const cfg = getDecryptedConnectionConfig('ia', 'agentes_chat');
  const token = String(cfg.chave || '').trim();
  const channelId = String(cfg.canal || '').trim();
  if (!cfg.url || !token) {
    throw new Error('Configure a URL e o token do app em Configurações → Conexões → IA → Agentes Chat.');
  }
  let url;
  try {
    url = new URL(cfg.url);
  } catch {
    throw new Error('URL do Agentes Chat inválida.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use uma URL HTTP(S) válida do Agentes Chat, sem usuário, senha ou parâmetros.');
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error('O Agentes Chat precisa usar HTTPS fora de um servidor local.');
  }
  const base = url.toString().replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
  return {
    base,
    token,
    channelId,
    agentId: String(cfg.agentId || '').trim(),
    webhookSecret: String(cfg.webhookSecret || '').trim(),
  };
}

async function requestJson(url, cfg, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    signal: options.signal || AbortSignal.timeout(12_000),
  });
  let body = {};
  try { body = await response.json(); } catch {}
  if (!response.ok) {
    const detail = body?.error?.message || body?.error || body?.message || `HTTP ${response.status}`;
    throw new Error(`Agentes Chat: ${String(detail).slice(0, 220)}`);
  }
  return body;
}

export async function testAgentesChatConnection({ fetchImpl = fetch } = {}) {
  try {
    const cfg = readConfig();
    const result = await requestJson(`${cfg.base}${API_VERSION_PATH}/channels`, cfg, {}, fetchImpl);
    const channels = Array.isArray(result.channels) ? result.channels : [];
    const channel = cfg.channelId
      ? channels.find((item) => String(item.id || '') === cfg.channelId)
      : channels.find((item) => item.can_post && item.id);
    if (!channel) {
      return {
        ok: false,
        error: cfg.channelId
          ? 'Token válido, mas o canal configurado não foi liberado para o app ZapFlow.'
          : 'Token válido, mas não há canal com permissão de publicação para o app ZapFlow.',
      };
    }
    if (!channel.can_post) {
      return { ok: false, error: `O app lê o canal “${channel.name}”, mas não tem permissão para publicar nele.` };
    }
    const selection = cfg.channelId
      ? `canal “${channel.name}”`
      : `canal “${channel.name}” selecionado automaticamente`;
    return { ok: true, message: `Token aceito e ${selection} liberado para publicação. Confirme uma resposta do agente em uma conversa de teste.` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Falha ao conectar ao Agentes Chat.' };
  }
}

function messageForAgent(system, messages, module, feature) {
  const latest = [...(messages || [])].reverse().find((item) => item.role === 'user')?.content || '';
  const context = String(system || '').trim();
  const header = `Solicitação encaminhada pelo CRMZap (módulo: ${module}; tarefa: ${feature}). Siga o formato e o objetivo descritos pelo CRM e devolva apenas o conteúdo solicitado.`;
  const input = `\nENTRADA:\n${String(latest).trim().slice(0, 2800)}`;
  const contextBudget = Math.max(0, 7900 - header.length - input.length - 40);
  return `${header}${context ? `\nINSTRUÇÕES E CONTEXTO DO CRM:\n${context.slice(0, contextBudget)}` : ''}${input}`;
}

function acceptWebhookReply(message) {
  if (!message || message.author?.type !== 'agent' || !message.in_reply_to || !message.text) return;
  const reply = {
    text: String(message.text).trim(),
    agentId: String(message.author.id || ''),
    agentName: String(message.author.name || 'Agente Agentes Chat'),
    messageId: String(message.id || ''),
  };
  webhookReplies.set(String(message.in_reply_to), { ...reply, receivedAt: Date.now() });
  while (webhookReplies.size > 500) webhookReplies.delete(webhookReplies.keys().next().value);
}

export function handleAgentesChatWebhook(req, res) {
  try {
    const cfg = readConfig();
    if (!cfg.webhookSecret) return res.status(503).json({ ok: false, error: 'Webhook do Agentes Chat não está configurado.' });
    const id = String(req.get('webhook-id') || '');
    const timestamp = String(req.get('webhook-timestamp') || '');
    const signatures = String(req.get('webhook-signature') || '').split(/\s+/).filter(Boolean);
    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : '';
    const seconds = Number(timestamp);
    if (!id || !raw || !Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) {
      return res.status(400).json({ ok: false, error: 'Assinatura de webhook inválida ou expirada.' });
    }
    const secret = cfg.webhookSecret.replace(/^whsec_/, '');
    const key = Buffer.from(secret, 'base64');
    if (!key.length) return res.status(400).json({ ok: false, error: 'Segredo de webhook inválido.' });
    const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${raw}`).digest();
    const valid = signatures.some((entry) => {
      if (!entry.startsWith('v1,')) return false;
      try {
        const candidate = Buffer.from(entry.slice(3), 'base64');
        return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
      } catch { return false; }
    });
    if (!valid) return res.status(401).json({ ok: false, error: 'Assinatura de webhook inválida.' });

    const event = req.body;
    if (event?.type === 'message.created' && event.app_id && (!cfg.channelId || event.message?.channel_id === cfg.channelId)) {
      acceptWebhookReply(event.message);
    }
    return res.status(202).json({ ok: true });
  } catch {
    return res.status(400).json({ ok: false, error: 'Não foi possível validar o webhook.' });
  }
}

function responseFor(message, cfg, expectedTriggerId) {
  if (!message || message.author?.type !== 'agent') return null;
  if (message.in_reply_to !== expectedTriggerId) return null;
  const agentId = String(message.author.id || '');
  if (cfg.agentId && agentId !== cfg.agentId) {
    throw new Error('Outro agente respondeu no canal. Confira o ID permitido ou direcione o canal ao agente correto.');
  }
  const text = String(message.text || '').trim();
  return text ? {
    text,
    agentName: String(message.author.name || 'Agente Agentes Chat'),
    messageId: String(message.id || ''),
  } : null;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function sendAgentesChatMessage({ system, messages, contactId = null, sourceMessageId = null, module = 'general', feature = 'completion', executionId = '', fetchImpl = fetch, signal } = {}) {
  const cfg = readConfig();
  let channelId = cfg.channelId;
  if (!channelId) {
    const result = await requestJson(`${cfg.base}${API_VERSION_PATH}/channels`, cfg, {}, fetchImpl);
    const channel = (Array.isArray(result.channels) ? result.channels : []).find((item) => item.can_post && item.id);
    if (!channel) throw new Error('Agentes Chat: não há canal com permissão de publicação para o app ZapFlow.');
    channelId = String(channel.id);
  }
  const contactKey = contactId ? String(contactId) : null;
  let thread = contactKey
    ? db.prepare('SELECT channel_id, thread_id FROM agentes_chat_threads WHERE contact_id = ?').get(contactKey)
    : null;
  if (thread && thread.channel_id !== channelId) thread = null;

  const lastInbound = contactKey
    ? db.prepare("SELECT id FROM messages WHERE contact_id = ? AND sender = 'client' ORDER BY created_at DESC LIMIT 1").get(contactKey)
    : null;
  const isWhatsAppReply = module === 'agents' && feature === 'whatsapp_reply';
  const requestKey = isWhatsAppReply ? sourceMessageId || lastInbound?.id || executionId || uid('agmsg') : executionId || uid('agmsg');
  const sender = contactKey
    ? db.prepare('SELECT name FROM contacts WHERE id = ?').get(contactKey)?.name
    : null;
  const idempotencyKey = crypto.createHash('sha256').update(`zapflow:${contactKey || 'standalone'}:${requestKey}`).digest('hex').slice(0, 64);
  const posted = await requestJson(`${cfg.base}${API_VERSION_PATH}/messages`, cfg, {
    method: 'POST',
    signal: signal || AbortSignal.timeout(15_000),
    body: JSON.stringify({
      channel_id: channelId,
      ...(thread ? { thread_id: thread.thread_id } : {}),
      text: messageForAgent(system, messages, module, feature),
      sender: sender || 'CRMZap',
      idempotency_key: idempotencyKey,
    }),
  }, fetchImpl);
  const source = posted.message;
  if (!source?.id) throw new Error('Agentes Chat não retornou o ID da mensagem publicada.');

  const threadId = thread?.thread_id || source.thread_id || source.id;
  if (contactKey) {
    db.prepare(`INSERT INTO agentes_chat_threads (contact_id, channel_id, thread_id, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(contact_id) DO UPDATE SET
      channel_id=excluded.channel_id, thread_id=excluded.thread_id, updated_at=excluded.updated_at`)
      .run(contactKey, channelId, threadId, new Date().toISOString());
  }

  const deadline = Date.now() + REPLY_TIMEOUT_MS;
  let cursor = source.id;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Aguardando resposta do Agentes Chat foi cancelado.');
    const pushed = webhookReplies.get(source.id);
    if (pushed) {
      webhookReplies.delete(source.id);
      const answer = responseFor({ ...pushed, id: pushed.messageId, author: { type: 'agent', id: pushed.agentId, name: pushed.agentName }, in_reply_to: source.id }, cfg, source.id);
      if (answer) return answer;
    }

    const query = new URLSearchParams({ channel_id: channelId, after: cursor, limit: '100' });
    const result = await requestJson(`${cfg.base}${API_VERSION_PATH}/messages?${query}`, cfg, {
      signal: AbortSignal.timeout(Math.min(10_000, Math.max(1000, deadline - Date.now()))),
    }, fetchImpl);
    for (const message of result.messages || []) {
      const answer = responseFor(message, cfg, source.id);
      if (answer) return answer;
    }
    cursor = result.next_cursor || cursor;
    await pause(Math.min(5000, Math.max(0, deadline - Date.now())));
  }
  throw new Error('O agente não respondeu dentro do tempo limite. Confira o agente, o canal e a audiência “Atender todos”.');
}
