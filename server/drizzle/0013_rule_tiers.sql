ALTER TABLE "playbook_rules" ADD COLUMN "tier" text DEFAULT 'should' NOT NULL;--> statement-breakpoint
UPDATE "settings" SET "value" = jsonb_set("value", '{editor_rounds}', to_jsonb(LEAST(("value"->>'editor_rounds')::numeric, 2)::int)) WHERE "key" = 'writer_settings' AND jsonb_typeof("value"->'editor_rounds') = 'number' AND ("value"->>'editor_rounds')::numeric > 2;
