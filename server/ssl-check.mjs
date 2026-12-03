import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { currentRequestId, logger } from './observability.mjs';
import { resolvePublicAddresses } from './net-guard.mjs';

const CACHE_TTL_MS = 60 * 60 * 1000;
const INCONCLUSIVE_TTL_MS = 15 * 1000;
const MAX_CACHE_ENTRIES = 1000;
const MAX_CONCURRENT_CHECKS = 10;
const MAX_QUEUED_CHECKS = 100;
const MAX_ADDRESSES = 8;
const MAX_REDIRECTS = 5;
const CONNECT_TIMEOUT_MS = 5000;
const HTTP_TIMEOUT_MS = 5000;
const CHECK_TIMEOUT_MS = 20000;
const TRANSIENT_TLS_ERRORS = new Set(['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN']);
const ALLOWED_SSL_PORTS = new Set([
  443,
  ...String(process.env.SSL_CHECK_ALLOWED_PORTS || '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((port) => Number.isInteger(port) && port > 0 && port <= 65535),
]);

const cache = new Map();
const inFlight = new Map();
const queue = [];
let activeChecks = 0;

const CERTIFICATE_ERRORS = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
  'UNTRUSTED_CERT',
]);

const ERROR_DETAILS = {
  CERT_HAS_EXPIRED: ['expired', 'O certificado apresentado expirou.'],
  CERT_NOT_YET_VALID: ['not_yet_valid', 'O certificado ainda não está dentro do período de validade.'],
  ERR_TLS_CERT_ALTNAME_INVALID: ['hostname_mismatch', 'O certificado não corresponde ao hostname consultado.'],
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: ['untrusted', 'A cadeia do certificado não pôde ser validada pela trust store do servidor.'],
  SELF_SIGNED_CERT_IN_CHAIN: ['untrusted', 'A cadeia apresentada contém um certificado autoassinado.'],
  DEPTH_ZERO_SELF_SIGNED_CERT: ['untrusted', 'O certificado apresentado é autoassinado e não confiável pela trust store do servidor.'],
  UNABLE_TO_GET_ISSUER_CERT: ['untrusted', 'O certificado emissor não pôde ser encontrado.'],
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: ['untrusted', 'O certificado emissor não é confiável pela trust store do servidor.'],
  CERT_UNTRUSTED: ['untrusted', 'A cadeia do certificado não é confiável pela trust store do servidor.'],
  UNTRUSTED_CERT: ['untrusted', 'A cadeia do certificado não é confiável pela trust store do servidor.'],
  ZAPFLOW_SSRF_BLOCKED: ['blocked_target', 'O destino foi bloqueado pela política de segurança de rede.'],
  ETIMEDOUT: ['inconclusive', 'Tempo limite ao tentar validar o TLS.'],
  ECONNRESET: ['inconclusive', 'A conexão foi encerrada antes da validação TLS.'],
  ECONNREFUSED: ['inconclusive', 'A conexão TLS foi recusada.'],
  ENOTFOUND: ['inconclusive', 'O domínio não foi encontrado no DNS.'],
  EAI_AGAIN: ['inconclusive', 'O DNS não respondeu de forma conclusiva.'],
  ENODATA: ['inconclusive', 'O domínio não retornou endereços IP.'],
  TLS_CERTIFICATE_MISSING: ['inconclusive', 'A conexão TLS não apresentou um certificado verificável.'],
};

async function withTimeout(promise, timeoutMs, stage) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Operation timed out'), { code: 'ETIMEDOUT', stage })), Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorCode(error) {
  let current = error;
  for (let depth = 0; current && depth < 5; depth += 1, current = current.cause) {
    if (typeof current.code === 'string' && current.code) return current.code;
  }
  return 'TLS_CHECK_FAILED';
}

function safeError(error, stage) {
  const code = errorCode(error);
  const [status, message] = ERROR_DETAILS[code] || ['inconclusive', 'A validação TLS não pôde ser concluída.'];
  return { status, ssl_valid: status === 'expired' || status === 'not_yet_valid' || status === 'hostname_mismatch' || status === 'untrusted' ? false : null, error: { code, stage: error?.stage || stage, message } };
}

