-- Bring forward the legacy foundation before creating dependent plans.
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student';--> statement-breakpoint
-- Bring the legacy goals and hydration columns into the journal.
ALTER TABLE users ADD COLUMN IF NOT EXISTS target_weight_kg DOUBLE PRECISION;--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS hydration_goal_ml DOUBLE PRECISION;--> statement-breakpoint
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS water_ml DOUBLE PRECISION;--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMPTZ;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS professional_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  registration_type TEXT NOT NULL,
  registration_number TEXT NOT NULL,
  registration_region TEXT NOT NULL,
  bio TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT professional_profiles_user_unique UNIQUE (user_id),
  CONSTRAINT professional_profiles_registration_unique UNIQUE (registration_type, registration_number, registration_region)
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS professional_student_links (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending',
  purpose TEXT NOT NULL,
  consent_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT professional_student_links_pair_unique UNIQUE (professional_id, student_id)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_student_links_professional_idx ON professional_student_links(professional_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_student_links_student_idx ON professional_student_links(student_id);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS consent_records (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES professional_student_links(id) ON DELETE CASCADE,
  subject_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested',
  granted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT consent_records_link_unique UNIQUE (link_id)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS consent_records_subject_idx ON consent_records(subject_user_id);--> statement-breakpoint
-- Keep the legacy index name for databases with a partial foundation schema.
CREATE UNIQUE INDEX IF NOT EXISTS consent_records_link_unique ON consent_records(link_id);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS administrative_identifiers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identifier_type TEXT NOT NULL,
  value_hash TEXT NOT NULL,
  last_four TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT administrative_identifiers_user_type_unique UNIQUE (user_id, identifier_type)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS administrative_identifiers_hash_idx ON administrative_identifiers(value_hash);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  subject_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs(actor_user_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_logs_subject_idx ON audit_logs(subject_user_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx ON audit_logs(entity_type, entity_id);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS professional_nutrition_plans (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link_id TEXT NOT NULL REFERENCES professional_student_links(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  objective TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_nutrition_plans_professional_idx ON professional_nutrition_plans(professional_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_nutrition_plans_student_idx ON professional_nutrition_plans(student_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_nutrition_plans_link_idx ON professional_nutrition_plans(link_id);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS professional_nutrition_plan_versions (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES professional_nutrition_plans(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  meals_json TEXT NOT NULL,
  total_calories DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_protein DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_carbs DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_fat DOUBLE PRECISION NOT NULL DEFAULT 0,
  change_summary TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  CONSTRAINT professional_nutrition_plan_versions_unique UNIQUE (plan_id, version)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS professional_nutrition_plan_versions_plan_idx ON professional_nutrition_plan_versions(plan_id);
