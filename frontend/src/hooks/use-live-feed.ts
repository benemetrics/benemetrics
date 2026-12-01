import { useEffect, useRef, useState } from "react";
import { getToken } from "@/lib/api";
import { subscribeLiveFeed, type LiveEventItem, type LiveIssueUpdate } from "@/lib/live-events";

/**
 * Opens the app's NATS WebSocket live feed and keeps the latest callbacks in
 * refs so a render does not tear down and rebuild the connection.
 */
export function useAppLiveFeed({
  projectId,
  appId,
  onEvent,
  onIssues,
}: {
  projectId: string | undefined;
  appId: string | undefined;
  onEvent?: (item: LiveEventItem) => void;
  onIssues?: (update: LiveIssueUpdate) => void;
}): boolean {
  const [connected, setConnected] = useState(false);
  const eventHandler = useRef(onEvent);
  const issueHandler = useRef(onIssues);
  eventHandler.current = onEvent;
  issueHandler.current = onIssues;

  useEffect(() => {
    if (!projectId || !appId) {
      setConnected(false);
      return;
    }
    const close = subscribeLiveFeed(
      {
        projectId,
        appId,
        onStatus: (status) => setConnected(status === "connected"),
        onEvent: (item) => eventHandler.current?.(item),
        onIssues: (update) => issueHandler.current?.(update),
      },
      {
        projectId,
        appId,
        getAuthToken: () => getToken(),
      },
    );
    return () => {
      close();
      setConnected(false);
    };
  }, [projectId, appId]);

  return connected;
}
