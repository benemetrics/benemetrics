import { type as arktype } from "arktype";

// Text fields arrive trimmed; the required ones must not be empty after it.
const required = arktype("string.trim").to("string >= 1");

// A rule's or grant's projects: at most 100 UUIDs, lowercased and
// deduplicated, so the links are written once each.
const projectIds = arktype("string.trim")
  .to("string.uuid")
  .array()
  .atMostLength(100)
  .pipe((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]);

export const permissionRuleBodySchema = arktype({
  name: required,
  "group?": required,
  "projectIds?": projectIds,
  "isEnabled?": "boolean",
  "canWrite?": "boolean",
});

export const permissionGrantBodySchema = arktype({
  identityId: required,
  "label?": "string.trim",
  "projectIds?": projectIds,
  "isEnabled?": "boolean",
  "canWrite?": "boolean",
});

// A patch changes the links (projects to add and to remove) instead of
// replacing them, so a rule or grant can link more projects than one body
// or one list page holds.
export const permissionRulePatchSchema = arktype({
  "name?": required,
  "group?": required,
  "addProjectIds?": projectIds,
  "removeProjectIds?": projectIds,
  "isEnabled?": "boolean",
  "canWrite?": "boolean",
});

export const permissionGrantPatchSchema = arktype({
  "identityId?": required,
  "label?": "string.trim",
  "addProjectIds?": projectIds,
  "removeProjectIds?": projectIds,
  "isEnabled?": "boolean",
  "canWrite?": "boolean",
});
