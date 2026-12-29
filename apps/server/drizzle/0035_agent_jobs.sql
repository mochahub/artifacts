ALTER TYPE "public"."delivery_kind" ADD VALUE 'delegate';--> statement-breakpoint
ALTER TYPE "public"."delivery_kind" ADD VALUE 'source';--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "runs_jobs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "job" jsonb;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "outcome" text;