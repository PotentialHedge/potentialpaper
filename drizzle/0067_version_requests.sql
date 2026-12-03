CREATE TABLE "version_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"duplicate_id" uuid NOT NULL,
	"survivor_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"identifier" text NOT NULL,
	"probability" real,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "version_requests_status_check" CHECK (status in ('pending', 'merged', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "version_requests" ADD CONSTRAINT "version_requests_duplicate_id_papers_id_fk" FOREIGN KEY ("duplicate_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "version_requests" ADD CONSTRAINT "version_requests_survivor_id_papers_id_fk" FOREIGN KEY ("survivor_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "version_requests" ADD CONSTRAINT "version_requests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "version_requests" ADD CONSTRAINT "version_requests_decided_by_accounts_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "version_requests_pending_key" ON "version_requests" USING btree ("duplicate_id","survivor_id") WHERE "version_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "version_requests_status_idx" ON "version_requests" USING btree ("status");--> statement-breakpoint
-- Claims read every version's PDF (server/claims.ts, `versions @> [{pdf: {url}}]`), not only the newest.
CREATE INDEX "page_current_versions_idx" ON "page_current" USING gin ("versions" jsonb_path_ops);
