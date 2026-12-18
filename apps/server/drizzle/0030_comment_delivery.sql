ALTER TABLE "deliveries" ADD COLUMN "hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "comment_send_minutes" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "comment_hold" boolean DEFAULT false NOT NULL;