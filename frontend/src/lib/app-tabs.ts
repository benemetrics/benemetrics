import type { Platform } from "shared/apps";

export const appTabs = [
  { to: "/projects/$projectId/apps/$appId", label: "Issues", exact: true },
  { to: "/projects/$projectId/apps/$appId/releases", label: "Releases", sdk: true },
  { to: "/projects/$projectId/apps/$appId/events", label: "Events" },
  { to: "/projects/$projectId/apps/$appId/performance", label: "Performance" },
  { to: "/projects/$projectId/apps/$appId/alerts", label: "Alerts" },
  { to: "/projects/$projectId/apps/$appId/llm", label: "LLM", ai: true },
  { to: "/projects/$projectId/apps/$appId/llm-inbox", label: "LLM inbox", ai: true },
  { to: "/projects/$projectId/apps/$appId/llm-review", label: "LLM review", ai: true },
  { to: "/projects/$projectId/apps/$appId/llm-setup", label: "LLM setup", ai: true },
  { to: "/projects/$projectId/apps/$appId/log-setup", label: "Log setup", service: true },
  {
    to: "/projects/$projectId/apps/$appId/metrics-setup",
    label: "Metrics setup",
    service: true,
  },
  { to: "/projects/$projectId/apps/$appId/api", label: "API", admin: true },
  { to: "/projects/$projectId/apps/$appId/ai", label: "AI", admin: true },
  { to: "/projects/$projectId/apps/$appId/settings", label: "Settings", admin: true },
] as const;

export const visibleAppTabs = ({ platform }: { platform: Platform }, isAdmin: boolean) =>
  appTabs.filter((t) =>
    "ai" in t
      ? platform === "ai"
      : "admin" in t
        ? isAdmin
        : "service" in t
          ? platform === "service"
          : "sdk" in t
            ? platform !== "service"
            : true,
  );

export const dsnLabel = ({ platform }: { platform: Platform }) =>
  platform === "service" ? "service key" : "DSN";
