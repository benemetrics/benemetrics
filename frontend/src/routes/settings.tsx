import { Navigate, Outlet } from "react-router-dom";
import { Link } from "@/components/app-link";
import { Crumbs } from "@/components/ui-kit";
import { useCurrentUser } from "@/lib/oidc";

export default function SettingsLayout() {
  const user = useCurrentUser();
  if (user.isAuthenticated && !user.isAdmin) return <Navigate to="/" replace />;
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Crumbs items={[{ label: "settings" }]} />
      <h1 className="text-2xl font-semibold">Settings</h1>
      <nav className="flex gap-1 overflow-x-auto border-b font-mono text-sm">
        <Link
          to="/settings/permissions"
          className="-mb-px shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground"
          activeProps={{ className: "!border-primary !text-foreground" }}
        >
          Permissions
        </Link>
        <Link
          to="/settings/retention"
          className="-mb-px shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground"
          activeProps={{ className: "!border-primary !text-foreground" }}
        >
          Events retention
        </Link>
        <Link
          to="/settings/jobs"
          className="-mb-px shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground"
          activeProps={{ className: "!border-primary !text-foreground" }}
        >
          Jobs
        </Link>
        <Link
          to="/settings/integrations"
          className="-mb-px shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground"
          activeProps={{ className: "!border-primary !text-foreground" }}
        >
          Integrations
        </Link>
      </nav>
      <Outlet />
    </div>
  );
}
