ALTER TYPE "public"."delivery_kind" ADD VALUE IF NOT EXISTS 'delegate';--> statement-breakpoint
ALTER TYPE "public"."delivery_kind" ADD VALUE IF NOT EXISTS 'source';--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN IF NOT EXISTS "runs_jobs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN IF NOT EXISTS "first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "job" jsonb;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "outcome" text;