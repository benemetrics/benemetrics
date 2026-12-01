UPDATE "projects" SET "description" = '' WHERE "description" IS NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "description" SET NOT NULL;