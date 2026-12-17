export const ISSUE_STATUSES = ["unresolved", "resolved", "ignored"] as const;

export type IssueStatus = (typeof ISSUE_STATUSES)[number];
