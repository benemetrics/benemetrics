-- Custom SQL migration file, put your code below! --
-- Wakes the job workers (backend/jobs) on every insert. A notification is
-- sent at commit, so a rolled back job wakes no one.
CREATE FUNCTION "jobs_notify"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('jobs', '');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "jobs_notify" AFTER INSERT ON "jobs"
  FOR EACH STATEMENT EXECUTE FUNCTION "jobs_notify"();
