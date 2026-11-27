# Plano de correções — PRD 19 (ciclo de testes de 24–26/11/2026)

Fonte: `docs/MotoFlow-entrega-2026-11-27` (PRD 18, PRD 19, relatório do primeiro ciclo).
Base de código: commit `2b58e09` (produção).

## 1. Diagnóstico: causa real de cada falha

| Teste | Sintoma relatado | Causa encontrada no código |
|---|---|---|
| LOG-05 | Voltar após logout mostra a tela anterior | Logout invalida a sessão no servidor (ok), mas `/admin` não envia `Cache-Control: no-store` e a página não trata `pageshow` (bfcache). O navegador reexibe a tela da memória. O logout usa `location.href` (fica no histórico) em vez de `location.replace`. |
| MOT-01 | Vendedor não consegue cadastrar moto | `POST /api/motorcycles` aceita só `ADMIN, GERENTE, ESTOQUE` → vendedor recebe 403. A tela também exige placa (`if (!newPlate \|\| !newModel) return;`) e sai sem aviso. |
| MOT-04 | Não foi possível alterar o preço | A API aceita `publicPrice` no PATCH e audita `PRICE_CHANGE`, mas **não existe campo de edição de preço na tela**. |
| VEN-02 | Venda com troca não completa | A tela envia ano fixo `2021`; a API inventa marca `Honda`, cor `Preta` e km `20000`; a moto da troca só é criada se houver placa; entra como `EM_PREPARACAO` (não "em revisão"); faltam proprietário e débitos. |
| FIN-02 | Baixa parcial bloqueada por conta financeira | Tabela `FinancialAccount` vazia e **não existe tela nem API para criar conta**. O modal de baixa tem `select required` de conta → impossível baixar. Também: valor inicial da baixa = valor total (não o saldo) e mensagem diz "liquidado" mesmo em baixa parcial. |
| Pessoa (CADASTRO LOGIN) | Campos aparecem preenchidos | Formulário sem `autoComplete` adequado: o navegador preenche e-mail/senha salvos do login. Estado do formulário anterior também pode ficar. |

## 2. Fases de implementação

Cada fase: código → testes automatizados → build → testes locais → commit → (com sua aprovação) deploy → reteste em produção.

### Fase 1 — P0/P1 (segurança e bloqueios)

**COR-01 Logout seguro**
- `proxy.ts`: `Cache-Control: no-store, private` em `/admin` e `/api`.
- `/admin`: no `pageshow` com `persisted`, recarregar; revalidar `/api/auth/me` ao focar a aba; sem sessão → `location.replace('/login')`.
- Logout com `location.replace` e limpeza do estado em memória.
- Teste: script com cookie revogado → 401 em todas as APIs; checagem do cabeçalho `no-store`.

**COR-02 Vendedor cadastra moto (pré-cadastro)**
- Liberar `VENDEDOR` no POST; status inicial `AGUARDANDO_REVISAO` para vendedor, `DISPONIVEL` para admin/gerente.
- Ignorar no servidor campos privados enviados pelo vendedor (custo, fornecedor, chassi, renavam).
- Botão "Aprovar cadastro" para ADMIN/GERENTE (auditado).
- Tela: placa opcional, mensagem clara para campo faltando.
- Placa duplicada continua bloqueada.

**COR-03 Edição de preço**
- Campo "Preço público" na ficha da moto para ADMIN/GERENTE, com motivo obrigatório.
- Validação: > 0, numérico, limite (ex.: até R$ 1.000.000).
- Vendedor → 403 (já existe no servidor; esconder na tela).
- Histórico antes/depois na auditoria (já existe) e exibido na ficha.

**COR-05 Conta financeira e baixa parcial**
- API e tela para criar conta (`CAIXA`, `BANCO`, `PIX`) — assistente "Cadastre a primeira conta" quando não houver nenhuma.
- Modal de baixa: valor inicial = saldo em aberto; mostra pago/restante; mensagem "Baixa parcial registrada" vs. "Título liquidado".
- Idempotência: chave por requisição para evitar baixa duplicada por duplo clique.
- Regras já existentes mantidas (recusa acima do saldo; PAGO só quando total cobre o valor).

### Fase 2 — P1 restante