function parseTarget(input) {
  const raw = String(input ?? '').trim();
  if (!raw || raw.length > 2048) throw Object.assign(new Error('Entrada inválida.'), { code: 'INVALID_URL' });
  const rawWithScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(rawWithScheme);
  } catch {
    throw Object.assign(new Error('URL inválida.'), { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw Object.assign(new Error('Informe um domínio ou URL HTTP(S) sem credenciais.'), { code: 'INVALID_URL' });
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const explicitPort = url.port ? Number(url.port) : null;
  let port = 443;
  if (explicitPort && !(url.protocol === 'http:' && explicitPort === 80)) {
    if (!ALLOWED_SSL_PORTS.has(explicitPort)) {
      throw Object.assign(new Error('A porta TLS não está permitida pela política do verificador.'), { code: 'ZAPFLOW_SSRF_BLOCKED' });
    }
    port = explicitPort;
  }
  if (net.isIP(hostname) === 0 && !hostname.includes('.')) {
    throw Object.assign(new Error('Informe um hostname completo.'), { code: 'INVALID_URL' });
  }
  return { hostname, port };
}

function peerCertificate(socket) {
  try {
    const peer = socket.getPeerCertificate(true);
    return peer?.raw ? peer : null;
  } catch {
    return null;
  }
}

function connectTls({ hostname, address, port, timeoutMs = CONNECT_TIMEOUT_MS, allowInvalid = false }) {
  if (timeoutMs <= 0) return Promise.resolve({ ok: false, code: 'ETIMEDOUT', error: Object.assign(new Error('TLS check total deadline exceeded'), { code: 'ETIMEDOUT' }), peer: null });
  return new Promise((resolve) => {
    let settled = false;
    const options = {
      host: address.address,
      port,
      servername: net.isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: !allowInvalid,
      checkServerIdentity: (_name, certificate) => tls.checkServerIdentity(hostname, certificate),
      lookup: (_host, lookupOptions, callback) => {
        if (typeof lookupOptions === 'function') callback = lookupOptions;
        callback(null, address.address, address.family);
      },
      agent: false,
      ALPNProtocols: ['http/1.1'],
    };
    const socket = tls.connect(options);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => {
      const error = new Error('TLS connection timed out');
      error.code = 'ETIMEDOUT';
      finish({ ok: false, code: error.code, peer: peerCertificate(socket), error });
    });
    socket.once('secureConnect', () => {
      finish({
        ok: allowInvalid ? Boolean(socket.authorized) : true,
        code: socket.authorized ? null : String(socket.authorizationError || 'TLS_CHECK_FAILED'),
        peer: peerCertificate(socket),
        tlsVersion: socket.getProtocol() || null,
      });
    });
    socket.once('error', (error) => {
      finish({ ok: false, code: errorCode(error), peer: peerCertificate(socket), error });
    });
  });
}

function isoDate(value) {
  const millis = Date.parse(value || '');
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

function issuerName(issuer) {
  if (!issuer || typeof issuer !== 'object') return null;
  const ordered = ['O', 'CN', 'C'].filter((key) => issuer[key]).map((key) => issuer[key]);
  return ordered.length ? ordered.join(', ') : Object.values(issuer).filter(Boolean).join(', ') || null;
}

function certificateFields(peer, hostname) {
  if (!peer) return { issuer: null, valid_from: null, valid_until: null, days_until_expiry: null, hostname_match: null, fingerprint_sha256: null };
  const validFrom = isoDate(peer.valid_from);
  const validUntil = isoDate(peer.valid_to);
  const now = Date.now();
  let hostnameMatch = null;
  try {
    hostnameMatch = !tls.checkServerIdentity(hostname, peer);
  } catch {
    hostnameMatch = false;
  }
  return {
    issuer: issuerName(peer.issuer),
    valid_from: validFrom,
    valid_until: validUntil,
    days_until_expiry: validUntil ? Math.ceil((Date.parse(validUntil) - now) / 86400000) : null,
    hostname_match: hostnameMatch,
    fingerprint_sha256: peer.fingerprint256 || null,
  };
}

function classifySuccessfulPeer(peer, hostname) {
  const fields = certificateFields(peer, hostname);
  const now = Date.now();
  if (fields.valid_from && now < Date.parse(fields.valid_from)) return { status: 'not_yet_valid', ssl_valid: false, fields };
  if (fields.valid_until && now >= Date.parse(fields.valid_until)) return { status: 'expired', ssl_valid: false, fields };
  if (fields.hostname_match === false) return { status: 'hostname_mismatch', ssl_valid: false, fields };
  const expiresWithin30Days = fields.valid_until && Date.parse(fields.valid_until) - now <= 30 * 86400000;
  return { status: expiresWithin30Days ? 'expiring_soon' : 'valid', ssl_valid: true, fields };
}

async function collectPeerAfterCertificateError(attempt, target, address, deadline) {
  if (attempt.peer || !CERTIFICATE_ERRORS.has(attempt.code)) return attempt;
  // Esta conexão isolada lê somente o certificado rejeitado. Nenhum dado HTTP ou de aplicação é enviado.
  const timeoutMs = Math.min(CONNECT_TIMEOUT_MS, deadline - Date.now());
  if (timeoutMs <= 0) return attempt;
  const diagnostic = await connectTls({ ...target, address, timeoutMs, allowInvalid: true });
  return { ...attempt, peer: diagnostic.peer || null, tlsVersion: attempt.tlsVersion || diagnostic.tlsVersion || null };
}

function pinnedLookup(address) {
  return (_hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    if (options?.all) return callback(null, [address]);
    callback(null, address.address, address.family);
  };
}

async function requestHeaders(url, address, hostname, timeoutMs) {
  if (timeoutMs <= 0) throw Object.assign(new Error('SSL check total deadline exceeded'), { code: 'ETIMEDOUT' });
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, {
      method: 'GET',
      headers: { 'User-Agent': 'ZapFlowOS SSL checker', Accept: '*/*', Connection: 'close' },
      lookup: pinnedLookup(address),
      agent: false,
      servername: net.isIP(hostname) ? undefined : hostname,
      checkServerIdentity: (_name, certificate) => tls.checkServerIdentity(hostname, certificate),
      timeout: timeoutMs,
    }, (response) => {
      const result = { status: response.statusCode || 0, location: response.headers.location || null };
      response.destroy();
      resolve(result);
    });
    request.setTimeout(timeoutMs, () => {
      const error = new Error('HTTP probe timed out');
      error.code = 'ETIMEDOUT';
      request.destroy(error);
    });
    request.once('error', reject);
    request.end();
  });
}

