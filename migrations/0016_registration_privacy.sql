CREATE TABLE "registration_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "administrative_identifiers_hash_idx";--> statement-breakpoint
CREATE INDEX "registration_codes_expires_at_idx" ON "registration_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "administrative_identifiers_hash_idx" ON "administrative_identifiers" USING btree ("value_hash");