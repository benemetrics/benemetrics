import { forwardRef, type ComponentProps, type FocusEvent, type MouseEvent, type TouchEvent } from "react";
import {
  Link as RouterLink,
  NavLink,
  useNavigate as useRouterNavigate,
  useParams as useRouterParams,
} from "react-router-dom";
import { preload } from "@/lib/preload";
import { cn } from "@/lib/utils";

type Params = Record<string, string | number | undefined>;
type SearchValue = string | number | boolean | null | undefined;
type Search = Record<string, SearchValue>;

export function buildHref(to: string, params?: Params, search?: Search): string {
  let path = to;
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      path = path.replaceAll(`$${key}`, encodeURIComponent(String(value ?? "")));
    }
  }
  if (search) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) {
      if (value !== undefined && value !== null && value !== "") {
        query.set(key, String(value));
      }
    }
    const qs = query.toString();
    if (qs) path += `?${qs}`;
  }
  return path;
}

type LinkProps = Omit<ComponentProps<typeof RouterLink>, "to"> & {
  to: string;
  params?: Params;
  search?: Search;
  activeProps?: { className?: string };
  activeOptions?: { exact?: boolean };
};

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { to, params, search, activeProps, activeOptions, className, onMouseEnter, onFocus, onTouchStart, ...rest },
  ref,
) {
  const href = buildHref(to, params, search);
  const warm = {
    onMouseEnter: (event: MouseEvent<HTMLAnchorElement>) => {
      preload(href);
      onMouseEnter?.(event);
    },
    onFocus: (event: FocusEvent<HTMLAnchorElement>) => {
      preload(href);
      onFocus?.(event);
    },
    onTouchStart: (event: TouchEvent<HTMLAnchorElement>) => {
      preload(href);
      onTouchStart?.(event);
    },
  };
  if (activeProps || activeOptions) {
    return (
      <NavLink
        ref={ref}
        to={href}
        end={activeOptions?.exact ?? false}
        className={({ isActive }) => cn(className, isActive ? activeProps?.className : undefined)}
        {...warm}
        {...(rest as Omit<ComponentProps<typeof NavLink>, "to">)}
      />
    );
  }
  return <RouterLink ref={ref} to={href} className={className} {...warm} {...rest} />;
});

type NavigateTarget = string | { to: string; params?: Params; search?: Search; replace?: boolean };

export function useNavigate() {
  const navigate = useRouterNavigate();
  return (target: NavigateTarget) => {
    if (typeof target === "string") {
      navigate(target);
      return;
    }
    navigate(buildHref(target.to, target.params, target.search), {
      replace: target.replace ?? false,
    });
  };
}

export interface RouteParams {
  projectId: string;
  appId: string;
  issueId: string;
  [key: string]: string | undefined;
}

export function useParams<T extends Record<string, string | undefined> = RouteParams>(): T {
  return useRouterParams() as T;
}
