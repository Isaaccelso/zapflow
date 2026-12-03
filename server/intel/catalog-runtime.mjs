/**
 * Execução controlada e validação real do catálogo público (116 APIs).
 * Nunca trata HTTP 200 vazio, bloqueado ou com erro semântico como sucesso.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_API_CATALOG } from '../api-catalog.mjs';
import { getDecryptedConnectionConfig } from '../garimpo-system.mjs';
import { checkSsl } from '../ssl-check.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_REPORT_PATH = path.resolve(__dirname, '..', '..', 'data', 'api-audit-report.json');
const UA = 'ZapFlowOS/1.0 Consulta (+https://zapflow.local)';

let _auditCache = { mtimeMs: 0, byId: new Map(), summary: null, checkedAt: null };

export function getCatalogAuditMap() {
  try {
    if (!fs.existsSync(AUDIT_REPORT_PATH)) return _auditCache;
    const st = fs.statSync(AUDIT_REPORT_PATH);
    if (st.mtimeMs === _auditCache.mtimeMs) return _auditCache;
    const raw = JSON.parse(fs.readFileSync(AUDIT_REPORT_PATH, 'utf8'));
    const byId = new Map();
    for (const r of raw.results || []) {
      byId.set(r.id, {
        ok: Boolean(r.ok),
        classification: r.classification || (r.ok ? 'verified' : 'unavailable'),
        reason: r.reason || '',
        httpStatus: r.httpStatus || 0,
        ms: r.ms || 0,
      });
    }
    _auditCache = { mtimeMs: st.mtimeMs, byId, summary: raw.summary || null, checkedAt: raw.checkedAt || null };
  } catch {
    /* ignore */
  }
  return _auditCache;
}

export function validateCatalogPayload(tool, contentType, rawText, json, byteLength = 0) {
  const ct = String(contentType || '').toLowerCase();
  if (tool.expectBinary) {
    if (ct.startsWith('image/') && byteLength > 64) {
      return { ok: true, kind: 'binary_image', summary: `${ct.split(';')[0]} (${byteLength} bytes)` };
    }
    return { ok: false, kind: 'bad_format', error: `Esperava imagem válida, recebeu ${ct || 'resposta vazia'}.` };
  }

  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { ok: false, kind: 'empty', error: 'Resposta vazia da API externa.' };

  if (/^<!doctype html|^<html/i.test(trimmed) && !tool.expectHtml) {
    if (/cloudflare|just a moment|attention required|access denied|captcha/i.test(trimmed)) {
      return { ok: false, kind: 'blocked', error: 'API bloqueou a requisição com proteção anti-bot.' };
    }
    return { ok: false, kind: 'bad_format', error: 'API retornou página HTML em vez de dados estruturados.' };
  }

  if (json !== null && json !== undefined) {
    if (Array.isArray(json)) {
      if (json.length === 0) return { ok: false, kind: 'empty', error: 'API retornou lista vazia para o parâmetro consultado.' };
      return { ok: true, kind: 'json_array' };
    }
    if (typeof json === 'object') {
      if (json.erro === true || json.error === true) {
        return { ok: false, kind: 'semantic_error', error: String(json.message || json.msg || 'Registro não encontrado na API.') };
      }
      if (typeof json.error === 'string' && json.error && Object.keys(json).length <= 3) {
        return { ok: false, kind: 'semantic_error', error: json.error.slice(0, 140) };
      }
      if (json.status === 'ERROR' || json.status === 'error' || json.status === 'fail' || json.success === false) {
        const msg = Array.isArray(json.errors) && json.errors[0]?.message
          ? json.errors[0].message
          : (json.message || json.reason || json.error || 'A API informou erro na resposta.');
        return { ok: false, kind: 'semantic_error', error: String(msg).slice(0, 160) };
      }
      if (tool.id === 'cat_ean' && json.status === 0) {
        return { ok: false, kind: 'empty', error: 'Produto não encontrado para o código EAN informado.' };
      }
      if (Object.keys(json).length === 0) {
        return { ok: false, kind: 'empty', error: 'API retornou objeto JSON vazio.' };
      }
      return { ok: true, kind: 'json_object' };
    }
    return { ok: true, kind: 'json_scalar' };
  }

  if (tool.expectText || ct.includes('text/plain') || ct.includes('xml') || ct.includes('svg')) {
    if (trimmed.length < 2) return { ok: false, kind: 'empty', error: 'Resposta textual vazia.' };
    if (/^error[:\s]/i.test(trimmed)) return { ok: false, kind: 'semantic_error', error: trimmed.slice(0, 140) };
    return { ok: true, kind: 'text' };
  }

  return { ok: false, kind: 'bad_format', error: `Formato inesperado (${ct || 'desconhecido'}).` };
}

