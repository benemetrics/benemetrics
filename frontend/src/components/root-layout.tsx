import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Bug, LogOut, Moon, Settings, Sun } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { NotificationBell } from "@/components/notifications";
import { Link } from "@/components/app-link";
import { useCurrentUser, signOut } from "@/lib/oidc";

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
}

export function RootLayout() {
  const { pathname } = useLocation();
  const user = useCurrentUser();
  const label = user.name ?? user.email;
  const initials = (label ?? "?")
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.scrollTo(0, 0);
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <>
      <header className="sticky top-0 z-20 border-b bg-background/85 backdrop-blur">
        <div className="grid h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 sm:flex sm:justify-between lg:px-8">
          <Link to="/" className="flex items-center gap-2 font-mono text-sm font-bold">
            <Bug className="h-4 w-4 text-primary" />
            benemetrics<span className="blink text-primary">_</span>
          </Link>
          <div className="flex items-center gap-3 font-mono text-xs text-muted-foreground">
            {label && <span className="hidden md:inline">{label}</span>}
            {user.isAdmin && (
              <Link
                to="/settings/permissions"
                aria-label="Settings"
                title="Settings"
                className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted hover:text-foreground"
              >
                <Settings className="h-4 w-4" />
              </Link>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle dark mode"
              title="Toggle dark mode"
              className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted hover:text-foreground"
            >
              <Moon className="h-4 w-4 dark:hidden" />
              <Sun className="hidden h-4 w-4 dark:block" />
            </button>
            <NotificationBell />
            <div
              ref={menu}
              className="group flex h-7 items-center overflow-hidden rounded-full bg-accent text-accent-foreground"
            >
              <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-label={label ?? "Account"}
                aria-expanded={open}
                className="flex h-7 w-7 shrink-0 items-center justify-center"
              >
                {initials}
              </button>
              <button
                type="button"
                onClick={signOut}
                title={label ? `Sign out ${label}` : "Sign out"}
                aria-label="Sign out"
                className={`flex h-7 shrink-0 items-center justify-center overflow-hidden transition-[width] duration-200 hover:bg-destructive hover:text-destructive-foreground focus-visible:w-7 group-hover:w-7 ${open ? "w-7" : "w-0"}`}
              >
                <LogOut className="h-4 w-4 shrink-0" />
              </button>
            </div>
          </div>
        </div>
      </header>
      <main className="min-w-0 px-4 py-6 lg:px-8">
        <Outlet />
      </main>
      <Toaster position="bottom-right" />
    </>
  );
}