async function probeHttp({ hostname, port, scheme = 'https:', addresses = null, deadline }) {
  const started = Date.now();
  const base = new URL(`${scheme}//${net.isIPv6(hostname) ? `[${hostname}]` : hostname}:${port}/`);
  const redirects = [];
  let current = base;
  let firstStatus = null;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const currentHost = current.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      const currentPort = Number(current.port || (current.protocol === 'https:' ? 443 : 80));
      if (current.username || current.password || !['http:', 'https:'].includes(current.protocol)) {
        throw Object.assign(new Error('Destino de redirecionamento inválido.'), { code: 'ZAPFLOW_SSRF_BLOCKED' });
      }
      if (current.protocol === 'http:' && currentPort !== 80) throw Object.assign(new Error('Porta HTTP não permitida.'), { code: 'ZAPFLOW_SSRF_BLOCKED' });
      if (current.protocol === 'https:' && !ALLOWED_SSL_PORTS.has(currentPort)) throw Object.assign(new Error('Porta TLS não permitida.'), { code: 'ZAPFLOW_SSRF_BLOCKED' });
      const resolved = hop === 0 && addresses?.length
        ? addresses
        : await withTimeout(resolvePublicAddresses(currentHost), Math.min(CONNECT_TIMEOUT_MS, deadline - Date.now()), 'http_dns');
      const response = await requestHeaders(current, resolved[0], currentHost, Math.min(HTTP_TIMEOUT_MS, deadline - Date.now()));
      if (firstStatus === null) firstStatus = response.status;
      if (response.status >= 300 && response.status < 400 && response.location) {
        if (hop === MAX_REDIRECTS) throw Object.assign(new Error('Redirecionamentos demais.'), { code: 'TOO_MANY_REDIRECTS' });
        const next = new URL(response.location, current);
        redirects.push(next.hostname.replace(/^\[|\]$/g, '').toLowerCase());
        current = next;
        continue;
      }
      return {
        http_status: response.status,
        response_ms: Date.now() - started,
        http_final_host: currentHost,
        http_redirects: redirects,
        http_error: null,
        first_status: firstStatus,
        redirected_to_https: redirects.length > 0 && current.protocol === 'https:',
      };
    }
  } catch (error) {
    return {
      http_status: null,
      response_ms: Date.now() - started,
      http_final_host: null,
      http_redirects: redirects,
      http_error: { code: errorCode(error), stage: 'http', message: ERROR_DETAILS[errorCode(error)]?.[1] || 'Não foi possível obter a resposta HTTP.' },
      first_status: null,
      redirected_to_https: false,
    };
  }
  return { http_status: null, response_ms: Date.now() - started, http_final_host: null, http_redirects: redirects, http_error: null, first_status: null, redirected_to_https: false };
}

