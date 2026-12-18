-- Older deployments could recreate this uniqueness on a later migration run.
ALTER TABLE "consent_records" DROP CONSTRAINT IF EXISTS "consent_records_link_unique";--> statement-breakpoint
DROP INDEX IF EXISTS "consent_records_link_unique";
