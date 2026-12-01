export type NumberOperator = ">" | ">=" | "<" | "<=" | "=";

export type IssueQueryTerm =
  | {
      kind: "status";
      value: "unresolved" | "resolved" | "ignored";
      negated: boolean;
    }
  | { kind: "level"; value: string; negated: boolean }
  | { kind: "environment"; value: string; negated: boolean }
  | { kind: "eventType"; value: "error" | "message"; negated: boolean }
  | { kind: "release"; value: string; negated: boolean }
  | {
      kind: "timesSeen";
      operator: NumberOperator;
      value: number;
      negated: boolean;
    }
  | { kind: "user"; value: string; negated: boolean }
  | { kind: "tag"; key: string; value: string; negated: boolean }
  | { kind: "text"; value: string; negated: boolean };

const RESERVED = new Set(["assigned", "bookmarked", "has", "url"]);

const STATUSES = new Set(["unresolved", "resolved", "ignored"]);
const LEVELS = new Set(["fatal", "error", "warning", "info", "debug"]);
const EVENT_TYPES = new Set(["error", "message"]);

function fail(reason: string, term: string): never {
  throw new Error(`Invalid issue query: ${reason} (${term})`);
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of input) {
    if (char === '"') {
      quoted = !quoted;
      current += char;
      continue;
    }
    if (!quoted && /\s/.test(char)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (quoted) fail("unterminated quote", input.trim());
  if (current) tokens.push(current);
  return tokens;
}

function readAtom(raw: string, term: string): { value: string; quoted: boolean } {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) fail("unterminated quote", term);
    return { value: raw.slice(1, -1), quoted: true };
  }
  if (raw.endsWith('"')) fail("unterminated quote", term);
  return { value: raw, quoted: false };
}

function firstUnquotedColon(raw: string): number {
  let quoted = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === ":") return index;
  }
  return -1;
}

type TermParser = (rawValue: string, term: string) => IssueQueryTerm;

function enumTerm(
  kind: "status" | "level" | "eventType",
  values: ReadonlySet<string>,
  label: string,
): TermParser {
  return (rawValue, term) => {
    const { value } = readAtom(rawValue, term);
    const normalized = value.toLowerCase();
    if (!values.has(normalized)) fail(`unknown ${label}`, term);
    return { kind, value: normalized, negated: false } as IssueQueryTerm;
  };
}

function textTerm(kind: "environment" | "release" | "user"): TermParser {
  return (rawValue, term) => {
    const { value } = readAtom(rawValue, term);
    if (!value) fail("empty value", term);
    return { kind, value, negated: false };
  };
}

function numberTerm(rawValue: string, term: string): IssueQueryTerm {
  const operator = [">=", "<=", ">", "<", "="].find((op) => rawValue.startsWith(op));
  const { value } = readAtom(rawValue.slice(operator?.length ?? 0), term);
  if (!/^\d+$/.test(value)) fail("malformed number", term);
  return {
    kind: "timesSeen",
    operator: (operator as NumberOperator | undefined) ?? "=",
    value: Number(value),
    negated: false,
  };
}

function tagTerm(tagKey?: string): TermParser {
  return (rawValue, term) => {
    if (tagKey) {
      const { value } = readAtom(rawValue, term);
      if (!value) fail("empty value", term);
      return { kind: "tag", key: tagKey, value, negated: false };
    }

    // The whole tag may be quoted (`tag:"tier:gold status"`) or only its
    // value may be (`tag:tier:"gold status"`).
    if (rawValue.startsWith('"')) {
      const { value } = readAtom(rawValue, term);
      const separator = value.indexOf(":");
      if (separator <= 0 || separator === value.length - 1) {
        fail("a tag is <key>:<value>", term);
      }
      return {
        kind: "tag",
        key: value.slice(0, separator),
        value: value.slice(separator + 1),
        negated: false,
      };
    }

    const separator = firstUnquotedColon(rawValue);
    if (separator <= 0 || separator === rawValue.length - 1) {
      fail("a tag is <key>:<value>", term);
    }
    const { value } = readAtom(rawValue.slice(separator + 1), term);
    if (!value) fail("empty value", term);
    return {
      kind: "tag",
      key: rawValue.slice(0, separator),
      value,
      negated: false,
    };
  };
}

