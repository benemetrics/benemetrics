/** A deleted app's stored data to purge, or a whole project's without `appId`. */
export interface AppPurge {
  projectId: string;
  appId?: string;
  purgeAfter: string;
}
