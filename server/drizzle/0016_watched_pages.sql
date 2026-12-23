CREATE TABLE "watched_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"text" text,
	"text_hash" text,
	"seen_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_changed_at" timestamp with time zone,
	"last_error" text,
	"failed_runs" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watched_pages_site_url_uq" UNIQUE("site_id","url")
);
--> statement-breakpoint
ALTER TABLE "watched_pages" ADD CONSTRAINT "watched_pages_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Research watches a list of pages now. The settings of the web-search research are gone.
DELETE FROM "settings" WHERE "key" IN ('research_brief', 'research_budget', 'playbook_research_apply', 'research_primary_hosts');--> statement-breakpoint
-- Research no longer applies changes itself, so nothing raises "playbook_updated".
UPDATE "settings" SET "value" = "value" || jsonb_build_object(
	'email_kinds', ("value" -> 'email_kinds') - 'playbook_updated',
	'webhook_kinds', ("value" -> 'webhook_kinds') - 'playbook_updated')
WHERE "key" = 'notification_settings'
	AND jsonb_typeof("value" -> 'email_kinds') = 'array' AND jsonb_typeof("value" -> 'webhook_kinds') = 'array';--> statement-breakpoint
-- An empty list means every kind, so a webhook that only wanted this kind gets proposals instead.
UPDATE "connections" SET "config" = jsonb_set("config", '{events}',
	CASE WHEN "config" -> 'events' = '["playbook_updated"]'::jsonb THEN '["playbook_proposal_pending"]'::jsonb
	ELSE ("config" -> 'events') - 'playbook_updated' END)
WHERE "config" -> 'events' ? 'playbook_updated';
