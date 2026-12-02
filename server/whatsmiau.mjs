import { observeOperation, currentRequestId, recordOperation, summarizeResult } from './observability.mjs';
const connectionStates = new Map();
const connectionStateCheckedAt = new Map();
const connectionStateRequests = new Map();

function cacheKey(config = {}) {
  return `${String(config.url || '').trim()}::${String(config.instancia || '').trim()}`;
}

function requiredConfig(config = {}) {
  const url = String(config.url || '').trim();
  const apiKey = String(config.apiKey || '').trim();
  const instancia = String(config.instancia || '').trim();
  if (!url || !apiKey || !instancia) {
    throw new Error('Informe a URL, a API key e o nome da instância WhatsMiau.');
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('A URL do WhatsMiau precisa ser válida e começar com http:// ou https://.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Use uma URL HTTP(S) do WhatsMiau sem credenciais, parâmetros ou fragmento.');
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const base = parsed.toString().replace(/\/+$/, '');
  return { base, apiKey, instancia };
}

export async function requestWhatsMiau(config, path, options = {}) {
  const action = path.startsWith('/instance/connectionState/') ? 'connection_state' : path.startsWith('/instance/connect/') ? 'connect' : path.startsWith('/webhook/set/') ? 'configure_webhook' : path.startsWith('/message/sendText/') ? 'send_text' : path.startsWith('/chat/whatsappNumbers/') ? 'validate_recipient' : 'other';
  return observeOperation('whatsmiau.api', { provider: 'whatsmiau', action }, () => requestWhatsMiauInternal(config, path, options), result => summarizeResult(result, 'WHATSMIAU_API_REJECTED'));
}

async function requestWhatsMiauInternal(config, path, { method = 'GET', body, timeoutMs = 12000 } = {}) {
  const { base, apiKey } = requiredConfig(config);
  const endpoint = `${base}/v1${path.startsWith('/') ? path : `/${path}`}`;
  const headers = { apikey: apiKey };
  const requestId = currentRequestId();
  if (requestId) headers['X-Request-ID'] = requestId;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(endpoint, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw err instanceof Error ? err : new Error('Não foi possível acessar o WhatsMiau.');
  }

  const raw = await response.text().catch(() => '');
  let data = {};
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = { message: raw.slice(0, 300) };
    }
  }
  if (!response.ok) {
    const detail = data?.error?.message || data?.error || data?.message || data?.detail;
    const error = new Error(typeof detail === 'string' && detail ? detail : `WhatsMiau HTTP ${response.status}`);
    error.upstreamStatus = response.status;
    throw error;
  }
  return data;
}

export async function getWhatsMiauConnectionState(config) {
  const { instancia } = requiredConfig(config);
  const key = cacheKey(config);
  try {
    const data = await requestWhatsMiau(config, `/instance/connectionState/${encodeURIComponent(instancia)}`);
    const state = String(data?.state || data?.instance?.state || '').toLowerCase();
    connectionStates.set(key, state);
    connectionStateCheckedAt.set(key, Date.now());
    return { state, data };
  } catch (err) {
    connectionStates.set(key, 'error');
    connectionStateCheckedAt.set(key, Date.now());
    throw err;
  }
}

export function setWhatsMiauConnectionState(config, state) {
  const key = cacheKey(config);
  connectionStates.set(key, String(state || '').toLowerCase());
  connectionStateCheckedAt.set(key, Date.now());
}

export function getCachedWhatsMiauConnectionState(config) {
  return connectionStates.get(cacheKey(config)) || '';
}

export async function refreshWhatsMiauConnectionState(config, maxAgeMs = 4000) {
  const key = cacheKey(config);
  if (Date.now() - (connectionStateCheckedAt.get(key) || 0) < maxAgeMs) {
    return { state: connectionStates.get(key) || '', data: null };
  }
  const pending = connectionStateRequests.get(key);
  if (pending) return pending;
  const request = getWhatsMiauConnectionState(config).finally(() => connectionStateRequests.delete(key));
  connectionStateRequests.set(key, request);
  return request;
}

export async function sendWhatsMiauText(config, number, text) {
  const { instancia } = requiredConfig(config);
  const digits = String(number || '').replace(/\D/g, '');
  const matches = await requestWhatsMiau(config, `/chat/whatsappNumbers/${encodeURIComponent(instancia)}`, {
    method: 'POST',
    body: { numbers: [digits] },
  });
  const recipient = Array.isArray(matches)
    ? matches.find((item) => String(item?.number || '').replace(/\D/g, '') === digits) || matches[0]
    : null;
  if (!recipient || recipient.exists !== true) {
    recordOperation({ operation: 'whatsmiau.validate_recipient', provider: 'whatsmiau', outcome: 'error', recipient_exists: false, error: { code: 'WHATSMIAU_RECIPIENT_NOT_CONFIRMED' } });
    throw new Error('O número de destino não foi confirmado como registrado no WhatsApp.');
  }
  recordOperation({ operation: 'whatsmiau.validate_recipient', provider: 'whatsmiau', outcome: 'success', recipient_exists: true, destination_type: recipient.lid ? 'lid' : recipient.jid ? 'jid' : 'number' });

  // WhatsMiau/whatsmeow may require the contact's LID for direct messages.
  const destination = String(recipient.lid || recipient.jid || digits).trim();
  const result = await requestWhatsMiau(config, `/message/sendText/${encodeURIComponent(instancia)}`, {
    method: 'POST',
    body: { number: destination, text: String(text) },
  });
  recordOperation({ operation: 'whatsmiau.send_result', provider: 'whatsmiau', outcome: 'success', provider_message_id_present: Boolean(result?.key?.id) });
  return {
    sent: true,
    sentViaWhatsApp: true,
    provider: 'whatsmiau',
    official: false,
    messageId: result?.key?.id || null,
  };
}

export async function configureWhatsMiauWebhook(config, url, webhookToken) {
  const { instancia } = requiredConfig(config);
  return requestWhatsMiau(config, `/webhook/set/${encodeURIComponent(instancia)}`, {
    method: 'POST',
    body: {
      webhook: {
        enabled: true,
        url,
        headers: { Authorization: `Bearer ${webhookToken}` },
        base64: false,
        events: ['MESSAGES_UPSERT'],
      },
    },
  });
}
