import { randomUUID } from 'node:crypto';
import { logger, logContext, serializeError } from './logger.mjs';

export function createRequestLogging({ log = logger, env = process.env } = {}) {
  const configured = Number(env.LOG_SLOW_REQUEST_MS ?? 2000);
  const slowMs = Number.isFinite(configured) && configured > 0 ? configured : 2000;
  return (req, res, next) => {
    const requestPath = req.path;
    if (!(requestPath === '/api' || requestPath.startsWith('/api/') || requestPath === '/mcp')) return next();
    const requestId = randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    const start = process.hrtime.bigint();
    let failure;
    let emitted = false;
    const json = res.json;
    res.json = function (body) {
      // Keep only error metadata: never retain bodies, cookies, headers or queries.
      if (body && typeof body === 'object' &&
          (body.error || body.ok === false || body.success === false || body.result?.isError === true)) {
        failure = serializeError(body.error || 'A operação retornou falha.');
      }
      return json.call(this, body);
    };
    const emit = (aborted = false) => {
      if (emitted) return;
      emitted = true;
      const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
      const status = aborted ? 499 : res.statusCode;
      const err = res.locals.logError;
      const applicationFailure = Boolean(failure || err);
      const slow = durationMs >= slowMs;
      const level = status >= 500 || (status < 400 && applicationFailure) ? 'error'
        : status >= 400 || aborted || slow ? 'warn'
          : ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? 'debug' : 'info';
      const route = req.route?.path;
      const event = {
        type: 'http_request', requestId, method: req.method, path: requestPath,
        ...(typeof route === 'string' && { route }),
        status, durationMs, slow,
        outcome: aborted ? 'aborted' : status >= 400 || applicationFailure ? 'failure' : 'success',
        ...(err || failure ? { err: err || failure } : {}),
      };
      log[level](event, `${req.method} ${requestPath} ${status}`);
    };
    res.once('finish', () => emit());
    res.once('close', () => { if (!res.writableFinished) emit(true); });
    logContext.run({ requestId }, next);
  };
}

export function requestErrorHandler(error, _req, res, next) {
  res.locals.logError = error;
  if (res.headersSent) return next(error);
  const candidate = Number(error.status || error.statusCode);
  const status = Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
  res.status(status).json({
    error: status < 500 ? 'Dados inválidos na solicitação.' : 'Não foi possível concluir. Consulte os logs pelo ID da requisição.',
    requestId: res.req.requestId,
  });
}
