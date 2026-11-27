# Estratégia de logs e auditoria do MotoFlow

Este documento descreve onde cada tipo de registro fica, o que nunca pode aparecer nele e por quanto tempo é guardado.

## 1. Três lugares, três finalidades

| Onde | Para quê | Quem lê | Exemplo |
|---|---|---|---|
| **Log estruturado** (Pino → logs da Vercel) | Diagnóstico técnico: erros, avisos, manutenção | Desenvolvimento/suporte | `Erro ao cadastrar moto`, `Sessão rejeitada` |
| **Trilha de auditoria** (tabela `AuditLog`) | Quem fez o quê, quando e de onde, nas operações de negócio e de segurança | Gestão / auditoria (aba Auditoria) | `PRICE_CHANGE`, `SALE_CANCEL`, `LOGIN_FAILED` |
| **Histórico de integração** (`SyncLog`, `ExternalLead.rawPayload`) | Rastrear o que foi enviado/recebido dos portais | Gestão de integrações | `WEBHOOK_LEAD`, `REMOVE` |

Regra prática: **erro técnico vai para o log; ação de pessoa ou evento de segurança vai para a trilha.** Evento que se repete a cada requisição (ex.: cookie revogado sendo reenviado) vai para o log, não para a trilha.

## 2. Identificador da requisição (`requestId`)

- Toda chamada a `/api` recebe um `requestId` (o proxy gera, ou aceita o enviado pelo cliente se for válido).
- Ele volta no cabeçalho `X-Request-Id` e, em erro 500, também no corpo da resposta.
- Todas as linhas de log da requisição trazem o mesmo `requestId`. Para investigar um erro relatado: procure o `requestId` nos logs da Vercel.

## 3. O que nunca entra em log, trilha ou payload guardado

- Senha, hash de senha, token de sessão, cookie, chave de API, segredo de webhook, string de conexão.
- CPF/CNPJ completo (só os 2 últimos dígitos), telefone completo (só os 2 últimos), e-mail completo (inicial + domínio).
- Endereço, data de nascimento, dados bancários, chassi e renavam em log técnico.
- Pilha de erro em produção (só em desenvolvimento).

Implementação: `src/lib/log-sanitize.ts` (`sanitizeForLog`, `maskPayloadForStorage`, `maskEmailForAudit`), aplicado automaticamente pelo `src/lib/logger.ts`. Mensagens internas de erro (ex.: do Prisma) nunca vão para a resposta ao cliente: só `AppError` tem mensagem pública (`src/lib/errors.ts`).

## 4. Eventos auditados

| Área | Ações |
|---|---|
| Acesso | `LOGIN`, `LOGIN_FAILED` (motivo; e-mail mascarado), `LOGIN_BLOCKED` (1x por conta+IP a cada 15 min), `LOGOUT`, `SWITCH_USER` |
| Sessão | Sessão revogada reenviada: **log** `Sessão rejeitada` (nível warn), não trilha |
| Motos | `CREATE`, `MOTO_PRECADASTRO`, `MOTO_APROVADA`, `STATUS_CHANGE`, `PRICE_CHANGE` (com motivo), `PUBLISH`/`UNPUBLISH`, `MOTO_DOCUMENTOS`, custos |
| Vendas | `SALE_CREATE`, `SALE_CANCEL` (motivo, estornos) |
| Pessoas | `PERSON_UPDATE` (antes/depois, CPF mascarado), `PERSON_ARCHIVE`, `PERSON_UNARCHIVE` |
| Financeiro | `FINANCIAL_ACCOUNT_CREATE`, `FINANCIAL_BAIXA` (pago, total, saldo, conta) |
| Documentos | `DOCUMENT_GENERATE` |
| Integrações | `WEBHOOK_ACCEPTED`, `WEBHOOK_REJECTED`, `PORTAL_UNPUBLISH_FAILED`, `PORTAL_UNPUBLISH_GAVE_UP`, ações de portal |

O IP gravado é o **último** valor de `X-Forwarded-For` (o que a Vercel acrescenta); o primeiro pode ser forjado pelo cliente. Sem IP identificável grava `unknown`.

Se gravar na trilha falhar, o evento completo (já sanitizado) vai para o log com o `requestId` — não se perde e não derruba a operação.

## 5. Retenção

| Dado | Prazo | Como |
|---|---|---|
| `ExternalLead.rawPayload` (já mascarado) | 90 dias, depois vira `null` | Automático (manutenção de integrações) ou `scripts/ops/retencao-integracoes.js` |
| `SyncLog` | 180 dias, depois apagado | Idem |
| `AuditLog` | Mantido (histórico legal/financeiro) | Revisar prazo com o responsável e a contabilidade |
| Logs da Vercel | Conforme o plano da Vercel | — |

A manutenção automática roda no máximo 1x por hora por instância, disparada pelo webhook de portal (`maybeRunIntegrationMaintenance`). Ela também tenta de novo retirar anúncios de motos vendidas que falharam (até 5 tentativas; depois cria alerta crítico e registra `PORTAL_UNPUBLISH_GAVE_UP`).

## 6. Como investigar

1. Usuário relata erro → peça o código de referência (`requestId`) e o horário.
2. Procure o `requestId` nos logs da Vercel (`vercel logs` ou painel).
3. Para "quem fez", use a aba Auditoria (filtro por ação/entidade).
4. Para integração, consulte o histórico de sincronização na aba Portais.

## 7. Testes

- `scripts/tests/log-sanitize.test.ts`: mascaramento e limites.
- `scripts/tests/request-context.test.ts`: `requestId`.
- `scripts/e2e/logs_etapas_test.js`: trilha de login/logout, webhook aceito e payloads mascarados.
