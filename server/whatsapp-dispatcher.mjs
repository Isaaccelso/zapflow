import { observeOperation, enrich, recordFailure, recordOperation, providerName, describeError } from './observability.mjs';
import crypto from 'crypto';
import { getSetting, setSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { sendWhatsAppText as sendBaileysText, getWhatsAppStatus } from './baileys.mjs';
import { getCachedWhatsMiauConnectionState, refreshWhatsMiauConnectionState, sendWhatsMiauText } from './whatsmiau.mjs';

// Segredo do webhook: vai na URL cadastrada no gateway (?token=) ou no header X-ZapFlow-Token.
// Sem ele (ou sem a assinatura da Meta), qualquer um que alcançasse o servidor injetava mensagens
// e fazia o número conectado responder para qualquer telefone.
export function getWebhookToken() {
  let t = String(getSetting('webhook_token', '') || '');
  if (!t) {
    t = 'zwh_' + crypto.randomBytes(20).toString('hex');
    setSetting('webhook_token', t);
  }
  return t;
}

function hasValidWebhookToken(req) {
  const provided = String(req.query?.token || req.headers['x-zapflow-token'] || '');
  const t = getWebhookToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(t);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function getActiveWhatsAppProvider() {
  const store = getSetting('garimpo_connections', {}) || {};
  const explicit = store.active?.whatsapp;
  if (explicit) return explicit;
  const metaCfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (metaCfg.phoneNumberId && metaCfg.token) return 'meta';
  return 'baileys';
}

export async function sendWhatsAppTextUnified(phone, text, opts = {}) {
  return observeOperation('whatsapp.send_text', { provider: providerName(getActiveWhatsAppProvider()) }, () => dispatchWhatsAppText(phone, text, opts), result => {
    const sent = result?.sent ?? result?.sentViaWhatsApp ?? false;
    return { sent, outcome: sent ? 'success' : 'error', ...(!sent ? { error: describeError(result?.reason, 'WHATSAPP_SEND_FAILED') } : {}) };
  });
}

async function dispatchWhatsAppText(phone, text, opts = {}) {
  const digits = cleanDigits(phone);
  if (!digits || !text) return { sent: false, reason: 'Telefone ou mensagem vazios.' };

  const provider = getActiveWhatsAppProvider();

  if (provider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (!cfg.phoneNumberId || !cfg.token) {
      return { sent: false, provider: 'meta', reason: 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).' };
    }
    try {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: digits,
          type: 'text',
          text: { preview_url: false, body: String(text) },
        }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        recordOperation({ operation: 'whatsapp.provider_response', provider: 'meta', outcome: 'error', error: { code: 'UPSTREAM_HTTP_' + resp.status, upstream_status: resp.status } });
        return {
          sent: false,
          provider: 'meta',
          reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}`,
        };
      }
      return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
    } catch (err) {
      return { sent: false, provider: 'meta', reason: err?.message || 'Erro de rede na Meta Cloud API.' };
    }
  }

  if (provider === 'evolution') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'evolution');
    if (!cfg.url || !cfg.apiKey || !cfg.instancia) {
      return { sent: false, provider: 'evolution', reason: 'Evolution API incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'evolution', reason: `Evolution HTTP ${resp.status}` };
      return { sent: true, provider: 'evolution', official: false };
    } catch (err) {
      return { sent: false, provider: 'evolution', reason: err?.message || 'Erro Evolution API' };
    }
  }

  if (provider === 'whatsmiau') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'whatsmiau');
    try {
      return await sendWhatsMiauText(cfg, digits, text);
    } catch (err) {
      return { sent: false, provider: 'whatsmiau', reason: err?.message || 'Erro na API WhatsMiau.' };
    }
  }

  if (provider === 'zapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'zapi');
    if (!cfg.instancia || !cfg.token) {
      return { sent: false, provider: 'zapi', reason: 'Z-API incompleta.' };
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.clientToken) headers['Client-Token'] = cfg.clientToken;
      const resp = await fetch(
        `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: digits, message: String(text) }),
          signal: AbortSignal.timeout(12000),
        }
      );
      if (!resp.ok) return { sent: false, provider: 'zapi', reason: `Z-API HTTP ${resp.status}` };
      return { sent: true, provider: 'zapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'zapi', reason: err?.message || 'Erro Z-API' };
    }
  }

  if (provider === 'uazapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'uazapi');
    if (!cfg.url || !cfg.token) {
      return { sent: false, provider: 'uazapi', reason: 'UAZAPI incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: cfg.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'uazapi', reason: `UAZAPI HTTP ${resp.status}` };
      return { sent: true, provider: 'uazapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'uazapi', reason: err?.message || 'Erro UAZAPI' };
    }
  }

  if (provider === 'waha') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'waha');
    if (!cfg.url) {
      return { sent: false, provider: 'waha', reason: 'WAHA não configurado.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      const resp = await fetch(`${base}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session: cfg.session || 'default',
          chatId: `${digits}@c.us`,
          text: String(text),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'waha', reason: `WAHA HTTP ${resp.status}` };
      return { sent: true, provider: 'waha', official: false };
    } catch (err) {
      return { sent: false, provider: 'waha', reason: err?.message || 'Erro WAHA' };
    }
  }

  // Fallback: Baileys local (não oficial)
  const res = await sendBaileysText(phone, text, opts);
  return { ...res, sent: Boolean(res.sentViaWhatsApp), provider: 'baileys', official: false };
}