function summarizeAttempt(attempt) {
  if (attempt.classification) return attempt.classification;
  const details = ERROR_DETAILS[attempt.code];
  if (details && details[0] !== 'inconclusive' && details[0] !== 'blocked_target') return details[0];
  return 'inconclusive';
}

function chooseResult(target, attempts, partialResolution) {
  const statuses = attempts.map(summarizeAttempt);
  const distinct = new Set(statuses);
  if (partialResolution || distinct.size > 1) {
    return {
      status: 'inconclusive',
      ssl_valid: null,
      stage: 'tls',
      error: { code: partialResolution ? 'SSL_IP_CHECK_INCOMPLETE' : 'SSL_IP_RESULTS_DIVERGED', stage: 'tls', message: partialResolution ? 'Nem todos os endereços IP do domínio puderam ser verificados.' : 'Os endereços IP do domínio apresentaram resultados TLS diferentes.' },
    };
  }
  const status = statuses[0] || 'inconclusive';
  if (status === 'valid' || status === 'expiring_soon') return { status, ssl_valid: true, stage: null, error: null };
  if (['expired', 'not_yet_valid', 'hostname_mismatch', 'untrusted'].includes(status)) {
    const code = attempts[0]?.code || 'TLS_CERTIFICATE_INVALID';
    return { status, ssl_valid: false, stage: 'tls', error: { code, stage: 'tls', message: ERROR_DETAILS[code]?.[1] || 'O certificado apresentado falhou na validação TLS.' } };
  }
  const error = safeError(attempts[0]?.error || Object.assign(new Error('TLS check inconclusive'), { code: attempts[0]?.code || 'TLS_CHECK_FAILED' }), 'tls');
  return { status: 'inconclusive', ssl_valid: null, stage: 'tls', error: error.error };
}

function baseResult(target, checkedAt) {
  return {
    domain: target.hostname,
    port: target.port,
    ssl_valid: null,
    status: 'inconclusive',
    issuer: null,
    valid_from: null,
    valid_until: null,
    days_until_expiry: null,
    hostname_match: null,
    trusted_chain: null,
    tls_version: null,
    fingerprint_sha256: null,
    http_status: null,
    response_ms: null,
    http_final_host: null,
    http_redirects: [],
    http_error: null,
    checked_at: checkedAt,
    error: null,
  };
}

