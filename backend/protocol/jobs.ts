import type { AppDelete } from "./app-delete";
import type { AppPurge } from "./app-purge";
import type { IssueSuggest } from "./issue-suggest";
import type { ProjectDelete } from "./project-delete";
import type { ProjectDuplicate } from "./project-duplicate";

/** Each background job's name and payload (see backend/jobs). */
export type JobPayloads = {
  "project.duplicate": ProjectDuplicate;
  "project.delete": ProjectDelete;
  "app.delete": AppDelete;
  "app.purge": AppPurge;
  "issue.suggest": IssueSuggest;
};

export type JobName = keyof JobPayloads;
