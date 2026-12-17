const authEnv: Record<string, string | undefined> = {};
if (typeof document !== "undefined") {
  for (const element of document.querySelectorAll<HTMLMetaElement>('meta[data-oidc]')) {
    authEnv[element.name] = element.content;
  }
}
export default authEnv;