async function performCheck(target, started) {
  const deadline = started + CHECK_TIMEOUT_MS;
  const checkedAt = new Date().toISOString();
  const result = baseResult(target, checkedAt);
  let addresses;
  try {
    addresses = await withTimeout(resolvePublicAddresses(target.hostname), Math.min(CONNECT_TIMEOUT_MS, deadline - Date.now()), 'dns');
  } catch (error) {
    const failure = safeError(error, error?.stage || 'dns');
    result.status = failure.status;
    result.ssl_valid = failure.ssl_valid;
    result.error = failure.error;
    return finishResult(result, target, started);
  }

  const partialResolution = addresses.length > MAX_ADDRESSES;
  const checkedAddresses = addresses.slice(0, MAX_ADDRESSES);
  const attempts = await Promise.all(checkedAddresses.map(async (address) => {
    let timeoutMs = Math.min(CONNECT_TIMEOUT_MS, deadline - Date.now());
    let attempt = timeoutMs > 0
      ? await connectTls({ ...target, address, timeoutMs })
      : { ok: false, code: 'ETIMEDOUT', error: Object.assign(new Error('SSL check total deadline exceeded'), { code: 'ETIMEDOUT' }), peer: null };
    if (TRANSIENT_TLS_ERRORS.has(attempt.code) && deadline > Date.now()) {
      timeoutMs = Math.min(CONNECT_TIMEOUT_MS, deadline - Date.now());
      const retry = timeoutMs > 0 ? await connectTls({ ...target, address, timeoutMs }) : attempt;
      if (retry.ok || !TRANSIENT_TLS_ERRORS.has(retry.code)) attempt = retry;
    }
    attempt = await collectPeerAfterCertificateError(attempt, target, address, deadline);
    if (attempt.ok) {
      if (!attempt.peer) return { ...attempt, ok: false, code: 'TLS_CERTIFICATE_MISSING' };
      const classification = classifySuccessfulPeer(attempt.peer, target.hostname);
      return { ...attempt, classification: classification.status, fields: classification.fields, ssl_valid: classification.ssl_valid };
    }
    const details = ERROR_DETAILS[attempt.code];
    if (details && ['expired', 'not_yet_valid', 'hostname_mismatch', 'untrusted'].includes(details[0])) {
      return { ...attempt, classification: details[0], fields: certificateFields(attempt.peer, target.hostname), ssl_valid: false };
    }
    return attempt;
  }));

  const classified = chooseResult(target, attempts, partialResolution);
  const representative = attempts.find((attempt) => attempt.peer) || attempts[0];
  const fields = representative?.fields || certificateFields(representative?.peer, target.hostname);
  Object.assign(result, fields);
  result.status = classified.status;
  result.ssl_valid = classified.ssl_valid;
  result.error = classified.error;
  result.trusted_chain = classified.status === 'valid' || classified.status === 'expiring_soon'
    ? true
    : classified.status === 'untrusted'
      ? false
      : ['expired', 'not_yet_valid', 'hostname_mismatch'].includes(classified.status)
        ? true
        : null;
  result.tls_version = attempts.find((attempt) => attempt.tlsVersion)?.tlsVersion || null;
  result.ip_results = attempts.map((attempt, index) => ({
    ip: checkedAddresses[index]?.address || null,
    status: attempt.classification || ERROR_DETAILS[attempt.code]?.[0] || 'inconclusive',
    error_code: attempt.code || null,
  }));

  const allRefused = !partialResolution && attempts.length > 0 && attempts.every((attempt) => attempt.code === 'ECONNREFUSED');
  const httpProbe = await probeHttp({
    hostname: target.hostname,
    port: classified.ssl_valid === true ? target.port : 80,
    scheme: classified.ssl_valid === true ? 'https:' : 'http:',
    addresses: classified.ssl_valid === true ? checkedAddresses : [checkedAddresses[0]],
    deadline,
  });
  result.http_status = httpProbe.http_status;
  result.response_ms = httpProbe.response_ms;
  result.http_final_host = httpProbe.http_final_host;
  result.http_redirects = httpProbe.http_redirects;
  result.http_error = httpProbe.http_error;

  if (allRefused && httpProbe.first_status !== null && !httpProbe.redirected_to_https) {
    result.status = 'no_https';
    result.ssl_valid = null;
    result.trusted_chain = null;
    result.error = { code: 'HTTPS_CONNECTION_REFUSED', stage: 'tls', message: 'A conexão HTTPS foi recusada, enquanto o servidor respondeu por HTTP.' };
  }

  return finishResult(result, target, started);
}

