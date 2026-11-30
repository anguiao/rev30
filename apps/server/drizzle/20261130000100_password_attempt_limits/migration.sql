ALTER TABLE "auth_login_attempt_buckets" RENAME TO "auth_password_attempt_buckets";
--> statement-breakpoint
ALTER TABLE "auth_password_attempt_buckets" RENAME COLUMN "username" TO "identifier";
--> statement-breakpoint
ALTER TABLE "auth_password_attempt_buckets" ADD COLUMN "operation" text DEFAULT 'login' NOT NULL;
--> statement-breakpoint
ALTER TABLE "auth_password_attempt_buckets" ALTER COLUMN "operation" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "auth_password_attempt_buckets"
  DROP CONSTRAINT "auth_login_attempt_buckets_pkey",
  ADD CONSTRAINT "auth_password_attempt_buckets_operation_identifier_pk" PRIMARY KEY ("operation", "identifier");
--> statement-breakpoint
ALTER INDEX "auth_login_attempt_buckets_locked_until_idx" RENAME TO "auth_password_attempt_buckets_locked_until_idx";
--> statement-breakpoint
ALTER INDEX "auth_login_attempt_buckets_window_started_at_idx" RENAME TO "auth_password_attempt_buckets_window_started_at_idx";
