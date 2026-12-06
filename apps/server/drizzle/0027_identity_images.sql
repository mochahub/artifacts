ALTER TABLE "guests" ADD COLUMN "picture_version" uuid;--> statement-breakpoint
ALTER TABLE "org" ADD COLUMN "logo_version" uuid;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "picture_version" uuid;--> statement-breakpoint
CREATE INDEX "guests_picture_version_idx" ON "guests" USING btree ("picture_version") WHERE "guests"."picture_version" is not null;--> statement-breakpoint
CREATE INDEX "people_picture_version_idx" ON "people" USING btree ("picture_version") WHERE "people"."picture_version" is not null;