export function getWhatsAppStatusUnified() {
  const base = getWhatsAppStatus();
  const activeProvider = getActiveWhatsAppProvider();
  if (activeProvider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const configured = Boolean(cfg.phoneNumberId && cfg.token);
    return {
      ...base,
      activeProvider: 'meta',
      official: true,
      status: configured ? 'connected' : 'disconnected',
      connectedUser: configured ? { id: cfg.phoneNumberId, name: `Meta Cloud API (${cfg.phoneNumberId})` } : null,
    };
  }
  if (activeProvider === 'whatsmiau') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'whatsmiau');
    const configured = Boolean(cfg.url && cfg.apiKey && cfg.instancia);
    const state = getCachedWhatsMiauConnectionState(cfg);
    const connected = state === 'open';
    const status = connected ? 'connected' : ['connecting', 'pairing', 'qr'].includes(state) ? (state === 'qr' ? 'qr' : 'connecting') : 'disconnected';
    return {
      ...base,
      activeProvider: 'whatsmiau',
      official: false,
      status,
      connectedUser: connected ? { id: cfg.instancia, name: `WhatsMiau (${cfg.instancia})` } : null,
      lastError: state === 'error' ? 'Não foi possível consultar o estado da instância WhatsMiau.' : configured ? null : 'Configure URL, API key e instância do WhatsMiau.',
    };
  }
  return {
    ...base,
    activeProvider,
    official: false,
  };
}

