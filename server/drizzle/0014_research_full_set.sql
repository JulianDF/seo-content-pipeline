ALTER TABLE "playbook_proposals" ADD COLUMN "run_report" jsonb;--> statement-breakpoint
ALTER TABLE "playbook_versions" ADD COLUMN "change_summary" jsonb;--> statement-breakpoint
DELETE FROM "settings" WHERE "key" = 'research_questions';
