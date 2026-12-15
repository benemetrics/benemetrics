import { Link } from "@/components/app-link";

export function NotFoundPage() {
  return (
    <div className="flex min-h-[70vh] items-center justify-center px-4">
      <title>Not found — benemetrics</title>
      <div className="max-w-md text-center font-mono">
        <h1 className="text-6xl font-bold text-primary">404</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          No route matched. The page doesn't exist.
        </p>
        <Link
          to="/"
          className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
        >
          cd ~
        </Link>
      </div>
    </div>
  );
}
