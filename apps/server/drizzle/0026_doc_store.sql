CREATE TYPE "public"."artifact_type" AS ENUM('docs', 'slides', 'sheets', 'design', 'data', 'whiteboard');--> statement-breakpoint
CREATE TYPE "public"."delivery_kind" AS ENUM('comments', 'start');--> statement-breakpoint
CREATE TYPE "public"."delivery_status" AS ENUM('held', 'pending', 'routing', 'asking', 'sent', 'waiting', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "connectors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"token_id" uuid,
	"environment_id" text NOT NULL,
	"label" text NOT NULL,
	"platform" text NOT NULL,
	"version" text NOT NULL,
	"projects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"threads" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "connectors_org_environment_unique" UNIQUE("org_id","environment_id")
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	"kind" "delivery_kind" NOT NULL,
	"status" "delivery_status" NOT NULL,
	"target" jsonb,
	"connector_id" uuid,
	"thread_ns" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"comment_count" integer DEFAULT 0 NOT NULL,
	"payload" jsonb,
	"requested_by" uuid,
	"ready_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"result" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "type" "artifact_type";--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "home" jsonb;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "properties" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "token_enc" text;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "primary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "origin" jsonb;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_token_id_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_requested_by_people_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_parent_id_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_created_by_people_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deliveries_ready_idx" ON "deliveries" USING btree ("status","ready_at");--> statement-breakpoint
CREATE INDEX "deliveries_artifact_idx" ON "deliveries" USING btree ("artifact_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_one_open_per_artifact" ON "deliveries" USING btree ("artifact_id","status") WHERE "deliveries"."kind" = 'comments' and "deliveries"."status" in ('pending', 'held');--> statement-breakpoint
CREATE INDEX "folders_project_idx" ON "folders" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "share_links_one_primary" ON "share_links" USING btree ("artifact_id") WHERE "share_links"."primary" and "share_links"."revoked_at" is null;--> statement-breakpoint
-- The one-time migration (16): every existing artifact gets the type its latest version's pages imply.
-- No versions are made and nobody is notified. A plain page (prototypes only) stays untyped.
UPDATE "artifacts" a SET "type" = (
  CASE
    WHEN EXISTS (SELECT 1 FROM "board_versions" bv JOIN "versions" v ON v."id" = bv."version_id"
                 WHERE v."artifact_id" = a."id" AND v."n" = a."latest_version") THEN 'whiteboard'
    WHEN EXISTS (SELECT 1 FROM "pages" p JOIN "versions" v ON v."id" = p."version_id"
                 WHERE v."artifact_id" = a."id" AND v."n" = a."latest_version" AND p."kind" = 'deck') THEN 'slides'
    WHEN EXISTS (SELECT 1 FROM "pages" p JOIN "versions" v ON v."id" = p."version_id"
                 WHERE v."artifact_id" = a."id" AND v."n" = a."latest_version" AND p."kind" = 'article') THEN 'docs'
    WHEN EXISTS (SELECT 1 FROM "pages" p JOIN "versions" v ON v."id" = p."version_id"
                 WHERE v."artifact_id" = a."id" AND v."n" = a."latest_version" AND p."kind" IN ('canvas', 'gallery')) THEN 'design'
    ELSE NULL
  END
)::"artifact_type"
WHERE a."type" IS NULL;