**COR-04 Venda com troca**
- Campos da troca na tela: marca, modelo, ano, cor, km, placa (opcional), proprietário, valor de avaliação, débitos conhecidos.
- Remover valores inventados do servidor; validar campos obrigatórios.
- Moto recebida nasce `AGUARDANDO_REVISAO`, vinculada à venda.
- Lançamentos: entrada em dinheiro = preço − troca − descontos; pendência da moto recebida; débitos como contas a pagar.
- Cancelar venda: reverter moto vendida, apagar/estornar lançamentos e marcar troca, tudo auditado.

**COR-06 Formulário de pessoa sem autopreenchimento**
- `autoComplete="off"`/nomes de campo não ambíguos; reset do estado ao abrir "novo".
- Reutilizar dados de pessoa existente só com confirmação.

### Fase 3 — P2

- **COR-07** Endereço completo (CEP, logradouro, número, complemento, bairro, cidade, UF) e preferência de contato. O schema já tem `postalCode/address/neighborhood/city/state`; faltam `number/complement`.
- **COR-08** Editar e arquivar pessoa (`active=false`), auditoria antes/depois, arquivadas fora das buscas padrão.
- **COR-09** Filtros de negociação (data, cliente, placa, vendedor, tipo, status) e contrato com endereço, troca e débitos.
- **COR-10** Estoque: município, débitos, documentos faltantes, fotos, localização, dias em estoque; anexos com histórico.

### Fase 4 — Regressão e homologação
- Atualizar `scripts/e2e` com os casos LOG-05, MOT-01/04, VEN-02, FIN-02/03/04.
- Rodar unidade, auth (47), smoke (19) e funcionais; executar ERR-01 a ERR-04.
- Limpar dados `TESTE-` (`scripts/ops/limpar-dados-ficticios.js`).
- Novo PDF de reteste para os testadores.

## 2.1 Andamento (27/11/2026)

| Fase | Situação | Evidência |
|---|---|---|
| 1 — COR-01, 02, 03, 05 | Feita e commitada (`19d7089`), não publicada | `scripts/e2e/fase1_prd19_test.js` 30/30 |
| 2 — COR-04, 06 | Feita localmente, sem commit | `scripts/e2e/fase2_prd19_test.js` 24/24 |
| 3 — COR-07, 08, 09 | Feita localmente, sem commit | `scripts/e2e/fase3_prd19_test.js` 33/33 |
| 3 — COR-10 | Parcial: fotos, localização, débitos pendentes e dias na lista | Anexos e município/documentos faltantes dependem de decisão (abaixo) |
| Regressão | Autenticação 47/47, smoke 19/19, unidade 43/43 | servidor local contra o banco de produção, dados `TESTE-` apagados ao final |

Defeitos achados além do relatório e corrigidos:
- Venda: aviso de sucesso lia `data.grossProfit` (inexistente) e mostrava "Erro de conexão" com a venda gravada.
- Venda: cliente era reaproveitado só pelo telefone, gravando a venda no cadastro de outra pessoa.
- Pessoa: toda pessoa nova era gravada com cidade "Florianópolis/SC" sem campo na tela.
- Contrato: chassi nunca saía (campo lido como `chassi` em vez de `chassis`); cidade/UF do comprador inventadas.
- Documentos: resposta devolvia a moto completa (chassi/renavam) e o CPF do cliente ao vendedor.

Pendente de decisão:
- **Anexos (COR-10):** exige armazenamento de arquivos (ex.: Supabase Storage) e tabela nova de anexos.
- **Município de emplacamento e documentos faltantes (COR-10):** exigem colunas novas na moto (migração no banco de produção).
- **Venda cancelada:** hoje a venda é removida e a cópia fica na auditoria, porque o schema não tem status na venda e a moto só pode ter uma venda. Uma migração com `status`/`canceledAt` deixaria o histórico na própria tabela.

## 3. Decisões assumidas (confirmar)

| Pergunta do relatório | Proposta |
|---|---|
| Vendedor cria moto direto ou pré-cadastro? | Pré-cadastro `AGUARDANDO_REVISAO`, aprovado por gerente/admin. Fica fora da vitrine até aprovação + publicação. |
| Quem altera preço e com qual limite? | ADMIN e GERENTE, sem alçada por enquanto; motivo obrigatório e auditoria. |
| Renavam/chassi em contratos? | Só no contrato de compra e venda, visível a ADMIN/GERENTE/FINANCEIRO. |
| Baixa exige conta? | Sim, mas a tela oferece criar conta (caixa/PIX/banco) na hora. |
| Endereço obrigatório? | Só para emitir contrato. |
| "Excluir pessoa"? | Arquivar (inativar), nunca apagar histórico. |
