# Proposta — COR-10 (estoque e anexos) e venda cancelada

Situação em 27/11/2026: Fases 1 a 3 do PRD 19 em produção (`69aff72`). Os dois itens abaixo exigem mudar o banco de produção (Supabase) e, no caso dos anexos, escolher onde guardar arquivos. Nada disso foi feito.

## 1. Venda cancelada com status (recomendado primeiro)

**Hoje:** ao cancelar, a venda é removida da tabela e uma cópia completa fica na auditoria. Motivo: `Sale` não tem status e `motorcycleId` é único (uma moto só pode ter uma venda).

**Proposta:**
- `Sale.status` (`ATIVA` | `CANCELADA`, padrão `ATIVA`), `canceledAt`, `canceledBy`, `cancelReason`.
- Trocar `motorcycleId @unique` por índice comum + regra no código: só uma venda **ATIVA** por moto.
- Cancelar passa a marcar a venda em vez de apagar; listas mostram canceladas com filtro.

**Risco:** baixo. Colunas novas com padrão; vendas existentes ficam `ATIVA`. A troca do índice único é a única mudança estrutural.
**Reversão:** remover as colunas e recriar o índice único (só se não houver duas vendas da mesma moto).
**Esforço:** ~meio dia com testes.

## 2. COR-10 — campos novos do estoque

**Proposta:** na moto, `plateCity` (município de emplacamento), `plateState` (UF) e `missingDocuments` (lista de texto: CRLV, ATPV-e, laudo, chave reserva, manual...).
**Risco:** baixo (colunas opcionais).
**Esforço:** ~meio dia (campos no cadastro/ficha, coluna e filtro na lista).

## 3. COR-10 — anexos (comprovantes e consultas de trânsito)

**Opções de armazenamento:**

| Opção | Prós | Contras |
|---|---|---|
| **Supabase Storage, bucket privado** (recomendado) | Já usamos Supabase; links assinados com validade; sem serviço novo | Precisa criar o bucket e usar a chave de serviço no servidor (a chave atual exposta deve ser rotacionada antes) |
| Vercel Blob | Integração simples com o deploy | Serviço e cobrança novos; outro lugar com dados pessoais |
| Guardar no banco (base64) | Nada novo | Banco cresce rápido; ruim para PDFs e fotos |

**Proposta (Supabase Storage):**
- Tabela `Attachment` (`id`, `motorcycleId`, `kind`, `fileName`, `mimeType`, `size`, `storagePath`, `uploadedBy`, `createdAt`, `deletedAt`).
- Upload só por ADMIN/GERENTE/FINANCEIRO; tipos permitidos PDF/JPG/PNG/WebP; até 10 MB; nome do arquivo sanitizado.
- Download por link assinado de curta duração, com auditoria de quem enviou, abriu ou excluiu.
- Exclusão lógica (`deletedAt`) para manter o histórico.

**Esforço:** ~1 a 2 dias com testes.

## Pré-requisitos antes de qualquer migração

1. Backup do banco (`scripts/backup_db.js` ou backup do painel do Supabase).
2. Aplicar a migração primeiro num banco de teste separado. Hoje o `.env` local aponta para produção.
3. Rotacionar a chave `sb_secret` do Supabase exposta no início do projeto (necessário para os anexos).

## Decisões pedidas

1. Fazer a venda cancelada com status? (recomendado: sim)
2. Fazer os campos novos do estoque? (recomendado: sim)
3. Anexos: Supabase Storage, Vercel Blob ou deixar para depois?
