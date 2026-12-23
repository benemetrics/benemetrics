import { api } from "./lib";

interface App {
  id: string;
  publicKey: string;
}

export async function seed(name: string, apps: Record<string, "frontend" | "backend" | "service">, allowedOrigins: string[] = []) {
  const project = await api<{ id: string }>("POST", "/projects", { name });
  const created: Record<string, App & { projectId: string }> = {};
  for (const [appName, platform] of Object.entries(apps)) {
    const app = await api<App>("POST", `/projects/${project.id}/apps`, { name: appName, platform });
    if (platform === "frontend") await api("PATCH", `/apps/${app.id}`, { name: appName, allowedOrigins });
    created[appName] = { ...app, projectId: project.id };
  }
  return created;
}
