export interface IssueFilter {
  statuses?: string[];
  excludedStatuses?: string[];
  levels?: string[];
  excludedLevels?: string[];
  environments?: string[];
  excludedEnvironments?: string[];
  users?: string[];
  excludedUsers?: string[];
  releases?: string[];
  excludedReleases?: string[];
  tags?: string[];
  excludedTags?: string[];
  types?: string[];
  excludedTypes?: string[];
  text?: string[];
  excludedText?: string[];
  after?: string;
  until?: string;
  timesSeenMin?: number;
  timesSeenMax?: number;
}
