CREATE TABLE "ai_connection" (
	"id" boolean PRIMARY KEY DEFAULT true,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"api_key" text,
	CONSTRAINT "ai_connection_single" CHECK ("id")
);
