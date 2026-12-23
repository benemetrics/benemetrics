interface ItemHeader {
  type:
    | "event"
    | "transaction"
    | "span"
    | "session"
    | "sessions"
    | "profile"
    | "replay_event"
    | "replay_recording"
    | "attachment"
    | "check_in"
    | "feedback"
    | "user_feedback";
  content_type: string;
  length?: number;
  filename?: string;
}

export type { ItemHeader };
