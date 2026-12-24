ALTER TABLE "threads" ADD COLUMN IF NOT EXISTS "moved_from_versions" integer[] DEFAULT '{}'::int[] NOT NULL;--> statement-breakpoint
-- Threads moved before this column existed recorded only their last removed version. The opening comment
-- still says which version a thread was made on, so those two are listed. Versions it may have sat on in
-- between were never recorded and stay unlisted: nothing is erased on a guess.
UPDATE "threads" AS t
SET "moved_from_versions" = ARRAY(
  SELECT DISTINCT origin.n
  FROM unnest(ARRAY[
    least((SELECT min(c."version") FROM "comments" AS c WHERE c."thread_id" = t."id"), t."moved_from_version"),
    t."moved_from_version"
  ]) AS origin(n)
  WHERE origin.n IS NOT NULL
  ORDER BY origin.n
)
WHERE t."moved_from_version" IS NOT NULL AND t."moved_from_versions" = '{}'::int[];--> statement-breakpoint
-- A moved thread listed on a version already purged loses its words and crop now, as that purge
-- would have done. Version numbers have no gaps, so a listed version with no row was purged. The sweep
-- deletes crops no thread points at.
UPDATE "threads" AS t
SET
  "crop_key" = NULL,
  "anchor" = CASE t."anchor"->>'type'
    WHEN 'text' THEN jsonb_build_object('type', 'block', 'blockKey', t."anchor"->'blockKey')
    WHEN 'dom' THEN t."anchor" - 'quote'
    ELSE t."anchor"
  END
WHERE EXISTS (
  SELECT 1
  FROM unnest(t."moved_from_versions") AS origin(n)
  WHERE NOT EXISTS (SELECT 1 FROM "versions" AS v WHERE v."artifact_id" = t."artifact_id" AND v."n" = origin.n)
);
