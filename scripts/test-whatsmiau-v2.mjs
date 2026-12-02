import assert from 'node:assert/strict';
import { sendWhatsMiauText } from '../server/whatsmiau.mjs';

const calls = [];
globalThis.fetch = async (url, options) => {
  calls.push({ url: String(url), options });
  return new Response(JSON.stringify({ key: { id: 'message-1' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const result = await sendWhatsMiauText({ url: 'https://api.whatsmiau.dev/v2', apiKey: 'test-key', instancia: 'Minha Instância' }, '+55 (11) 99999-8888', 'Olá');
assert.equal(calls.length, 1);
assert.equal(calls[0].url, 'https://api.whatsmiau.dev/v2/message/sendText/Minha%20Inst%C3%A2ncia');
assert.equal(calls[0].options.headers.apikey, 'test-key');
assert.deepEqual(JSON.parse(calls[0].options.body), { number: '5511999998888', text: 'Olá' });
assert.equal(result.sent, true);
assert.equal(result.messageId, 'message-1');
console.log('✅ Envio WhatsMiau usa API v2 e formato documentado.');
