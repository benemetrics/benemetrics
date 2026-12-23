import { type StackName, api } from "./lib";

interface App {
  id: string;
  publicKey: string;
}
const platforms = ["frontend", "backend", "service"] as const;

export async function seed(stack: StackName, name: string, apps: Record<string, (typeof platforms)[number]>, allowedOrigins: string[] = []) {
  const project = await api<{ id: string }>(stack, "POST", "/projects", { name });
  const created: Record<string, App & { projectId: string }> = {};
  for (const [appName, platform] of Object.entries(apps)) {
    const app = await api<App>(stack, "POST", `/projects/${project.id}/apps`, { name: appName, platform });
    if (platform === "frontend") await api(stack, "PATCH", `/apps/${app.id}`, { name: appName, allowedOrigins });
    created[appName] = { ...app, projectId: project.id };
  }
  return created;
}
