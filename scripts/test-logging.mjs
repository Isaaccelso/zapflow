import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLogger, redactText } from '../server/logger.mjs';
import { createRequestLogging, requestErrorHandler } from '../server/request-logging.mjs';

test('logs HTTP: níveis, ruído, erros, correlação e privacidade', async (t) => {
  const events = [];
  const log = createLogger({ env: { NODE_ENV: 'test' }, destination: { write: (line) => events.push(JSON.parse(line)) } });
  const app = express();
  app.use(createRequestLogging({ log, env: { LOG_SLOW_REQUEST_MS: '30' } }));
  app.use(express.json());
  app.get('/api/status', (_req, res) => res.json({ ok: true }));
  app.get('/api/cached', (_req, res) => res.sendStatus(304));
  app.post('/api/save', (_req, res) => res.status(201).json({ ok: true, token: 'private' }));
  app.post('/api/invalid', (_req, res) => res.status(400).json({ error: 'Preencha os campos.' }));
  app.get('/api/denied', (_req, res) => res.sendStatus(401));
  app.get('/api/missing', (_req, res) => res.sendStatus(404));
  app.get('/api/limited', (_req, res) => res.sendStatus(429));
  app.get('/api/crash', () => { throw new Error('Provider failed: Bearer top-secret'); });
  app.post('/api/provider', (_req, res) => res.json({ ok: false, error: 'Credencial inválida.' }));
  app.post('/mcp', (_req, res) => res.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Tool failed' } }));
  app.get('/api/slow', async (_req, res) => { await new Promise(resolve => setTimeout(resolve, 60)); res.json({ ok: true }); });
  app.get('/api/context/:id', async (req, res) => {
    await new Promise(resolve => setTimeout(resolve, 2));
    log.info({ type: 'context_check' });
    res.json({ ok: true });
  });
  app.get('/api/abort', (_req, res) => { res.write('started'); setTimeout(() => res.destroy(), 5); });
  app.use(requestErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, method = 'GET', options = {}) => {
    const start = events.length;
    const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer private-header', Cookie: 'private-cookie' }, ...options });
    await response.text();
    return { response, logs: events.slice(start) };
  };

  await t.test('GET 200 e 304 não aparecem em info', async () => {
    assert.equal((await request('/api/status')).logs.length, 0);
    assert.equal((await request('/api/cached')).logs.length, 0);
  });
  await t.test('mutação bem-sucedida em info, sem corpo nem query', async () => {
    const { logs, response } = await request('/api/save?token=private-query', 'POST');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, 'info');
    assert.equal(logs[0].requestId, response.headers.get('x-request-id'));
    assert.equal(logs[0].path, '/api/save');
    assert.equal(logs[0].service, 'zapflow');
    assert.ok(logs[0].time);
    assert.doesNotMatch(JSON.stringify(logs), /private/);
  });
  await t.test('400, 401, 404 e 429 em warn, com mensagem quando disponível', async () => {
    const { logs } = await request('/api/invalid', 'POST');
    assert.equal(logs[0].err.message, 'Preencha os campos.');
    assert.equal(logs[0].level, 'warn');
    for (const path of ['/api/denied', '/api/missing', '/api/limited']) {
      assert.equal((await request(path)).logs[0].level, 'warn');
    }
  });
  await t.test('exceção gera um único error com stack e segredo removido', async () => {
    const { logs } = await request('/api/crash');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, 500);
    assert.equal(logs[0].level, 'error');
    assert.match(logs[0].err.stack, /test-logging/);
    assert.doesNotMatch(JSON.stringify(logs), /top-secret/);
  });
  await t.test('JSON inválido mantém status 400, mensagem técnica e correlação', async () => {
    const { logs, response } = await request('/api/save', 'POST', {
      headers: { 'Content-Type': 'application/json' }, body: '{ invalid',
    });
    assert.equal(response.status, 400);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, 'warn');
    assert.ok(logs[0].err.stack);
    assert.equal(logs[0].requestId, response.headers.get('x-request-id'));
  });
  await t.test('falha de aplicação e JSON-RPC com HTTP 200 em error', async () => {
    for (const path of ['/api/provider', '/mcp']) {
      const { logs } = await request(path, 'POST');
      assert.equal(logs[0].status, 200);
      assert.equal(logs[0].level, 'error');
      assert.equal(logs[0].outcome, 'failure');
    }
  });
  await t.test('GET lento em warn', async () => {
    const { logs } = await request('/api/slow');
    assert.equal(logs[0].level, 'warn');
    assert.equal(logs[0].slow, true);
  });
  await t.test('IDs isolados em requisições concorrentes', async () => {
    const start = events.length;
    const responses = await Promise.all([fetch(base + '/api/context/1'), fetch(base + '/api/context/2')]);
    await Promise.all(responses.map(r => r.text()));
    const ids = events.slice(start).filter(e => e.type === 'context_check').map(e => e.requestId);
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual(ids.sort(), responses.map(r => r.headers.get('x-request-id')).sort());
  });
  await t.test('conexão abortada gera um único warn 499', async () => {
    const start = events.length;
    await assert.rejects(async () => { const response = await fetch(base + '/api/abort'); await response.text(); });
    await new Promise(resolve => setTimeout(resolve, 10));
    const logs = events.slice(start);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, 499);
    assert.equal(logs[0].outcome, 'aborted');
  });
});

test('debug habilita consultas comuns e tokens são removidos das mensagens', async () => {
  const events = [];
  const log = createLogger({ env: { LOG_LEVEL: 'debug' }, destination: { write: line => events.push(JSON.parse(line)) } });
  log.debug({ type: 'diagnostic' });
  assert.equal(events[0].level, 'debug');
  const app = express();
  app.use(createRequestLogging({ log }));
  app.get('/api/status', (_req, res) => res.sendStatus(200));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/status`);
    await response.text();
    assert.equal(events.at(-1).type, 'http_request');
    assert.equal(events.at(-1).level, 'debug');
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  assert.doesNotMatch(redactText('https://api.test?api_key=private&token=hidden Bearer secret'), /private|hidden|secret/);
  assert.doesNotMatch(redactText('{"api_key":"private-json", "token":"hidden-json"}'), /private-json|hidden-json/);
  assert.throws(() => createLogger({ env: { LOG_LEVEL: 'garbage' } }), /LOG_LEVEL/);
});
