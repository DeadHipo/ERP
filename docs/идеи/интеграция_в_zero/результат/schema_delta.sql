-- GENERATED, do not edit: packages/backend/scripts/zero-sandbox/delta-sql.ts
--   prisma migrate diff --from-schema-datamodel <zero-erp schema.prisma> --to-schema-datamodel <the same + schema_delta.prisma> --script
--   base: zero-erp schema whose DDL has sha256 4dd513bb4fb8eaeecc29d521622ae0a601920c7d9c62fa5957796bc3c1a7a1ce (the freeze); Prisma 6.19.2
--   delta: schema_delta.prisma sha256 6850c2fe5f1be8ab17bc1269f02084f21be0a71418f94cfaf045a4b6a4174b01
-- Additive: CREATE TYPE / CREATE TABLE / CREATE INDEX / ADD COLUMN (nullable) / ADD CONSTRAINT and one widening
-- (split_participants.share_percent DECIMAL(5,2) → DECIMAL(9,6)). No DROP, no RENAME, no SET NOT NULL.
-- CreateEnum
CREATE TYPE "EarningsDocumentKind" AS ENUM ('contract', 'appendix', 'buyout', 'advance_basis', 'adjustment_basis', 'payment_proof', 'return_proof', 'other', 'assumption', 'label_decision');

-- CreateEnum
CREATE TYPE "EarningsParticipationBase" AS ENUM ('net', 'bucket');

-- CreateEnum
CREATE TYPE "EarningsFundedFrom" AS ENUM ('top', 'artist_pool', 'artist_share', 'label_share');

-- CreateEnum
CREATE TYPE "EarningsOperationKind" AS ENUM ('payout', 'advance', 'deduction', 'credit', 'return', 'buyout', 'forgiveness', 'writeoff', 'adjustment');

-- CreateEnum
CREATE TYPE "EarningsArea" AS ENUM ('master', 'publishing');

-- CreateEnum
CREATE TYPE "PublishingFileStatus" AS ENUM ('loaded', 'superseded');

-- AlterTable
ALTER TABLE "splits" ADD COLUMN     "document_id" TEXT;

-- AlterTable
ALTER TABLE "split_participants" ADD COLUMN     "document_id" TEXT,
ALTER COLUMN "share_percent" SET DATA TYPE DECIMAL(9,6);

