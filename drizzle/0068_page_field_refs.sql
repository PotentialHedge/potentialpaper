ALTER TABLE "page_current" ADD COLUMN "field_refs" uuid[];--> statement-breakpoint
CREATE INDEX "page_current_field_refs_idx" ON "page_current" USING gin ("field_refs");