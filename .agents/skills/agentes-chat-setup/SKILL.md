---
name: agentes-chat-setup
description: Configure o provedor Agentes Chat no CRMZap; crie ou prepare um agente e instale a skill ZapFlow quando isso estiver faltando.
metadata:
  short-description: Configurar agente e CRMZap
---

# Configurar Agentes Chat para o CRMZap

Use esta skill para concluir a configuração operacional do provedor Agentes Chat neste repositório. Primeiro confira a integração existente para evitar criar apps, canais ou agentes duplicados.

## Fluxo

1. Leia `docs/skills/agentes-chat-zapflow.md` e as instruções atuais da integração no CRMZap.
2. Confira no Agentes Chat se o app ZapFlow já existe. Se existir, confira o token e os canais concedidos. O app precisa de `can_post` no canal escolhido; a captura fornecida mostrou o app sem canais.
3. Reutilize um agente adequado que já esteja no canal. Se não houver, crie um agente de atendimento, limite-o ao canal do CRMZap e configure sua audiência para aceitar mensagens de integração, respeitando as políticas do workspace.
4. Instale `docs/skills/agentes-chat-zapflow.md` no agente que atenderá o canal. Se a instância não oferecer instalação de skills, incorpore as mesmas regras nas instruções do agente e informe essa limitação.
5. Se o webhook estiver habilitado, configure no app ZapFlow a URL pública `https://<domínio-do-crmzap>/api/agentes-chat/webhook`, copie o segredo `whsec_` apresentado uma única vez e salve-o no provedor Agentes Chat do CRMZap. A consulta periódica de mensagens continua como recuperação.
6. Em Configurações → Conexões → IA → Agentes Chat, salve a URL do servidor, o token `agi_`, o ID do canal, o segredo do webhook se usado e, opcionalmente, o ID do agente permitido. Teste a conexão e confirme uma resposta do agente antes de considerar a configuração concluída.

## Operação pela interface

- Para qualquer navegação solicitada pelo usuário, use a extensão ChatGPT instalada no navegador Edge, conforme as instruções do usuário para este projeto.
- Na interface do Agentes Chat, confirme o app, canal e agente antes de alterar configurações. Preserve o que já estiver correto.
- O token `agi_` e o segredo `whsec_` são exibidos apenas na criação/rotação. Não os coloque em logs, comentários, capturas ou respostas. Se um segredo não estiver disponível, solicite-o pelo campo protegido de configuração; não tente recuperá-lo de mensagens antigas.
- Não rotacione credenciais existentes nem altere agentes compartilhados fora do escopo do CRMZap. Se uma mudança de produção não puder ser desfeita com segurança, pare antes dela e apresente o estado concreto ao usuário.

## Verificação de funcionamento

- O teste de conexão confirma que o token é válido e que o canal configurado permite publicação.
- Confirme que a resposta vem do agente esperado; configure o ID permitido quando o canal tiver vários agentes.
- Faça uma mensagem de teste somente com autorização do usuário, pois ela pode iniciar uma execução real no agente e aparecer no canal.
- Se o webhook falhar, confira assinatura e URL; a leitura REST com cursor deve continuar recuperando respostas durante a execução ativa.
