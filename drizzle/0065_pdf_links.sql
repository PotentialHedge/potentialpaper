CREATE TABLE "pdf_links" (
	"url" text PRIMARY KEY NOT NULL,
	"sha256" text,
	"bytes" integer,
	"fetched_at" timestamp with time zone,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pdf_links_sha256_idx" ON "pdf_links" USING btree ("sha256");--> statement-breakpoint
-- Pages find their PDF's derived data by its link now, not by a hash in the page.
CREATE INDEX "page_current_pdf_url_idx" ON "page_current" ((pdf ->> 'url')) WHERE pdf IS NOT NULL;--> statement-breakpoint
-- Every PDF a page points at today is one this site stored, with its hash: its link is known, with no fetch.
INSERT INTO "pdf_links" ("url", "sha256", "bytes", "fetched_at")
SELECT DISTINCT ON (x.url) x.url, x.sha256, x.bytes, now()
  FROM (
    SELECT c.pdf ->> 'url' AS url, c.pdf ->> 'sha256' AS sha256, (c.pdf ->> 'bytes')::bigint AS bytes, 1 AS rank
      FROM page_current c WHERE c.pdf IS NOT NULL
    UNION ALL
    SELECT v -> 'pdf' ->> 'url', v -> 'pdf' ->> 'sha256', (v -> 'pdf' ->> 'bytes')::bigint, 1
      FROM page_current c, jsonb_array_elements(c.versions) v
     WHERE jsonb_typeof(c.versions) = 'array' AND v ? 'pdf'
    UNION ALL
    SELECT d.url, d.sha256, d.bytes, 2 FROM pdf_documents d
  ) x
 WHERE x.url IS NOT NULL AND x.sha256 ~ '^[0-9a-f]{64}$' AND (x.bytes IS NULL OR x.bytes < 2147483648)
 ORDER BY x.url, x.rank
ON CONFLICT ("url") DO NOTHING;--> statement-breakpoint
-- An org's papers by the addresses on their PDFs (0038): the pages whose PDF's link leads to the document, or, until
-- the build that writes links runs, whose PDF names it by hash.
CREATE OR REPLACE FUNCTION org_members_due_pdf() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO org_members_due (paper_id)
	SELECT c.page_id FROM page_current c JOIN pdf_links l ON l.url = c.pdf ->> 'url' WHERE l.sha256 = NEW.sha256
	UNION
	SELECT page_id FROM page_current WHERE pdf ->> 'sha256' = NEW.sha256
	ON CONFLICT DO NOTHING;
	RETURN NULL;
END $$;--> statement-breakpoint
-- A link found to lead to a document that already has its addresses changes its pages' members too.
CREATE FUNCTION org_members_due_pdf_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO org_members_due (paper_id)
	SELECT c.page_id FROM page_current c WHERE c.pdf ->> 'url' = NEW.url
	ON CONFLICT DO NOTHING;
	RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER pdf_links_org_members_insert AFTER INSERT ON pdf_links FOR EACH ROW
	WHEN (NEW.sha256 IS NOT NULL) EXECUTE FUNCTION org_members_due_pdf_link();--> statement-breakpoint
CREATE TRIGGER pdf_links_org_members_update AFTER UPDATE OF sha256 ON pdf_links FOR EACH ROW
	WHEN (OLD.sha256 IS DISTINCT FROM NEW.sha256) EXECUTE FUNCTION org_members_due_pdf_link();