export function listCatalogTools({ category = '', q = '', limit = 40, onlyAvailable = false } = {}) {
  const fold = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '');
  const fq = fold(q);
  const fc = fold(category);
  const audit = getCatalogAuditMap();
  let rows = PUBLIC_API_CATALOG.map((c) => {
    const rep = audit.byId.get(c.id);
    const healthStatus = rep
      ? rep.ok
        ? 'verified'
        : rep.classification
      : c.stable === false
        ? 'degraded'
        : 'unverified';
    return {
      ...c,
      healthStatus,
      available: healthStatus === 'verified' || healthStatus === 'unverified',
      lastCheckedMs: rep?.ms ?? null,
      validationNote: rep && !rep.ok ? rep.reason : '',
    };
  });
  if (onlyAvailable) rows = rows.filter((c) => c.available);
  if (fc) rows = rows.filter((c) => fold(c.category).includes(fc) || fold(c.niche || '').includes(fc));
  if (fq) {
    rows = rows.filter(
      (c) =>
        fold(c.name).includes(fq) ||
        fold(c.description).includes(fq) ||
        fold(c.id).includes(fq) ||
        fold(c.category).includes(fq)
    );
  }
  // Ordena verificadas primeiro para a Consulta priorizar fontes funcionais
  rows.sort((a, b) => Number(b.healthStatus === 'verified') - Number(a.healthStatus === 'verified'));
  return rows.slice(0, limit).map((c) => ({
    id: c.id,
    name: c.name,
    category: c.category,
    method: c.method,
    description: c.description || '',
    sampleInput: c.sampleInput || '',
    stable: c.stable !== false,
    healthStatus: c.healthStatus,
    available: c.available,
    validationNote: c.validationNote || undefined,
    needsInput: c.id === 'cat_ssl_check' || String(c.url || '').includes('{{input}}') || String(c.bodyTemplate || '').includes('{{input}}'),
  }));
}

