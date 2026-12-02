import pino from 'pino';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { readFileSync } from 'node:fs';

const storage = new AsyncLocalStorage();
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const env = process.env;
const rate = (value, fallback) => value == null || value === '' || !Number.isFinite(Number(value)) ? fallback : Math.max(0, Math.min(1, Number(value)));
const slowMs = Number(env.LOG_SLOW_MS) > 0 ? Number(env.LOG_SLOW_MS) : 1000;
const sampleRate = rate(env.LOG_READ_SAMPLE_RATE, 0.05);
const pollingRate = rate(env.LOG_POLL_SAMPLE_RATE, 0);
const levels = ['trace','debug','info','warn','error','fatal','silent'];
export const logger = pino({
  level: levels.includes(env.LOG_LEVEL) ? env.LOG_LEVEL : 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: label => ({ level: label }) },
  base: {
    service: 'zapflow', version: env.SERVICE_VERSION || version,
    environment: env.NODE_ENV || 'development', commit_hash: env.COMMIT_SHA || env.GIT_COMMIT || null,
    deployment_id: env.DEPLOYMENT_ID || null, region: env.REGION || null,
    instance_id: env.INSTANCE_ID || hostname(), node_version: process.version,
  },
});
const providers = new Set(['meta','evolution','whatsmiau','zapi','uazapi','waha','baileys','openai','anthropic','gemini','openrouter','ollama','groq','agentes_chat','agentes-chat','deepseek','mistral','xai','grok','google','custom','elevenlabs','pix_manual','mcp']);
export const providerName = value => providers.has(value) ? value : 'other';
export const internalId = value => typeof value === 'string' && /^(?:cnt|msg|ag|ord|exp|usr|prop|exec|prod|prj|inv|aiexec)_[a-zA-Z0-9_-]{1,80}$/.test(value) ? value : undefined;
const codePattern = /^(?:[A-Z][A-Z0-9_]{1,63}|-?\d{1,6})$/;
const code = value => codePattern.test(String(value ?? '')) ? String(value) : undefined;
// Never copy provider text, request bodies, URLs, credentials or arbitrary exception messages into logs.
export function describeError(value, fallback = 'OPERATION_FAILED') {
  const raw = typeof value === 'string' ? value : typeof value?.message === 'string' ? value.message : '';
  const upstream = Number(value?.upstreamStatus ?? value?.statusCode ?? value?.status);
  const status = upstream >= 400 && upstream <= 599 ? String(upstream) : raw.match(/\bHTTP\s+([45]\d\d)\b/i)?.[1];
  const category = value?.name === 'TimeoutError' || value?.name === 'AbortError' || /timeout|timed?\s*out|tempo limite|ETIMEDOUT|AbortError/i.test(raw) ? 'TIMEOUT'
    : /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed|erro de rede/i.test(raw) ? 'NETWORK_ERROR'
    : /desconectad|não conectado|not connected/i.test(raw) ? 'DISCONNECTED'
    : /token|assinatura|credencia|unauthorized|autenticação/i.test(raw) ? 'AUTHENTICATION_ERROR'
    : /orçamento|budget/i.test(raw) ? 'BUDGET_BLOCKED'
    : /não encontrad|not found/i.test(raw) ? 'NOT_FOUND'
    : /configure|configur|incomplet|preencha/i.test(raw) ? 'CONFIGURATION_ERROR'
    : status ? 'UPSTREAM_HTTP_' + status : fallback;
  const type = typeof value?.name === 'string' && /^(Error|TypeError|RangeError|SyntaxError|AbortError|TimeoutError|AggregateError)$/.test(value.name) ? value.name : undefined;
  // Keep only source locations; error messages and arbitrary stack text can contain personal data.
  const frames = typeof value?.stack === 'string' ? value.stack.split('\n').map(line => line.match(/(?:\/|\\)(server\/[a-zA-Z0-9_./-]+\.mjs:\d+:\d+)\)?$/)?.[1]).filter(Boolean).slice(0, 8) : [];
  return { code: code(value?.code) || category, ...(type ? { type } : {}), ...(status ? { upstream_status: Number(status) } : {}), ...(frames.length ? { stack_frames: frames } : {}) };
}
export function currentRequestId() { return storage.getStore()?.event.request_id; }
export function enrich(fields) {
  const ctx = storage.getStore();
  if (ctx && !ctx.done) Object.assign(ctx.event, fields);
}
export function recordFailure(operation, error, fallback) {
  const entry = { operation, outcome: 'error', error: describeError(error, fallback) };
  recordOperation(entry);
}
export function recordOperation(entry) {
  const ctx = storage.getStore();
  if (ctx && !ctx.done) {
    ctx.event.operation_count = (ctx.event.operation_count || 0) + 1;
    if (entry.outcome === 'error') {
      ctx.event.operation_failure_count = (ctx.event.operation_failure_count || 0) + 1;
      ctx.event.error = entry.error || { code: 'OPERATION_FAILED' };
    }
    const list = ctx.event.operations ||= [];
    if (list.length < 40) list.push(entry);
    else if (entry.outcome === 'error') list[39] = entry;
  } else {
    logger[entry.outcome === 'error' ? 'error' : 'info']({ event: 'operation.completed', request_id: ctx?.event.request_id || randomUUID(), ...entry });
  }
}
export function summarizeResult(result, fallback = 'BUSINESS_OPERATION_FAILED') {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return {};
  const sent = result.sent ?? result.sentViaWhatsApp;
  const failed = result.ok === false || result.success === false || sent === false || Boolean(result.error);
  return { ...(typeof sent === 'boolean' ? { sent } : {}), ...(failed ? { outcome: 'error', error: describeError(result.error || result.reason, fallback) } : {}) };
}
export async function observeOperation(operation, fields, fn, summarize = () => ({})) {
  const active = storage.getStore();
  if (!active || active.done) {
    const ctx = { event: { event: 'operation.completed', request_id: randomUUID(), ...(active?.event.request_id ? { parent_request_id: active.event.request_id } : {}), operation, ...fields }, done: false };
    const started = process.hrtime.bigint();
    try {
      const result = await storage.run(ctx, fn);
      Object.assign(ctx.event, { outcome: 'success', ...summarize(result) });
      return result;
    } catch (error) {
      ctx.event.error = describeError(error);
      ctx.event.outcome = 'error';
      throw error;
    } finally {
      ctx.done = true;
      ctx.event.duration_ms = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
      if (ctx.event.error) ctx.event.outcome = 'error';
      logger[ctx.event.outcome === 'error' ? 'error' : 'info'](ctx.event);
    }
  }
  const started = process.hrtime.bigint();
  const duration = () => Math.round(Number(process.hrtime.bigint() - started) / 1e6);
  try {
    const result = await fn();
    const summary = summarize(result);
    recordOperation({ operation, ...fields, duration_ms: duration(), outcome: 'success', ...summary });
    return result;
  } catch (error) {
    recordOperation({ operation, ...fields, duration_ms: duration(), outcome: 'error', error: describeError(error) });
    throw error;
  }
}
const pollingPaths = new Set(['/api/whatsapp/status','/api/auth/status','/api/health','/api/bootstrap']);
const staticPaths = new Set(['/mcp','/api/webhooks/whatsmiau','/api/webhooks/evolution','/api/whatsapp/webhook','/api/agentes-chat/webhook','/t/collect','/t/sdk.js']);
export function shouldKeep(event, random = Math.random) {
  if (!['success','ignored'].includes(event.outcome) || event.status_code >= 400 || event.duration_ms >= slowMs || event.force_keep) return true;
  if (!['GET','HEAD','OPTIONS'].includes(event.method)) return true;
  return random() < (pollingPaths.has(event.path) ? pollingRate : sampleRate);
}
export function wideEventMiddleware(req, res, next) {
  const initialPath = req.path;
  if (!initialPath.startsWith('/api/') && !staticPaths.has(initialPath) && !initialPath.startsWith('/r/')) return next();
  const event = { event: 'http.request.completed', request_id: randomUUID(), method: req.method };
  const ctx = { event, done: false };
  const started = process.hrtime.bigint();
  res.setHeader('X-Request-ID', event.request_id);
  // Inspect only a few result flags, never retain or serialize the response body.
  const json = res.json;
  res.json = function (body) {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const failed = body.ok === false || body.success === false || body.sent === false || body.sentViaWhatsApp === false || Boolean(body.error) && (res.statusCode >= 400 || body.jsonrpc === '2.0');
      if (failed) {
        event.error ||= describeError(body.error || body.reason, 'BUSINESS_OPERATION_FAILED');
        const explicit = code(body.code) || code(body.error?.code);
        if (explicit) event.error.code = explicit;
      }
      if (body.sent === true || body.sent === false) event.sent = body.sent;
      if (body.sentViaWhatsApp === true || body.sentViaWhatsApp === false) event.sent = body.sentViaWhatsApp;
      if (typeof body.ignored === 'boolean') event.ignored = body.ignored;
      if (typeof body.connected === 'boolean') event.connected = body.connected;
    }
    return json.call(this, body);
  };
  const finish = aborted => {
    if (ctx.done) return;
    ctx.done = true;
    event.path = typeof req.route?.path === 'string' && !req.route.path.includes('*') ? req.route.path : staticPaths.has(initialPath) ? initialPath : initialPath.startsWith('/r/') ? '/r/:id' : pollingPaths.has(initialPath) ? initialPath : '/unmatched';
    event.status_code = aborted ? 499 : res.statusCode;
    event.duration_ms = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    if (aborted) event.error ||= { code: 'CLIENT_DISCONNECTED' };
    if (event.status_code >= 400) event.error ||= { code: 'HTTP_' + event.status_code };
    event.outcome = event.error ? 'error' : 'success';
    if (event.ignored === true && event.outcome === 'success') event.outcome = 'ignored';
    if (req.authType === 'bearer' || req.authType === 'session') event.auth_type = req.authType;
    const userId = internalId(req.authUser?.id);
    if (userId) event.user_id = userId;
    const contactId = internalId(req.params?.id);
    if (event.path.startsWith('/api/contacts/') && contactId) event.contact_id ||= contactId;
    if (shouldKeep(event)) logger[event.outcome === 'error' ? 'error' : 'info'](event);
  };
  res.once('finish', () => finish(false));
  res.once('close', () => finish(!res.writableFinished));
  storage.run(ctx, next);
}
