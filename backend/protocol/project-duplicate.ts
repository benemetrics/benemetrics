/** A queued copy of a duplicated project's apps (the `project.duplicate` job). */
export interface ProjectDuplicate {
  sourceId: string;
  projectId: string;
}
