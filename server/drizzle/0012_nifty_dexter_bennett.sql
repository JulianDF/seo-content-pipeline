ALTER TABLE "llm_calls" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN "person_input" text DEFAULT '' NOT NULL;