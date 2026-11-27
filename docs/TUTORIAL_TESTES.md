# Tutorial de testes do MotoFlow

Este tutorial mostra, passo a passo, como testar o sistema: no computador local, em produção (https://therockmotos.vercel.app) e como limpar os dados de teste depois.

---

## 0. Regras que valem sempre

1. **Produção é dado real.** Teste de escrita em produção só com dado fictício. Todo registro criado precisa começar com `TESTE-` (nome, modelo ou descrição) ou usar e-mail `@teste.invalid`.
2. **Leitura antes de escrita.** Rode primeiro os testes que só leem (smoke, segurança). Escrita só depois.
3. **Nunca cole senhas, chaves ou o conteúdo de `.env` em chat, em issue ou em commit.** Os scripts leem senhas de arquivo e não as imprimem.
4. **Apague o arquivo de credenciais depois de usar.** O `reset_passwords.js` cria `.local-credentials.txt` (ignorado pelo git). Apague-o quando terminar.
5. **Limpe ao final.** Use o script de limpeza (seção 7) e confira com o inventário.
6. **Anote o resultado.** Registre data, comando, saída e o que falhou.

---

## 1. Pré-requisitos

| Item | Como verificar | Versão esperada |
|---|---|---|
| Node.js | `node --version` | 22.x (testado com 22.20) |
| npm | `npm --version` | 10.x |
| Dependências instaladas | pasta `node_modules` existe | — |
| Arquivo `.env` | existe na raiz de `motoflow` | ver passo 2 |
| Vercel CLI (só para deploy) | `vercel --version` | 58.x |

Abra o terminal na pasta do projeto:

```bash
cd "D:/Claudcoude/projetos/Cassio/motoflow"
```

---

## 2. Preparar o ambiente

### 2.1 Instalar dependências

```bash
npm install
```

### 2.2 Conferir o `.env`

O arquivo `.env` precisa ter, no mínimo:

- `DATABASE_URL` (pooler, porta 6543, com `?pgbouncer=true`)
- `DIRECT_URL` (pooler, porta 5432)
- `SESSION_SECRET` (mínimo de 32 caracteres)
- `BANK_WEBHOOK_SECRET` (mínimo de 32 caracteres, se for testar o webhook bancário)

Use `.env.example` como modelo. **Não copie valores reais para o chat.** Para conferir que as variáveis existem sem mostrar os valores:

```bash
node -e "require('fs').readFileSync('.env','utf8').split('\n').filter(l=>l.includes('=')).forEach(l=>console.log(l.split('=')[0]))"
```

### 2.3 Gerar o cliente Prisma

```bash
npx prisma generate
```

### 2.4 Conferir que o banco responde

```bash
node --env-file=.env scripts/ops/inventario-dados-ficticios.js
```

Se aparecer uma tabela com contagens, a conexão está ok. Se aparecer `ERRO`, veja a seção 9.

---

## 3. Testes automatizados de unidade

Testam funções puras (sanitização de log, identificador de requisição, assinatura de webhook, validação de CPF/CNPJ, etc.).

### Passo 3.1 — rodar a suíte

```bash
node --test scripts/tests/*.test.ts
```

**Resultado esperado:** todas as linhas `ok` e, no final, `fail 0`. Hoje são 21 testes.

### Passo 3.2 — checar tipos

```bash
npx tsc --noEmit -p .
```

**Resultado esperado:** nenhuma saída e código de saída 0.

### Passo 3.3 — build de produção

```bash
npm run build
```

**Resultado esperado:** termina com `Compiled successfully` e sem erro de página. O build roda `prisma generate` antes do `next build`.

---

## 4. Testes locais de ponta a ponta (servidor na sua máquina)

> **Atenção:** o `.env` atual aponta para o **banco de produção** (Supabase). Ou seja, o servidor local, o `reset_passwords.js` e os scripts da seção 4 gravam no mesmo banco que o site no ar. Antes de seguir, ou aponte o `.env` para um banco de teste separado, ou use só leitura. Não rode `reset_passwords.js` sem saber que ele troca as senhas dos usuários do banco selecionado.

### Passo 4.1 — subir o servidor

Em um terminal separado:

```bash
npm run build
npx next start -p 3123
```

Deixe esse terminal aberto. Ele mostra as requisições e os erros.

### Passo 4.2 — verificar que responde

Em outro terminal:

```bash
curl -s -i http://localhost:3123/api/financial | head -n 5
```

**Resultado esperado:** `HTTP/1.1 401` e uma linha `X-Request-Id: req_...`.

### Passo 4.3 — rodar a suíte de autenticação

Os testes de autenticação precisam das senhas dos usuários de teste. Gere o arquivo (somente se ainda não existir):

```bash
node scripts/reset_passwords.js
```

Isso cria `.local-credentials.txt`. Depois rode:

```bash
BASE=http://localhost:3123 node scripts/e2e/auth_test.js .local-credentials.txt scripts/e2e/saida_auth.json
```

**Resultado esperado:** `47 passed, 0 failed`.

O segundo argumento é um arquivo onde o script grava o ID do lead criado no teste. Pode apagar esse arquivo depois.

---

## 5. Testes em produção

### Passo 5.1 — smoke test (somente leitura)

Verifica se o site responde e se as rotas sensíveis não vazam dados.

```bash
BASE=https://therockmotos.vercel.app node scripts/e2e/smoke_prod.js
```

**Resultado esperado:** todos os checks `PASS`. Hoje são 19.

Checagens principais:
- `/login` retorna 200.
- `/api/...` sem sessão retorna 401 (nunca 200 com dados).
- Respostas não contêm campos sensíveis (`costs`, `chassis`, `renavam`, `passwordHash`, `apiKey`, `webhookSecret`).

### Passo 5.2 — suíte de autenticação em produção

```bash
BASE=https://therockmotos.vercel.app node scripts/e2e/auth_test.js .local-credentials.txt scripts/e2e/saida_auth.json
```

**Resultado esperado:** `47 passed, 0 failed`.

Este teste cria um lead anônimo de teste (`Teste Auth`). Limpe depois (seção 7).

### Passo 5.3 — testes funcionais de escrita (somente com dados TESTE-)

Antes de rodar, confirme que você autorizou escrita em produção. Os scripts criam motos, pessoas, vendas e leads com prefixo `TESTE-`.

```bash
BASE=https://therockmotos.vercel.app node scripts/e2e/functional_prod.js .local-credentials.txt
BASE=https://therockmotos.vercel.app node scripts/e2e/functional2_prod.js .local-credentials.txt
```

**Resultado esperado:** a maioria `PASS`. Falhas conhecidas:
- `VIT-002` em `functional_prod.js`: o script ainda espera publicar por `status`. A publicação na vitrine agora é manual por `isPublic`, feita por ADMIN/GERENTE. O teste precisa ser atualizado para usar `PATCH /api/motorcycles/:id` com `{ "isPublic": true }`.

### Passo 5.4 — conferir o que foi criado

```bash
node --env-file=.env scripts/ops/inventario-dados-ficticios.js
```

Confira as colunas `fict`. Se os números subiram, há registros de teste para limpar.

---

## 6. Testes manuais de tela (roteiro)

Use uma conta de teste (ADMIN, GERENTE, VENDEDOR ou FINANCEIRO) e crie só registros `TESTE-`.

| # | Passo | Resultado esperado |
|---|---|---|
| 1 | Abra `/login` e entre com senha errada 3 vezes | Mensagem genérica "E-mail ou senha inválidos." |
| 2 | Entre com a senha certa | Vai para `/admin` |
| 3 | Cadastre uma moto com modelo `TESTE-moto manual`, sem placa | Salva com placa vazia |
| 4 | Cadastre outra moto com a mesma placa | Erro de placa duplicada |
| 5 | Cadastre uma pessoa com CPF inválido (`111.111.111-11`) | Erro de documento inválido |
| 6 | Como VENDEDOR, abra o cadastro de moto e tente publicar na vitrine | Não aparece o botão, ou a API responde 403 |
| 7 | Como ADMIN, use "Publicar na vitrine" na moto de teste | Moto aparece como publicada |
| 8 | Como ADMIN, use "Retirar da vitrine" | Moto sai da vitrine |
| 9 | Registre uma baixa parcial de lançamento financeiro e depois a baixa do restante | Status vira PAGO só quando o total cobre o valor |
| 10 | Saia (logout) e tente abrir uma página de `/admin` | Redireciona para `/login` |
| 11 | Abra `/admin` em outra aba após o logout | Continua bloqueado |

Anote cada resultado. Se algo diferir, registre a tela, o horário e o `X-Request-Id` (aparece no corpo do erro 500).

---

## 7. Limpeza de dados fictícios

### Passo 7.1 — inventário (somente leitura)

```bash
node --env-file=.env scripts/ops/inventario-dados-ficticios.js
```

Mostra, para cada tabela, o total e quantos registros parecem fictícios.

### Passo 7.2 — simulação (não apaga)

```bash
DRY=1 node --env-file=.env scripts/ops/limpar-dados-ficticios.js
```

Mostra quantas motos, clientes, vendas, lançamentos, leads e tarefas seriam apagados. Confira os números com o inventário antes de seguir.

### Passo 7.3 — apagar

```bash
node --env-file=.env scripts/ops/limpar-dados-ficticios.js
```

O script apaga, em uma única transação e na ordem correta (lançamentos → vendas → leads → motos → clientes). Se algo falhar, nada é apagado.

**O que o script NÃO apaga:**
- Usuários, organização e filial.
- Motos, clientes e leads reais.
- Log de auditoria (`AuditLog`). Ele registra o histórico das operações, inclusive as de teste. Se quiser apagar, faça isso como decisão separada.

### Passo 7.4 — conferir

```bash
node --env-file=.env scripts/ops/inventario-dados-ficticios.js
```

**Resultado esperado:** `fict=0` em todas as tabelas, exceto `AuditLog`.

### Passo 7.5 — apagar o arquivo de credenciais

```bash
rm .local-credentials.txt
rm -f scripts/e2e/saida_auth.json
```

---

## 8. Deploy e verificação pós-deploy

### Passo 8.1 — publicar

```bash
vercel deploy --prod --yes
```

Anote a URL `Production` que aparece no fim da saída.

### Passo 8.2 — verificar

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://therockmotos.vercel.app/login
curl -s -i https://therockmotos.vercel.app/api/financial | grep -iE "^HTTP|x-request-id"
```

**Resultado esperado:** `200`, e depois `HTTP/...401` com `X-Request-Id`.

### Passo 8.3 — rodar smoke e autenticação

Repita as seções 5.1 e 5.2.

---

## 9. Problemas comuns

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| `P1001 Can't reach database` | Porta ou host errado no `.env` | Use o pooler (`aws-0-...pooler.supabase.com`), porta 5432 para `DIRECT_URL` e 6543 para `DATABASE_URL` |
| `Failed to collect page data for /api/...` no build | Prisma não gerado | Rode `npx prisma generate` ou use `npm run build` |
| `Cannot find module` ao rodar um script | Caminho relativo errado | Rode o comando a partir da pasta `motoflow` |
| `The "path" argument must be of type string` | Script sem o argumento do arquivo de credenciais | Passe `.local-credentials.txt` e o arquivo de saída como argumentos |
| Muitas falhas de login (429) | Limite de tentativas atingido | Espere o tempo do `Retry-After` ou rode os testes de força bruta por último |
| Teste de logout derruba outros testes | Logout revoga todas as sessões do usuário | Rode o logout no fim de cada bloco |
| `500` com `requestId` no corpo | Erro interno | Procure o `requestId` nos logs da Vercel (`vercel logs`) |

---

## 10. Checklist final

- [ ] Testes unitários: 21 passando.
- [ ] `tsc --noEmit`: sem erro.
- [ ] Build: sem erro.
- [ ] Local (`next start`): autenticação 47/47.
- [ ] Produção, leitura: smoke 19/19.
- [ ] Produção, autenticação: 47/47.
- [ ] Produção, funcional: resultados anotados, incluindo falhas conhecidas.
- [ ] Limpeza: inventário com `fict=0` (exceto AuditLog).
- [ ] `.local-credentials.txt` apagado.
- [ ] Resultado registrado (data, comando, saída, falhas).

---

## Apêndice: onde estão os scripts

| Arquivo | Para que serve | Escreve em produção? |
|---|---|---|
| `scripts/tests/*.test.ts` | Testes de unidade | Não |
| `scripts/e2e/smoke_prod.js` | Smoke e segurança | Não |
| `scripts/e2e/auth_test.js` | Autenticação (47 checagens) | Sim (1 lead de teste) |
| `scripts/e2e/functional_prod.js` | Funcional, 1ª bateria | Sim (`TESTE-`) |
| `scripts/e2e/functional2_prod.js` | Funcional, pessoas, vendas, auditoria | Sim (`TESTE-`) |
| `scripts/ops/inventario-dados-ficticios.js` | Contagem de dados de teste | Não |
| `scripts/ops/limpar-dados-ficticios.js` | Remoção de dados de teste (`DRY=1` simula) | Sim (apaga) |
