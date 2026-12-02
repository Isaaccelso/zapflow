<div align="center">

<img src="docs/assets/zapflow-icon.svg" width="112" alt="ZapFlow OS" />

# ZapFlow OS

**Seu WhatsApp virou CRM. Grátis, aberto e rodando no seu PC ou VPS.**

Atendimento, funil, Pix, agenda e agentes de IA no mesmo lugar, sem mensalidade.

[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-22c55e?style=flat-square)](./LICENSE)
[![Node 20+](https://img.shields.io/badge/node-20%2B-3b82f6?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![React 19](https://img.shields.io/badge/react-19-4f46e5?style=flat-square&logo=react&logoColor=white)](https://react.dev)
[![WhatsApp](https://img.shields.io/badge/WhatsApp-QR%20%2B%20API%20oficial-25D366?style=flat-square&logo=whatsapp&logoColor=white)](#whatsapp)
[![Open source](https://img.shields.io/badge/open%20source-0800-d8f852?style=flat-square)](#)

<br />

<a href="#instalação-e-execução"><img src="https://img.shields.io/badge/%E2%AC%87%20Como%20instalar-14532d?style=for-the-badge" alt="Como instalar" height="44" /></a>
&nbsp;
<a href="https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV"><img src="https://img.shields.io/badge/Grupo%20no%20WhatsApp-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Grupo do WhatsApp" height="44" /></a>

<br /><br />

<img src="docs/post-x/zapflow-x.png" alt="ZapFlow OS: seu WhatsApp virou CRM" width="100%" />

</div>

## 🚧 Pedágio

O ZapFlow é grátis. O pedágio não custa nada, só faz isso aqui antes de instalar:

- [ ] [Entrar no grupo do WhatsApp](https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV)
- [ ] [Seguir o @achillessjunior no X](https://x.com/achillessjunior)
- [ ] [Seguir o @mongarde_ no X](https://x.com/mongarde_)
- [ ] [Seguir o @joaoedicao no X](https://x.com/joaoedicao)
- [ ] [Cadastrar seu projeto no Mamãe Virei Dev](https://mamaevireidev.com.br)
- [ ] [Dar uma estrela no Clara Finance](https://github.com/cesaroeduardo/clara-finance)
- [ ] [Visitar o deidegraca.com.br](https://deidegraca.com.br)
- [ ] ⭐ Dar uma estrela aqui no ZapFlow

## Instalação rápida

```bash
git clone https://github.com/matheusmongarde/zapflow.git
cd zapflow
docker build -t zapflow .
docker run -d --name zapflow --restart unless-stopped -p 4180:4180 -v zapflow-data:/app/data zapflow
```

Abra <http://127.0.0.1:4180> e siga o onboarding. O volume `zapflow-data` preserva banco, configurações, chave local, sessão do WhatsApp, mídia e áudios ao atualizar ou recriar o container. Detalhes em [Instalação e execução](#instalação-e-execução).

## Sobre

CRM universal para WhatsApp e operação comercial. Reúne atendimento, vendas, catálogo, financeiro, agenda, rastreamento e inteligência operacional em uma aplicação local, extensível por APIs, provedores de IA e ferramentas MCP.

> O ZapFlow foi pensado para negócios de diferentes segmentos. Produtos, serviços, categorias, etapas e fluxos podem ser ajustados à operação de cada empresa.

## O que o sistema reúne

- **CRM e atendimento:** contatos, conversas, ficha 360°, agentes, propostas, documentos e fluxos visuais.
- **Consulta:** interface conversacional conectada ao CRM, à memória de conhecimento, ao mapa de relações e ao catálogo de APIs públicas. A resposta deve se apoiar nos dados encontrados; quando não há evidência, a Consulta informa isso em vez de inventar.
- **Funil e pedidos:** quadros Kanban configuráveis, movimentação transacional, histórico e sincronização com pedidos, estoque e financeiro.
- **Catálogo universal:** produtos físicos, serviços, itens digitais, insumos, produtos compostos e kits; categorias livres, variações, fornecedores, composição, estoque, compras e reposição.
- **Financeiro:** contas, categorias, centros de custo, contas a pagar e receber, pagamentos, contratos, projetos, conciliação e consumo de IA. Indicadores distinguem caixa recebido, faturamento e resultado gerencial.
- **Agenda:** compromissos locais e integração OAuth com Google Calendar e Google Meet, incluindo disponibilidade, conflitos, sincronização e reagendamento.
- **Rastreamento e atribuição:** links e eventos com origem, UTM e identificadores de anúncios, touchpoints de contatos, importação de relatórios e reconciliação de conversões.
- **Indicadores unificados:** dashboard e contadores dos módulos calculados a partir das mesmas fontes do backend, com atualização entre módulos sem recarregar a página.
- **Respostas automáticas:** boas-vindas, fora do horário, palavras-chave e IA como reserva.
- **Conexões e extensibilidade:** WhatsApp via Baileys (QR), WhatsMiau self-hosted ou API oficial da Meta, provedores de IA por API (BYOK), Ollama ou agente do Agentes Chat, APIs públicas, voz, MCP e integrações configuradas no sistema.

## WhatsApp

As principais opções de conexão em **Configurações → Conexões**:

| Modo | Como funciona | Quando usar |
| --- | --- | --- |
| **QR Code (Baileys) — não oficial** | Pareia um número comum lendo o QR, igual ao WhatsApp Web. A sessão fica em `data/baileys-auth/`. Reconecta sozinho se a conexão cair (inclusive o reinício que o WhatsApp pede logo depois da leitura do QR). | Começar rápido, sem conta Meta. |
| **WhatsMiau — self-hosted e não oficial** | Usa a URL, API key e instância do seu servidor WhatsMiau. O ZapFlow pode solicitar o QR Code, enviar mensagens e configurar o webhook de entrada. | Quem já mantém uma instância WhatsMiau própria. |
| **API oficial (Meta Cloud API)** | Envio via `graph.facebook.com/v21.0/{phone-number-id}/messages`. Webhook em `/api/whatsapp/webhook` (verificação `hub.verify_token` + assinatura `X-Hub-Signature-256` conferida sobre o corpo cru). | Operação com número verificado. |

> ⚠️ **Baileys não é oficial.** Ele imita o WhatsApp Web e não tem aval da Meta: disparo em massa ou automação agressiva pode bloquear o número. Para CRM em produção use a API oficial; o QR serve para testar ou para volume baixo num número secundário.

Os webhooks do CRM aceitam Evolution, Z-API, UAZAPI e WAHA. Para WhatsMiau, use o botão **Configurar webhook**; o ZapFlow gera e guarda um token cifrado. O endereço público do CRM precisa usar HTTPS, exigido pelo WhatsMiau para enviar cabeçalhos personalizados.

### Respostas automáticas

No **Inbox**, o botão do robô 🤖 abre o painel de respostas automáticas. Toda mensagem que chega passa por esta ordem:

1. **Palavra-chave** — se o texto tiver uma das palavras da regra (sem diferenciar acento ou maiúscula), responde o texto da regra.
2. **Fora do horário** — avisa quando chega fora do expediente configurado (horário de Brasília), no máximo uma vez a cada N minutos por contato.
3. **Boas-vindas** — primeira mensagem de um contato novo.
4. **IA** — se nenhuma regra bloqueou, o provedor configurado responde (BYOK, Ollama ou Agentes Chat).

Use `{nome}` no texto para o primeiro nome do cliente. As respostas aparecem na conversa com a etiqueta **Resposta automática**; as da IA, com a etiqueta **IA**. API: `GET/POST /api/settings/auto-reply` e `POST /api/settings/auto-reply/test`.

A conversa segue o visual do WhatsApp: balões verde/branco, separador de dia, `*negrito*`, `_itálico_`, `~riscado~` e links clicáveis, em tema claro e escuro.

## Destaques de operação

### Consulta e inteligência

A Consulta combina contexto da sessão, CRM 360°, busca textual, conhecimento salvo, aprendizados, grafo de relações, ferramentas operacionais e APIs públicas. O Reasoning Engine planeja a investigação e sintetiza as evidências retornadas. Ações que alteram dados são apresentadas para revisão humana quando aplicável.

O catálogo público reúne 116 integrações. A disponibilidade de serviços externos varia; a interface pode indicar falhas, limites de uso ou instabilidade do provedor.

### Catálogo e estoque

Categorias são criadas pela operação, sem uma lista fixa por nicho. Composições aceitam conversões de unidades compatíveis e alimentam custo e capacidade de produção. Pedidos podem reservar, consumir ou devolver estoque conforme o ciclo; o fechamento comercial não confirma pagamento por si só. O histórico da venda guarda o custo e os componentes daquele momento.

### Kanban e indicadores

Movimentações de cartões são persistidas com histórico e permitem reordenação. Regras de negócio conectam as etapas do funil e dos pedidos aos módulos relacionados. Os indicadores unificados evitam somar negociações abertas como receita recebida.

### Financeiro e rastreamento

O financeiro separa valores recebidos, faturados, em aberto e despesas pagas. O rastreamento liga eventos de campanha e origem ao percurso do contato e à conversão, com importação e fila de reconciliação.

## Tecnologias

- **Interface:** React 19, TypeScript, Vite e `@xyflow/react`.
- **Servidor:** Node.js, Express 5 e módulos ES.
- **Persistência:** SQLite local, com inicialização e evolução das tabelas pelo servidor.
- **Integrações:** Baileys, Meta WhatsApp Cloud API, Google Calendar API, provedores BYOK, Ollama, Agentes Chat, APIs públicas e endpoint MCP JSON-RPC.

## Requisitos

- Node.js 20 ou superior.
- npm.
- Para usar integrações externas, as credenciais e contas correspondentes configuradas em **Configurações → Conexões**.

## Instalação e execução

```bash
git clone https://github.com/matheusmongarde/zapflow.git
cd zapflow
npm install
npm run build
npm start
```

Abra <http://127.0.0.1:4180>.

### Docker e Dokploy

O repositório inclui um `Dockerfile`; Dokploy e plataformas compatíveis podem criar o serviço diretamente da URL do GitHub, sem configuração Compose Raw.

**No Dokploy:** crie um projeto e um serviço do tipo **Application**, selecione **GitHub** como fonte e informe `https://github.com/matheusmongarde/zapflow`. Use a raiz do repositório como diretório de build. O Dokploy detecta o `Dockerfile` automaticamente. Configure a porta do container como `4180` e associe o domínio com HTTPS pelo proxy da plataforma.

Adicione um volume persistente com destino **`/app/data`**. Esse caminho é obrigatório para manter o banco SQLite (`crm.sqlite` e arquivos WAL), a chave de criptografia, as credenciais do WhatsApp, as configurações, uploads e áudios durante novos deploys. A imagem cria a pasta para o usuário sem privilégios `node` (UID 1000); em bind mounts, conceda a esse UID permissão de leitura e escrita. Não monte um volume em `/app` ou `/app/server`, pois isso oculta os arquivos da aplicação.

O container escuta em `0.0.0.0:4180`, roda como usuário não-root e inclui uma verificação de saúde TCP. Não publique diretamente a porta em uma rede não confiável: use o proxy HTTPS do Dokploy e mantenha os endpoints administrativos protegidos pela autenticação do ZapFlow. Faça backup do volume `/app/data` antes de atualizar a imagem. Para atualizar, faça redeploy/pull da imagem mais recente mantendo o mesmo volume; não remova o volume ao excluir ou recriar o serviço.

Para executar localmente com Docker:

```bash
docker build -t zapflow .
docker run -d --name zapflow --restart unless-stopped -p 4180:4180 -v zapflow-data:/app/data zapflow
```

Abra <http://127.0.0.1:4180>. Para parar e iniciar novamente, use `docker stop zapflow` e `docker start zapflow`; os dados permanecem no volume `zapflow-data`.

O servidor usa `HOST=0.0.0.0` por padrão e a porta `4180`. Para alterar:

```bash
HOST=0.0.0.0 PORT=4180 npm start
```

### Desenvolvimento

Em um terminal, inicie o backend:

```bash
npm start
```

Em outro, inicie o Vite:

```bash
npm run dev
```

O endereço de desenvolvimento padrão do Vite é <http://127.0.0.1:5175>; as chamadas `/api` e `/mcp` são encaminhadas ao backend na porta `4180`.

## Primeiro acesso

Na primeira vez que abre, o ZapFlow mostra o onboarding, e a criação da conta já faz parte dele:

1. **Conta admin**: nome, e-mail e senha forte. Depois disso, o cadastro público fica bloqueado.
2. **Perfil da empresa**: o que vocês fazem, para quem, o tom de voz e as palavras proibidas. Os agentes do WhatsApp seguem essa ficha.
3. **Conexões**: o assistente abre sozinho com WhatsApp (QR), IA e Pix. Escolha BYOK, Ollama ou Agentes Chat; dá para pular e voltar depois em **Conexões → Onboarding**.

Modelos padrão por provedor: Claude `claude-sonnet-5-5`, OpenAI `gpt-5-mini`, Gemini `gemini-flash-latest`, Grok `grok-4.3`, DeepSeek `deepseek-chat`. Se uma configuração antiga tiver um modelo que o provedor já aposentou (Claude 3.x, Gemini 1.x/2.0, Grok 2/3), o ZapFlow troca sozinho pelo padrão.

## Configuração das integrações

As conexões são configuradas no próprio ZapFlow, em **Configurações → Conexões**. Chaves de IA, WhatsApp, voz e outros serviços são opcionais e dependem do recurso que se deseja usar.

Para Google Calendar e Meet:

1. Ative a Google Calendar API e crie um OAuth Client do tipo Web application no Google Cloud.
2. Cadastre o Redirect URI informado pelo painel de conexão. No acesso local padrão: `http://127.0.0.1:4180/api/integrations/google-calendar/callback`.
3. Informe o Client ID e o Client Secret no ZapFlow e autorize a conta Google.
4. Se o app OAuth estiver em modo **Testing** no Google Cloud, adicione seu e-mail em *Test users*. Nesse modo o Google expira o login a cada 7 dias; publique o app (**In production**) para a conexão não cair.

O WhatsApp precisa ser pareado com a sessão local. As credenciais OAuth e de provedores externos não são fornecidas pelo projeto.

## Comandos disponíveis

| Comando | Uso |
| --- | --- |
| `npm run dev` | Inicia a interface Vite para desenvolvimento. |
| `npm run build` | Gera a interface de produção em `dist/`. |
| `npm run typecheck` | Verifica os tipos TypeScript sem emitir arquivos. |
| `npm start` | Inicia o servidor Express e serve a aplicação. |

Os testes de regressão existentes são scripts independentes em `scripts/` e devem ser executados com Node, por exemplo:

```bash
NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-finance-3.0.mjs
NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-tracking-3.0.mjs
NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-catalog-3.0.mjs
NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-final-polish-01.mjs
NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-final-polish-03.mjs
```

Os scripts de teste mais recentes usam uma base em memória quando executados com a configuração de teste prevista no próprio script. Não há comando `npm test` declarado no momento.

## Estrutura do projeto

```text
server/                 API, SQLite, regras de negócio e integrações
server/baileys.mjs      Conexão WhatsApp por QR Code
server/inbound.mjs      Entrada de mensagens + respostas automáticas
server/whatsapp-dispatcher.mjs  API oficial da Meta e webhook
server/intel/            Consulta, busca, memória, grafo e ferramentas
src/                     Aplicação React e módulos visuais
scripts/                 Auditorias, geração de corpus e testes isolados
docs/                    Documentação específica da Consulta
data/                    Banco local, configuração e arquivos gerados
dist/                    Build de produção da interface
```

## Dados e segurança

Ao instalar ou usar o ZapFlow você concorda com os [Termos de Uso](./TERMOS-DE-USO.md). Dentro do app eles ficam em `/termos-de-uso.html`.

- O banco principal é `data/crm.sqlite`; a pasta `data/` também pode conter arquivos de mídia, auditorias e a chave local de criptografia.
- Faça backup da pasta `data/` antes de atualizar ou migrar uma instalação que já tenha informações importantes.
- **Não publique nem inclua `data/`, bancos SQLite, arquivos de chave, tokens, credenciais ou sessões do WhatsApp em commits, pacotes ou capturas de tela.** A chave local deve permanecer junto da instalação protegida; perdê-la pode impedir a leitura de segredos previamente cifrados.
- Configure integrações apenas com credenciais das contas autorizadas pelo responsável pela instalação.
- O endpoint MCP usa um token gerenciado pelo ZapFlow. Trate-o como senha e não o compartilhe publicamente.
- Este projeto não inclui credenciais de Google, provedores de IA, plataformas de anúncios ou contas de WhatsApp.

## Documentação relacionada

- [Termos de Uso](./TERMOS-DE-USO.md)
- [Método da Consulta](./CONSULT-METHOD.md)
- [Consulta 2.0](./docs/CONSULTA-2.0.md)
- [Consulta 2.1](./docs/CONSULTA-2.1.md)
- [Consulta Operacional](./docs/CONSULTA-OPERACIONAL.md)
- [Guia de design](./DESIGN.md)

## Projeto

ZapFlow OS é desenvolvido por [Matheus Mongarde](https://github.com/matheusmongarde).

### Dedicatória

Este projeto é dedicado ao **Achilles** ([@achillessjunior](https://x.com/achillessjunior)), que acreditou no ZapFlow e bancou a reta final para ele sair do papel. Obrigado, irmão.

### Comunidade

Entre no [grupo do WhatsApp](https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV) para trocar automações, tirar dúvidas e receber as novidades primeiro.
