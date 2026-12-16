-- Verification document content is kept in private storage. These columns record that a file
-- was received, its size and its digest. The storage key itself is never exposed by the API.
ALTER TABLE "verification_documents"
  ADD COLUMN "size_bytes" INTEGER,
  ADD COLUMN "sha256" TEXT,
  ADD COLUMN "uploaded_at" TIMESTAMPTZ(6);

ALTER TABLE "verification_documents"
  ADD CONSTRAINT "verification_documents_size_bytes_check" CHECK ("size_bytes" IS NULL OR "size_bytes" > 0);