export async function hitCatalog(id, input = '', { timeoutMs = 15000, force = false } = {}) {
  const tool = PUBLIC_API_CATALOG.find((c) => c.id === id);
  if (!tool) return { ok: false, error: `Ferramenta ${id} não encontrada.` };
  const param = String(input ?? tool.sampleInput ?? '').trim();
  if (id === 'cat_ssl_check') {
    if (!param) {
      return {
        ok: false,
        toolId: id,
        toolName: tool.name,
        error: 'Informe o domínio ou a URL do site para validar o TLS.',
        needInput: true,
        sampleInput: 'exemplo.com.br',
      };
    }
    const started = Date.now();
    const json = await checkSsl(param, { force });
    return {
      ok: true,
      status: 200,
      ms: Date.now() - started,
      url: `tls://${json.domain}${json.port ? `:${json.port}` : ''}`,
      toolId: id,
      toolName: tool.name,
      json,
      text: JSON.stringify(json),
      input: param,
    };
  }

  const urlNeeds = String(tool.url || '').includes('{{input}}');
  const bodyNeeds = String(tool.bodyTemplate || '').includes('{{input}}');
  if ((urlNeeds || bodyNeeds) && !param) {
    return {
      ok: false,
      toolId: id,
      toolName: tool.name,
      error: `Falta o parâmetro. Exemplo: ${tool.sampleInput || '…'}`,
      needInput: true,
      sampleInput: tool.sampleInput || '',
    };
  }

  let url = String(tool.url || '').replaceAll('{{input}}', encodeURIComponent(param));
  const headers = { ...(tool.headers || {}), 'User-Agent': UA };

  // Injeção segura de credenciais opcionais centralizadas em Conexões > APIs Externas
  try {
    if (id.startsWith('cat_datajud_')) {
      const djCfg = getDecryptedConnectionConfig('apis_externas', 'datajud_cnj');
      if (djCfg?.apiKey) headers.Authorization = `APIKey ${djCfg.apiKey}`;
    }
  } catch {
    /* ignore */
  }

  if (id === 'cat_binlist') headers.Accept = 'application/json';
  if (id === 'cat_github' || id === 'cat_github_repos') headers.Accept = 'application/vnd.github+json';
  const started = Date.now();
  try {
    const opts = { method: tool.method || 'GET', headers, signal: AbortSignal.timeout(timeoutMs) };
    if (opts.method !== 'GET' && tool.bodyTemplate) {
      opts.body = tool.bodyTemplate.replaceAll('{{input}}', param);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    const r = await fetch(url, opts);
    const ms = Date.now() - started;
    const contentType = r.headers.get('content-type') || '';

    if (tool.expectBinary) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (!r.ok) {
        return { ok: false, status: r.status, ms, url, toolId: id, toolName: tool.name, error: `HTTP ${r.status}`, input: param };
      }
      const valid = validateCatalogPayload(tool, contentType, '', null, buf.byteLength);
      return {
        ok: valid.ok,
        status: r.status,
        ms,
        url,
        toolId: id,
        toolName: tool.name,
        json: valid.ok ? { binary: true, contentType, bytes: buf.byteLength, url } : null,
        text: valid.ok ? valid.summary : '',
        error: valid.ok ? undefined : valid.error,
        input: param,
      };
    }

    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* raw */
    }

    if (!r.ok) {
      const friendlyError =
        r.status === 429
          ? 'Limite de requisições atingido na API externa (HTTP 429). Aguarde alguns instantes.'
          : r.status === 401 || r.status === 403
            ? `API externa exigiu autenticação ou negou acesso (HTTP ${r.status}). Verifique em Configurações → Conexões.`
            : `HTTP ${r.status}${json?.message ? `: ${String(json.message).slice(0, 120)}` : ''}`;
      return {
        ok: false,
        status: r.status,
        ms,
        url,
        toolId: id,
        toolName: tool.name,
        json,
        text: text.slice(0, 1200),
        error: friendlyError,
        input: param,
      };
    }

    const valid = validateCatalogPayload(tool, contentType, text, json, text.length);
    return {
      ok: valid.ok,
      status: r.status,
      ms,
      url,
      toolId: id,
      toolName: tool.name,
      json: valid.ok ? json : null,
      text: text.slice(0, 5000),
      error: valid.ok ? undefined : valid.error,
      input: param,
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || /timeout|aborted/i.test(err?.message || '');
    const causeCode = typeof err?.cause?.code === 'string' ? err.cause.code : null;
    const originalCode = typeof err?.code === 'string' ? err.code : null;
    return {
      ok: false,
      toolId: id,
      toolName: tool.name,
      error: isTimeout ? `Tempo limite excedido (${Math.round(timeoutMs / 1000)}s) na API externa.` : err.message,
      errorCode: originalCode || causeCode,
      errorCauseCode: causeCode,
      errorStage: err?.stage || err?.cause?.stage || null,
      ms: Date.now() - started,
      input: param,
    };
  }
}
