/** A queued purge of a deleted app's stored data, due at `purgeAfter`. */
export interface AppPurge {
  projectId: string;
  appId: string;
  purgeAfter: string;
}
