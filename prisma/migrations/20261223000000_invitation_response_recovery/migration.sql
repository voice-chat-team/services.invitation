ALTER TABLE "invitations"
    ADD COLUMN "acceptance_id" TEXT,
    ADD COLUMN "response_next_attempt_at" TIMESTAMP(3);

CREATE INDEX "invitations_response_next_attempt_at_idx"
    ON "invitations"("response_next_attempt_at");
