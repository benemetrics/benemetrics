import { useLocation } from "react-router-dom";

export function useKnown<T extends { id: string }>(id: string | undefined): T | null {
  const state = useLocation().state as T | null;
  return state?.id === id ? state : null;
}
