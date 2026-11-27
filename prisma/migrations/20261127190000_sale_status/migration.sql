-- PRD 19: venda cancelada passa a ter status em vez de ser apagada.
-- Aditiva: vendas existentes ficam ATIVA. Reversão no fim do arquivo.

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ATIVA',
ADD COLUMN "canceledAt" TIMESTAMP(3),
ADD COLUMN "canceledById" TEXT,
ADD COLUMN "cancelReason" TEXT;

-- Uma moto pode ter várias vendas (histórico), mas só uma ATIVA.
DROP INDEX "Sale_motorcycleId_key";
CREATE INDEX "Sale_motorcycleId_idx" ON "Sale"("motorcycleId");
CREATE INDEX "Sale_status_idx" ON "Sale"("status");
CREATE UNIQUE INDEX "Sale_motorcycleId_active_key" ON "Sale"("motorcycleId") WHERE "status" = 'ATIVA';

-- Reversão (manual, só se não houver duas vendas da mesma moto):
--   DROP INDEX "Sale_motorcycleId_active_key";
--   DROP INDEX "Sale_status_idx";
--   DROP INDEX "Sale_motorcycleId_idx";
--   CREATE UNIQUE INDEX "Sale_motorcycleId_key" ON "Sale"("motorcycleId");
--   ALTER TABLE "Sale" DROP COLUMN "cancelReason", DROP COLUMN "canceledById",
--     DROP COLUMN "canceledAt", DROP COLUMN "status";
