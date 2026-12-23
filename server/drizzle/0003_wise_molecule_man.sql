ALTER TABLE "article_comments" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "edited_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "proposal_article_id" uuid;--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "proposal_section_key" text;--> statement-breakpoint
ALTER TABLE "suggestions" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "suggestions" ADD COLUMN "instruction" text;--> statement-breakpoint
ALTER TABLE "wp_posts" ADD COLUMN "content_html" text;--> statement-breakpoint
CREATE UNIQUE INDEX "suggestions_job_section_uq" ON "suggestions" USING btree ("job_id","section_key");--> statement-breakpoint
UPDATE "images" SET
  "edited_fields" = COALESCE((SELECT jsonb_agg(substr(t, 9)) FROM jsonb_array_elements_text("tags") AS t WHERE t LIKE '@edited:%'), '[]'::jsonb),
  "tags" = COALESCE((SELECT jsonb_agg(t) FROM jsonb_array_elements_text("tags") AS t WHERE t NOT LIKE '@edited:%'), '[]'::jsonb)
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text("tags") AS t WHERE t LIKE '@edited:%');--> statement-breakpoint
UPDATE "suggestions" SET "instruction" = e."data"->>'instruction'
FROM "events" e
WHERE e."type" = 'suggestion.created' AND e."subject_id" = "suggestions"."id" AND "suggestions"."instruction" IS NULL;
