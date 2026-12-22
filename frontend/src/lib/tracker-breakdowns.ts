import type { Platform } from "shared/origin";

export type TagBreakdown = {
  title: string;
  column: string;
  rows: { value: string; events: number; users: number }[];
};

export const BREAKDOWNS: Record<Platform, { key: string; title: string; column: string }[]> = {
  frontend: [
    { key: "browser", title: "Top browsers", column: "Browser" },
    { key: "os", title: "Top operating systems", column: "OS" },
  ],
  mobile: [
    { key: "device", title: "Top devices", column: "Device" },
    { key: "os", title: "Top OS versions", column: "OS version" },
  ],
  backend: [
    { key: "server_name", title: "Top servers", column: "Server" },
    { key: "runtime", title: "Top runtimes", column: "Runtime" },
  ],
  service: [],
  ai: [],
};
