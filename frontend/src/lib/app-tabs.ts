import { isServiceApp } from "@/lib/data";

export const appTabs = [
  { to: "/projects/$projectId/apps/$appId", label: "Issues", exact: true },
  { to: "/projects/$projectId/apps/$appId/releases", label: "Releases", sdk: true },
  { to: "/projects/$projectId/apps/$appId/events", label: "Events" },
  { to: "/projects/$projectId/apps/$appId/performance", label: "Performance" },
  { to: "/projects/$projectId/apps/$appId/alerts", label: "Alerts" },
  { to: "/projects/$projectId/apps/$appId/log-setup", label: "Log setup", service: true },
  {
    to: "/projects/$projectId/apps/$appId/metrics-setup",
    label: "Metrics setup",
    service: true,
  },
] as const;

export const visibleAppTabs = (app: { platform: string }) =>
  appTabs.filter((t) =>
    "service" in t ? isServiceApp(app) : "sdk" in t ? !isServiceApp(app) : true,
  );

export const dsnLabel = (app: { platform: string }) =>
  isServiceApp(app) ? "Log ingest URL" : "DSN";
