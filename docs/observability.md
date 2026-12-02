# Observabilidade do ZapFlow

Base: [Logging Sucks](https://loggingsucks.com/) e [logging-best-practices](https://github.com/boristane/agent-skills/tree/main/skills/logging-best-practices).

O backend emite JSON via Pino para stdout (Dokploy). Cada requisição gera um evento canônico ao terminar; operações internas adicionam contexto ao mesmo evento via AsyncLocalStorage. Operações fora de uma requisição têm evento próprio. O campo outcome representa o resultado operacional, inclusive falhas que retornam HTTP 200. Não equivale a entrega de mensagem pelo WhatsApp.

## Configuração

- LOG_LEVEL: info por padrão; configurar error restringe a emissão às falhas.
- LOG_READ_SAMPLE_RATE: 0.05 por padrão; amostra apenas leituras rápidas bem-sucedidas.
- LOG_POLL_SAMPLE_RATE: 0 por padrão; polling saudável não aparece.
- LOG_SLOW_MS: 1000 por padrão. Falhas, operações de escrita e requisições lentas são preservadas com LOG_LEVEL=info.
- COMMIT_SHA (build arg Docker ou variável de ambiente), SERVICE_VERSION, DEPLOYMENT_ID, REGION, INSTANCE_ID: contexto de implantação. Campos não fornecidos ficam nulos ou usam versão/hostname local.

## Instrumentação

Use enrich para IDs internos e contexto não sensível; recordOperation para resultados internos; observeOperation para chamadas assíncronas; recordFailure para exceções tratadas. Não registrar headers, query strings, payloads, conteúdo de mensagens, prompts, telefones, e-mails, credenciais ou respostas externas. describeError classifica o erro e extrai localizações de código sem reproduzir mensagens de erro externas. Não adicionar dados arbitrários aos helpers.

Eventos HTTP trazem request_id (também no header X-Request-ID), path normalizado, status_code, duration_ms, outcome, contexto e operações. Até 40 operações são detalhadas, com contadores totais e falhas preservadas. Sentry/Rustrak permanece com a configuração existente; os eventos canônicos vão para stdout, não automaticamente para o Rustrak.

## Diagnóstico

Procure por outcome=error, error.code, request_id, contact_id, provider ou mcp_tool no Dokploy. AUTH_REQUIRED + auth_stage=global_middleware indica rejeição anterior ao handler do webhook. Este PR não altera permissões de autenticação nem semântica de envio de mensagens.

Teste de regressão: npm run test:logging. Validar também em staging com envio WhatsApp, webhook inválido, erro MCP e teste de provedor.

As chamadas WhatsMiau propagam X-Request-ID e preservam o status HTTP externo sem gravar a URL, o corpo ou os headers do provedor. Ações assíncronas do Baileys possuem evento canônico próprio.

## Fluxos internos adicionais

- IA: ai.completion registra provedor, IDs internos, tokens quando disponíveis, falhas sem chave, erros, retries e fallback de resposta. Prompts e respostas não são registrados.
- WhatsApp: whatsapp.inbound, whatsapp.auto_reply e whatsapp.ai_reply explicitam a regra e o resultado retornado, incluindo false sem exceção. Webhooks WhatsMiau registram motivos de descarte, contagens e validação do destinatário sem registrar telefone ou JID.
- MCP: registra falhas de autenticação por motivo, resultado da ferramenta e divergência entre o provedor configurado e Baileys usado pelo envio MCP. A seleção do provedor e o comportamento do envio não são alterados neste PR.
- Eventos ignorados de webhook são distintos de sucesso operacional. Um retorno HTTP 200 não prova envio ou entrega; provider_message_id_present indica apenas a presença de ID na resposta.