const KEY_SPECS: Record<string, TermParser> = {
  is: enumTerm("status", STATUSES, "status"),
  level: enumTerm("level", LEVELS, "level"),
  "event.type": enumTerm("eventType", EVENT_TYPES, "event type"),
  environment: textTerm("environment"),
  release: textTerm("release"),
  user: textTerm("user"),
  tag: tagTerm(),
  browser: tagTerm("browser"),
  os: tagTerm("os"),
  device: tagTerm("device"),
  flag: tagTerm("flag"),
  handled: tagTerm("handled"),
  assignee: tagTerm("assignee"),
  timesseen: numberTerm,
};

export function parseIssueQuery(input: string): IssueQueryTerm[] {
  const terms: IssueQueryTerm[] = [];
  for (const token of tokenize(input.trim())) {
    if (token === "|") fail("OR is not supported", token);
    let negated = false;
    let rest = token;
    if (rest.startsWith("!") || rest.startsWith("-")) {
      negated = true;
      rest = rest.slice(1);
      if (!rest) fail("empty term", token);
    }

    // A quoted token is free text, even when it contains a colon.
    if (rest.startsWith('"')) {
      const { value } = readAtom(rest, token);
      terms.push({ kind: "text", value, negated });
      continue;
    }

    const colon = rest.indexOf(":");
    if (colon === -1) {
      terms.push({ kind: "text", value: rest, negated });
      continue;
    }

    const rawKey = rest.slice(0, colon).toLowerCase();
    if (RESERVED.has(rawKey)) fail("unsupported term", token);
    const parser = KEY_SPECS[rawKey];
    if (!parser) fail("unknown key", token);

    const parsed = parser(rest.slice(colon + 1), token);
    if (negated && parsed.kind === "timesSeen") {
      fail("negation is not supported for this term", token);
    }
    terms.push({ ...parsed, negated });
  }
  return terms;
}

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

export function parseIssueFilters(input: string): IssueFilter {
  const filter: IssueFilter = {};
  const terms = parseIssueQuery(input);

  const add = <T>(list: T[] | undefined, ...values: T[]): T[] => [...(list ?? []), ...values];

  for (const term of terms) {
    switch (term.kind) {
      case "status":
        if (term.negated) filter.excludedStatuses = add(filter.excludedStatuses, term.value);
        else filter.statuses = add(filter.statuses, term.value);
        break;
      case "level":
        if (term.negated) filter.excludedLevels = add(filter.excludedLevels, term.value);
        else filter.levels = add(filter.levels, term.value);
        break;
      case "environment":
        if (term.negated) {
          filter.excludedEnvironments = add(filter.excludedEnvironments, term.value);
        } else {
          filter.environments = add(filter.environments, term.value);
        }
        break;
      case "user":
        if (term.negated) filter.excludedUsers = add(filter.excludedUsers, term.value);
        else filter.users = add(filter.users, term.value);
        break;
      case "release":
        if (term.negated) filter.excludedReleases = add(filter.excludedReleases, term.value);
        else filter.releases = add(filter.releases, term.value);
        break;
      case "tag": {
        const tag = `${term.key}:${term.value}`;
        if (term.negated) filter.excludedTags = add(filter.excludedTags, tag);
        else filter.tags = add(filter.tags, tag);
        break;
      }
      case "eventType":
        if (term.negated) filter.excludedTypes = add(filter.excludedTypes, term.value);
        else filter.types = add(filter.types, term.value);
        break;
      case "timesSeen": {
        const { operator, value } = term;
        if (operator === ">") filter.timesSeenMin = value + 1;
        else if (operator === ">=") filter.timesSeenMin = value;
        else if (operator === "<") filter.timesSeenMax = value - 1;
        else if (operator === "<=") filter.timesSeenMax = value;
        else {
          filter.timesSeenMin = value;
          filter.timesSeenMax = value;
        }
        break;
      }
      case "text":
        if (term.negated) filter.excludedText = add(filter.excludedText, term.value);
        else filter.text = add(filter.text, term.value);
        break;
    }
  }

  return filter;
}

export function issueFilterParams(filter: IssueFilter): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) params.append(key, entry);
    } else {
      params.set(key, String(value));
    }
  }
  return params;
}
