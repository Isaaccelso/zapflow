import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('wide events retain failures with HTTP 200, suppress polling and correlate operations', async () => {
  const script = `
    import express from 'express';
    import { wideEventMiddleware, observeOperation, describeError, enrich } from './server/observability.mjs';
    const app = express();
    app.use(wideEventMiddleware);
    app.get('/api/whatsapp/status', (_, res) => res.json({ ok: true }));
    app.post('/api/contacts/:id/send', async (_, res) => {
      enrich({ contact_id: 'cnt_test' });
      await observeOperation('whatsapp.send_text', { provider: 'whatsmiau' }, async () => ({ sent: false }), () => ({ outcome: 'error', sent: false, error: describeError('HTTP 502 secret-value') }));
      res.json({ ok: true, sent: false, reason: 'secret-value', token: 'secret-value' });
    });
    app.post('/api/webhooks/whatsmiau', (_, res) => res.status(401).json({ code: 'AUTH_REQUIRED', error: 'secret-value' }));
    app.post('/mcp', (_, res) => res.json({ jsonrpc: '2.0', error: { code: -32000, message: 'secret-value' } }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const [path, method] of [['/api/whatsapp/status','GET'], ['/api/contacts/cnt_test/send','POST'], ['/api/webhooks/whatsmiau','POST'], ['/mcp','POST']]) {
      const response = await fetch(base + path + '?token=secret-value', { method });
      if (!response.headers.get('x-request-id')) throw Error('missing request ID');
      await response.text();
    }
    await observeOperation('background.test', { provider: 'baileys' }, async () => {
      await observeOperation('nested.failure', {}, async () => { throw new Error('secret-value'); }).catch(() => {});
    });
    server.close();
  `;
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['--input-type=module','-e',script], { cwd, env: { ...process.env, LOG_LEVEL: 'info', LOG_READ_SAMPLE_RATE: '0', LOG_POLL_SAMPLE_RATE: '0', LOG_SLOW_MS: '60000' } });
  let output = '', errors = '';
  child.stdout.on('data', data => output += data);
  child.stderr.on('data', data => errors += data);
  const exit = await new Promise(resolve => child.on('close', resolve));
  assert.equal(exit, 0, errors);
  const logs = output.trim().split('\n').map(JSON.parse);
  assert.equal(logs.length, 4);
  assert.ok(logs.every(log => log.level === 'error' && log.request_id && log.service === 'zapflow'));
  assert.equal(logs[0].status_code, 200);
  assert.equal(logs[0].operations[0].error.code, 'UPSTREAM_HTTP_502');
  assert.equal(logs[0].path, '/api/contacts/:id/send');
  assert.equal(logs[1].error.code, 'AUTH_REQUIRED');
  assert.equal(logs[2].error.code, '-32000');
  assert.equal(logs[3].event, 'operation.completed');
  assert.equal(logs[3].operations[0].operation, 'nested.failure');
  assert.ok(!output.includes('secret-value'));
});
