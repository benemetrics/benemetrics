import { useLocation } from "react-router-dom";

/** The row a list passed along when it linked here, if it is this page's. */
export function useKnown<T extends { id: string }>(id: string | undefined): T | null {
  const state = useLocation().state as T | null;
  return state?.id === id ? state : null;
}
