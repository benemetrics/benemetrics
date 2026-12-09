/** A queued project delete (benemetrics.projects.delete). */
export interface ProjectDelete {
  projectId: string;
  /** Also queue each app's stored data for deletion, as for an app delete. */
  purge: boolean;
}
