/** A queued project delete (benemetrics.projects.delete). */
export interface ProjectDelete {
  projectId: string;
  /** Also queue the purge of the project's stored data. */
  purge: boolean;
}