export async function refreshWhatsAppStatusUnified() {
  if (getActiveWhatsAppProvider() === 'whatsmiau') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'whatsmiau');
    await refreshWhatsMiauConnectionState(cfg).catch(error => recordFailure('whatsapp.refresh_state', error));
    const state = getCachedWhatsMiauConnectionState(cfg);
    if (state === 'error') enrich({ provider: 'whatsmiau', connection_state: state, error: { code: 'WHATSAPP_CONNECTION_STATE_FAILED' } });
  }
  return getWhatsAppStatusUnified();
}

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage }) {
  // Official Meta Cloud API Webhook Verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (mode === 'subscribe' && cfg.verifyToken && token === cfg.verifyToken) {
      return res.status(200).send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verify token inválido para o webhook da Meta.' });
  });

  // URL do webhook com o token, para o painel (rota autenticada: só a /api/whatsapp/webhook é pública).
  app.get('/api/whatsapp/webhook-info', (req, res) => {
    res.json({ ok: true, token: getWebhookToken(), path: '/api/whatsapp/webhook' });
  });

  // Official Meta Cloud API Webhook Receiver (+ generic JSON webhook for Evolution/Z-API/WAHA)
  app.post('/api/whatsapp/webhook', async (req, res) => {
    enrich({ operation: 'webhook.receive', auth_stage: 'provider_webhook' });
    try {
      const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
      const sig = req.headers['x-hub-signature-256'];
      // Aceita a assinatura da Meta (com o App Secret configurado) OU o token do webhook. Antes, sem o
      // header de assinatura, nada era conferido.
      let signedByMeta = false;
      if (cfg.appSecret && sig && req.body) {
        const expected = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(req.rawBody || Buffer.from(JSON.stringify(req.body))).digest('hex');
        if (String(sig).length !== expected.length || !crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected))) {
          enrich({ auth_outcome: 'rejected', error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });
          return res.status(401).json({ error: 'Assinatura X-Hub-Signature-256 inválida.' });
        }
        signedByMeta = true;
      }
      if (!signedByMeta && !hasValidWebhookToken(req)) {
        enrich({ auth_outcome: 'rejected', error: { code: 'WEBHOOK_TOKEN_INVALID' } });
        return res.status(401).json({ error: 'Webhook sem assinatura da Meta e sem token válido. Use a URL mostrada em Conexões → WhatsApp.' });
      }

      enrich({ auth_outcome: 'accepted' });
      const body = req.body || {};
      // 1) Official Meta Cloud API payload
      if (Array.isArray(body.entry)) {
        for (const entry of body.entry) {
          for (const change of entry.changes || []) {
            const val = change.value || {};
            const contacts = val.contacts || [];
            for (const msg of val.messages || []) {
              const from = cleanDigits(msg.from);
              const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
              if (!from || !text) continue;
              const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
              if (typeof onIncomingMessage === 'function') {
                await onIncomingMessage({ phone: from, name: contactName, text, waId: msg.id, provider: 'meta' });
              }
            }
          }
        }
        return res.status(200).json({ ok: true, provider: 'meta' });
      }

      // 2) WAHA (qualquer motor: WEBJS, NOWEB, GOWS):
      //    { event: 'message', session, payload: { id, from: '5566...@c.us', fromMe, body } }
      //    https://waha.devlike.pro/docs/how-to/events/
      if (typeof body.event === 'string' && body.payload && typeof body.payload === 'object') {
        const p = body.payload;
        const jid = String(p.from || '');
        // @lid não traz o número do cliente; grupos e status não são conversa de atendimento.
        const direct = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net');
        if (body.event === 'message' && !p.fromMe && direct && p.body && typeof onIncomingMessage === 'function') {
          const phone = cleanDigits(jid.split('@')[0]);
          await onIncomingMessage({
            phone,
            name: p._data?.notifyName || p._data?.pushName || phone,
            text: String(p.body),
            waId: p.id,
            provider: 'waha',
          });
        }
        return res.status(200).json({ ok: true, provider: 'waha' });
      }

      // 3) Generic webhook payload (Evolution / Z-API / UAZAPI)
      const phone = cleanDigits(body.phone || body.from || body.data?.key?.remoteJid || '');
      const text =
        body.text?.message ||
        body.message?.conversation ||
        body.data?.message?.conversation ||
        body.data?.message?.extendedTextMessage?.text ||
        body.body ||
        '';
      // Grupo, status, canal e mensagem que o próprio número mandou não são atendimento:
      // responder geraria conversa em laço ou a IA falando dentro de grupo.
      const chat = String(body.data?.key?.remoteJid || body.message?.chatid || body.chatId || body.phone || body.from || '');
      const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
      const notChat = Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
      if (!fromMe && !notChat && phone && text && typeof onIncomingMessage === 'function') {
        await onIncomingMessage({
          phone,
          name: body.pushName || body.senderName || phone,
          text: String(text),
          waId: body.data?.key?.id || body.messageId || body.id || undefined,
          provider: getActiveWhatsAppProvider(),
        });
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      recordFailure('webhook.whatsapp', err);
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });

  app.post('/api/webhooks/whatsmiau', async (req, res) => {
    enrich({ operation: 'webhook.receive', provider: 'whatsmiau', auth_stage: 'provider_webhook' });
    try {
      if (getActiveWhatsAppProvider() !== 'whatsmiau') {
        enrich({ ignored_reason: 'INACTIVE_PROVIDER', active_provider: providerName(getActiveWhatsAppProvider()) });
        return res.status(200).json({ ok: true, ignored: true });
      }
      const cfg = getDecryptedConnectionConfig('whatsapp', 'whatsmiau');
      const expected = Buffer.from(`Bearer ${cfg.webhookToken || ''}`);
      const provided = Buffer.from(String(req.headers.authorization || ''));
      if (!cfg.webhookToken || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        enrich({ auth_outcome: 'rejected', error: { code: !cfg.webhookToken ? 'WEBHOOK_TOKEN_NOT_CONFIGURED' : !req.headers.authorization ? 'WEBHOOK_TOKEN_MISSING' : 'WEBHOOK_TOKEN_INVALID' } });
        return res.status(401).json({ ok: false, error: 'Token do webhook WhatsMiau inválido.' });
      }
      const body = req.body || {};
      const event = String(body.event || '').toLowerCase().replace(/_/g, '.');
      if (event && event !== 'messages.upsert') {
        enrich({ auth_outcome: 'accepted', webhook_event: ['connection.update','messages.update','send.message','qrcode.updated'].includes(event) ? event : 'other', ignored_reason: 'UNSUPPORTED_EVENT' });
        return res.status(200).json({ ok: true, ignored: true });
      }

      const items = Array.isArray(body.data) ? body.data : [body.data || body];
      let processed = 0;
      const ignored = { own_message: 0, group_or_broadcast: 0, unsupported_message: 0, no_handler: 0, duplicate_message: 0 };
      enrich({ auth_outcome: 'accepted', webhook_event: 'messages.upsert', received_count: items.length });
      for (const item of items) {
        const key = item?.key || {};
        const remoteJid = String(key.remoteJid || item?.remoteJid || '');
        if (key.fromMe === true || item?.fromMe === true) { ignored.own_message++; continue; }
        if (/@(g\.us|newsletter)$/.test(remoteJid) || remoteJid === 'status@broadcast') { ignored.group_or_broadcast++; continue; }
        const phone = cleanDigits(remoteJid || item?.phone || item?.from);
        const message = item?.message || {};
        const text =
          message.conversation ||
          message.extendedTextMessage?.text ||
          message.imageMessage?.caption ||
          message.videoMessage?.caption ||
          message.documentMessage?.caption ||
          message.buttonsResponseMessage?.selectedDisplayText ||
          message.listResponseMessage?.title ||
          '';
        if (phone && text && typeof onIncomingMessage === 'function') {
          const result = await onIncomingMessage({
            phone,
            name: item?.pushName || phone,
            text: String(text),
            waId: key.id || item?.id || undefined,
            provider: 'whatsmiau',
          });
          if (result?.duplicate) ignored.duplicate_message++;
          else processed += 1;
          enrich({ processed_count: processed });
        } else if (!phone || !text) ignored.unsupported_message++;
        else ignored.no_handler++;
      }
      enrich({ processed_count: processed, ignored_count: items.length - processed, ignored_breakdown: ignored, ignored: processed === 0 });
      return res.status(200).json({ ok: true, provider: 'whatsmiau' });
    } catch (err) {
      recordFailure('webhook.whatsmiau', err);
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsMiau.' });
    }
  });
}
