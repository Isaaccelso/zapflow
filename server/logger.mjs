import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';

export const logContext = new AsyncLocalStorage();

// Provider errors sometimes include credentials in URLs or messages.
export function redactText(value) {
  return String(value)
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [REDACTED]')
    .replace(/("(?:password|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|secret|token)"\s*:\s*")[^"]*"/gi, '$1[REDACTED]"')
    .replace(/([?&](?:key|api_key|token|access_token|secret)=)[^\s&#"']+/gi, '$1[REDACTED]')
    .replace(/((?:password|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-|zfw_)[a-zA-Z0-9_-]+/g, '[REDACTED]')
    .slice(0, 8000);
}

export function serializeError(error) {
  if (!error) return undefined;
  if (typeof error === 'string') return { message: redactText(error) };
  return {
    name: redactText(error.name || 'Error'),
    message: redactText(error.message || 'Falha sem mensagem'),
    ...(error.code !== undefined && { code: redactText(error.code) }),
    ...(error.stack && { stack: redactText(error.stack) }),
  };
}

export function createLogger({ env = process.env, destination } = {}) {
  const level = env.LOG_LEVEL || 'info';
  if (!['debug', 'info', 'warn', 'error', 'fatal', 'silent'].includes(level)) {
    throw new Error('LOG_LEVEL inválido. Use debug, info, warn, error, fatal ou silent.');
  }
  return pino({
    level,
    base: {
      service: 'zapflow', environment: env.NODE_ENV || 'development',
      version: env.APP_VERSION || '1.0.0',
      commit: env.GIT_COMMIT || env.GIT_SHA || undefined,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    mixin: () => logContext.getStore() || {},
    serializers: { err: serializeError },
    redact: {
      paths: ['password', 'token', 'apiKey', 'secret', 'authorization', 'cookie',
        '*.password', '*.token', '*.apiKey', '*.secret', '*.authorization', '*.cookie'],
      censor: '[REDACTED]',
    },
  }, destination || pino.multistream([
    { level: 'debug', stream: process.stdout },
    { level: 'warn', stream: process.stderr },
  ], { dedupe: true }));
}

export const logger = createLogger();
