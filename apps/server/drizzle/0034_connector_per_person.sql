-- A machine's environment id is unique per person, so others' connectors never block a person's own.
-- The new key is wider than the old one, so existing rows already satisfy it.
ALTER TABLE "connectors" DROP CONSTRAINT IF EXISTS "connectors_org_environment_unique";--> statement-breakpoint
ALTER TABLE "connectors" DROP CONSTRAINT IF EXISTS "connectors_org_person_environment_unique";--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_org_person_environment_unique" UNIQUE("org_id","person_id","environment_id");