-- CreateTable
CREATE TABLE "label_aliases" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "alias_norm" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "label_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_documents" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "kind" "EarningsDocumentKind" NOT NULL,
    "has_file" BOOLEAN NOT NULL DEFAULT false,
    "requires_approval" BOOLEAN NOT NULL DEFAULT true,
    "approved_at" TIMESTAMP(3),
    "performer_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_participations" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "isrc" TEXT NOT NULL,
    "participant_id" TEXT NOT NULL,
    "percent" DECIMAL(9,6) NOT NULL,
    "base" "EarningsParticipationBase" NOT NULL,
    "funded_from" "EarningsFundedFrom" NOT NULL,
    "from_participant_id" TEXT,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "document_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_participations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_operations" (
    "id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "participant_id" TEXT NOT NULL,
    "kind" "EarningsOperationKind" NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "occurred_on" DATE NOT NULL,
    "area" "EarningsArea" NOT NULL DEFAULT 'master',
    "scope" JSONB,
    "migration" BOOLEAN NOT NULL DEFAULT false,
    "document_id" TEXT,
    "payment_proof_id" TEXT,
    "deactivated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_ad_expenses" (
    "id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "participant_id" TEXT,
    "isrc" TEXT,
    "month" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "recovery_percent" DECIMAL(9,6) NOT NULL,
    "bearer_sublabel_ref" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_ad_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_payees" (
    "id" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_payees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "earnings_holds" (
    "id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "blocks" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "earnings_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_statement_files" (
    "id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "status" "PublishingFileStatus" NOT NULL DEFAULT 'loaded',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_statement_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_songwriters" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_songwriters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_songs" (
    "id" TEXT NOT NULL,
    "songwriter_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_songs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_accruals" (
    "id" TEXT NOT NULL,
    "file_id" TEXT NOT NULL,
    "song_id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "payable_pico" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_accruals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_songwriter_links" (
    "id" TEXT NOT NULL,
    "songwriter_id" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_songwriter_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_terms" (
    "id" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "percent" DECIMAL(9,6) NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "document_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_song_splits" (
    "id" TEXT NOT NULL,
    "song_id" TEXT NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_song_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_song_split_rows" (
    "id" TEXT NOT NULL,
    "split_id" TEXT NOT NULL,
    "participant_id" TEXT NOT NULL,
    "share" DECIMAL(9,6) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_song_split_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "label_aliases_label_id_idx" ON "label_aliases"("label_id");

-- CreateIndex
CREATE UNIQUE INDEX "label_aliases_company_id_alias_norm_key" ON "label_aliases"("company_id", "alias_norm");

-- CreateIndex
CREATE INDEX "earnings_documents_company_id_idx" ON "earnings_documents"("company_id");

-- CreateIndex
CREATE INDEX "earnings_documents_performer_id_idx" ON "earnings_documents"("performer_id");

-- CreateIndex
CREATE INDEX "earnings_participations_company_id_isrc_idx" ON "earnings_participations"("company_id", "isrc");

-- CreateIndex
CREATE INDEX "earnings_participations_participant_id_idx" ON "earnings_participations"("participant_id");

-- CreateIndex
CREATE INDEX "earnings_participations_document_id_idx" ON "earnings_participations"("document_id");

-- CreateIndex
CREATE INDEX "earnings_operations_label_id_occurred_on_idx" ON "earnings_operations"("label_id", "occurred_on" DESC);

-- CreateIndex
CREATE INDEX "earnings_operations_participant_id_idx" ON "earnings_operations"("participant_id");

-- CreateIndex
CREATE INDEX "earnings_operations_document_id_idx" ON "earnings_operations"("document_id");

-- CreateIndex
CREATE INDEX "earnings_operations_payment_proof_id_idx" ON "earnings_operations"("payment_proof_id");

-- CreateIndex
CREATE INDEX "earnings_ad_expenses_label_id_month_idx" ON "earnings_ad_expenses"("label_id", "month");

-- CreateIndex
CREATE INDEX "earnings_ad_expenses_participant_id_idx" ON "earnings_ad_expenses"("participant_id");

-- CreateIndex
CREATE INDEX "earnings_ad_expenses_isrc_idx" ON "earnings_ad_expenses"("isrc");

-- CreateIndex
CREATE INDEX "earnings_payees_performer_id_idx" ON "earnings_payees"("performer_id");

-- CreateIndex
CREATE INDEX "earnings_holds_label_id_idx" ON "earnings_holds"("label_id");

-- CreateIndex
CREATE INDEX "earnings_holds_performer_id_idx" ON "earnings_holds"("performer_id");

-- CreateIndex
CREATE INDEX "publishing_statement_files_label_id_status_idx" ON "publishing_statement_files"("label_id", "status");

-- CreateIndex
CREATE INDEX "publishing_songwriters_company_id_idx" ON "publishing_songwriters"("company_id");

-- CreateIndex
CREATE INDEX "publishing_songs_songwriter_id_idx" ON "publishing_songs"("songwriter_id");

-- CreateIndex
CREATE INDEX "publishing_accruals_file_id_idx" ON "publishing_accruals"("file_id");

-- CreateIndex
CREATE INDEX "publishing_accruals_song_id_period_idx" ON "publishing_accruals"("song_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "publishing_songwriter_links_songwriter_id_key" ON "publishing_songwriter_links"("songwriter_id");

-- CreateIndex
CREATE INDEX "publishing_songwriter_links_performer_id_idx" ON "publishing_songwriter_links"("performer_id");

-- CreateIndex
CREATE INDEX "publishing_terms_performer_id_valid_from_idx" ON "publishing_terms"("performer_id", "valid_from");

-- CreateIndex
CREATE INDEX "publishing_terms_document_id_idx" ON "publishing_terms"("document_id");

-- CreateIndex
CREATE INDEX "publishing_song_splits_song_id_valid_from_idx" ON "publishing_song_splits"("song_id", "valid_from");

-- CreateIndex
CREATE INDEX "publishing_song_split_rows_split_id_idx" ON "publishing_song_split_rows"("split_id");

-- CreateIndex
CREATE INDEX "publishing_song_split_rows_participant_id_idx" ON "publishing_song_split_rows"("participant_id");

-- CreateIndex
CREATE INDEX "splits_document_id_idx" ON "splits"("document_id");

-- CreateIndex
CREATE INDEX "split_participants_document_id_idx" ON "split_participants"("document_id");

-- AddForeignKey
ALTER TABLE "splits" ADD CONSTRAINT "splits_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "split_participants" ADD CONSTRAINT "split_participants_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_aliases" ADD CONSTRAINT "label_aliases_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_aliases" ADD CONSTRAINT "label_aliases_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_documents" ADD CONSTRAINT "earnings_documents_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_documents" ADD CONSTRAINT "earnings_documents_performer_id_fkey" FOREIGN KEY ("performer_id") REFERENCES "performers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_participations" ADD CONSTRAINT "earnings_participations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_participations" ADD CONSTRAINT "earnings_participations_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_operations" ADD CONSTRAINT "earnings_operations_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_operations" ADD CONSTRAINT "earnings_operations_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_operations" ADD CONSTRAINT "earnings_operations_payment_proof_id_fkey" FOREIGN KEY ("payment_proof_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_ad_expenses" ADD CONSTRAINT "earnings_ad_expenses_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_payees" ADD CONSTRAINT "earnings_payees_performer_id_fkey" FOREIGN KEY ("performer_id") REFERENCES "performers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_holds" ADD CONSTRAINT "earnings_holds_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "earnings_holds" ADD CONSTRAINT "earnings_holds_performer_id_fkey" FOREIGN KEY ("performer_id") REFERENCES "performers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_statement_files" ADD CONSTRAINT "publishing_statement_files_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_songwriters" ADD CONSTRAINT "publishing_songwriters_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_songs" ADD CONSTRAINT "publishing_songs_songwriter_id_fkey" FOREIGN KEY ("songwriter_id") REFERENCES "publishing_songwriters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_accruals" ADD CONSTRAINT "publishing_accruals_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "publishing_statement_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_accruals" ADD CONSTRAINT "publishing_accruals_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "publishing_songs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_songwriter_links" ADD CONSTRAINT "publishing_songwriter_links_songwriter_id_fkey" FOREIGN KEY ("songwriter_id") REFERENCES "publishing_songwriters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_songwriter_links" ADD CONSTRAINT "publishing_songwriter_links_performer_id_fkey" FOREIGN KEY ("performer_id") REFERENCES "performers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_terms" ADD CONSTRAINT "publishing_terms_performer_id_fkey" FOREIGN KEY ("performer_id") REFERENCES "performers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_terms" ADD CONSTRAINT "publishing_terms_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "earnings_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_song_splits" ADD CONSTRAINT "publishing_song_splits_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "publishing_songs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_song_split_rows" ADD CONSTRAINT "publishing_song_split_rows_split_id_fkey" FOREIGN KEY ("split_id") REFERENCES "publishing_song_splits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

