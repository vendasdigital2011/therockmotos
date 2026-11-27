-- PRD 19 COR-10: município/UF de emplacamento e documentos faltantes da moto.
-- Aditiva: colunas opcionais, motos existentes ficam sem valor.

-- AlterTable
ALTER TABLE "Motorcycle" ADD COLUMN "plateCity" TEXT,
ADD COLUMN "plateState" TEXT,
ADD COLUMN "missingDocuments" TEXT;

-- Reversão (manual):
--   ALTER TABLE "Motorcycle" DROP COLUMN "missingDocuments", DROP COLUMN "plateState", DROP COLUMN "plateCity";
