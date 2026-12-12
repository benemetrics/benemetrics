/** A queued app delete (the `app.delete` job): its issues and source maps. */
export interface AppDelete {
  appId: string;
  projectId?: string;
}
