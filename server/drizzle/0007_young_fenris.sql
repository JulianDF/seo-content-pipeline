CREATE TABLE "style_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"text" text NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "style_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"action" text NOT NULL,
	"note_id" uuid,
	"before" text,
	"after" text,
	"rationale" text DEFAULT '' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decision_reason" text,
	"job_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "editorial_report" jsonb;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN "why" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN "applies_to" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN "set_aside_when" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD COLUMN "evidence_level" text DEFAULT 'practitioner_consensus' NOT NULL;--> statement-breakpoint
ALTER TABLE "style_notes" ADD CONSTRAINT "style_notes_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_proposals" ADD CONSTRAINT "style_proposals_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_proposals" ADD CONSTRAINT "style_proposals_note_id_style_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."style_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_proposals" ADD CONSTRAINT "style_proposals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "style_notes_site_status_idx" ON "style_notes" USING btree ("site_id","status");--> statement-breakpoint
CREATE INDEX "style_proposals_site_status_idx" ON "style_proposals" USING btree ("site_id","status");