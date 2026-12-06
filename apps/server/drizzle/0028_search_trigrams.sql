CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- array_to_string is polymorphic. Flattening text[] uses only its immutable text output.
CREATE OR REPLACE FUNCTION artifact_search_tags(text[]) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT array_to_string($1, ', ') $$;--> statement-breakpoint
CREATE INDEX "artifacts_title_trgm_idx" ON "artifacts" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "artifacts_slug_trgm_idx" ON "artifacts" USING gin ("slug" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "frames_title_trgm_idx" ON "frames" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "pages_title_trgm_idx" ON "pages" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "versions_summary_trgm_idx" ON "versions" USING gin ("summary" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "versions_tags_trgm_idx" ON "versions" USING gin (artifact_search_tags("tags") gin_trgm_ops);