function finishResult(result, target, started) {
  result.duration_ms = Date.now() - started;
  const event = {
    event: 'ssl.check.completed',
    request_id: currentRequestId() || undefined,
    domain: target.hostname,
    port: target.port,
    duration_ms: result.duration_ms,
    attempt_count: result.ip_results?.length || (result.error ? 0 : 1),
    stage: result.error?.stage || (result.http_error ? 'http' : 'tls'),
    status: result.status,
    ssl_valid: result.ssl_valid,
    trusted_chain: result.trusted_chain,
    hostname_match: result.hostname_match,
    tls_version: result.tls_version,
    issuer: result.issuer,
    valid_until: result.valid_until,
    http_status: result.http_status,
    response_ms: result.response_ms,
    error: result.error ? { code: result.error.code, stage: result.error.stage, message: result.error.message } : null,
  };
  logger[result.status === 'inconclusive' || result.status === 'blocked_target' ? 'warn' : 'info'](event);
  return result;
}

function cacheDuration(result) {
  if (result.ssl_valid !== true && result.ssl_valid !== false) return INCONCLUSIVE_TTL_MS;
  const expiry = result.valid_until ? Date.parse(result.valid_until) : NaN;
  if (result.ssl_valid === true && Number.isFinite(expiry)) return Math.max(1000, Math.min(CACHE_TTL_MS, expiry - Date.now()));
  return CACHE_TTL_MS;
}

async function withCheckSlot(fn) {
  const acquired = activeChecks < MAX_CONCURRENT_CHECKS;
  if (!acquired) {
    if (queue.length >= MAX_QUEUED_CHECKS) throw Object.assign(new Error('Fila de verificações SSL cheia.'), { code: 'SSL_QUEUE_FULL' });
    await new Promise((resolve) => queue.push(resolve));
  }
  if (acquired) activeChecks += 1;
  try {
    return await fn();
  } finally {
    const next = queue.shift();
    if (next) next();
    else activeChecks -= 1;
  }
}

/** Valida o certificado TLS em tempo real e devolve um resultado estruturado. */
export async function checkSsl(input, { force = false } = {}) {
  let target;
  try {
    target = parseTarget(input);
  } catch (error) {
    const failed = safeError(error, 'validation');
    const result = baseResult({ hostname: null, port: null }, new Date().toISOString());
    result.status = error.code === 'INVALID_URL' ? 'inconclusive' : failed.status;
    result.ssl_valid = null;
    result.error = { ...failed.error, stage: 'validation' };
    return finishResult(result, { hostname: null, port: null }, Date.now());
  }

  const key = `${target.hostname}:${target.port}`;
  const cached = cache.get(key);
  if (!force && cached && cached.expiresAt > Date.now()) return { ...cached.result, cache_hit: true };
  if (inFlight.has(key)) return inFlight.get(key);

  const started = Date.now();
  const pending = withCheckSlot(async () => {
    try {
      const result = await performCheck(target, started);
      cache.delete(key);
      cache.set(key, { result, expiresAt: Date.now() + cacheDuration(result) });
      while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
      return result;
    } catch (error) {
      const failure = safeError(error, error?.stage || 'tls');
      const result = baseResult(target, new Date().toISOString());
      result.status = failure.status;
      result.ssl_valid = failure.ssl_valid;
      result.error = failure.error;
      return finishResult(result, target, started);
    }
  }).catch((error) => {
    const failure = safeError(error, 'queue');
    const result = baseResult(target, new Date().toISOString());
    result.status = failure.status;
    result.ssl_valid = null;
    result.error = { ...failure.error, stage: 'queue' };
    return finishResult(result, target, started);
  }).finally(() => inFlight.delete(key));
  inFlight.set(key, pending);
  return pending;
}
