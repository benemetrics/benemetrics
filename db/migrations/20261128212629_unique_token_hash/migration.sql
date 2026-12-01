DROP INDEX "source_map_tokens_token_hash_index";--> statement-breakpoint
ALTER TABLE "source_map_tokens" ADD CONSTRAINT "source_map_tokens_token_hash_unique" UNIQUE("token_hash");