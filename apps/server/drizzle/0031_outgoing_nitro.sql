CREATE INDEX "activity_artifact_created_idx" ON "activity" USING btree ("artifact_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "activity_project_created_idx" ON "activity" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "artifact_access_person_idx" ON "artifact_access" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "comments_thread_idx" ON "comments" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "decisions_artifact_idx" ON "decisions" USING btree ("artifact_id");