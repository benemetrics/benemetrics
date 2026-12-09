/** A queued app delete (benemetrics.apps.delete). */
export interface AppDelete {
  projectId: string;
  appId: string;
  /** Also queue the purge of the app's stored data. */
  purge: boolean;
}
