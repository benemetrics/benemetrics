export type JiraAccess = { siteUrl: string; email: string; apiToken: string };

async function request(access: JiraAccess, path: string): Promise<unknown> {
  const response = await fetch(`${access.siteUrl}${path}`, {
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${access.email}:${access.apiToken}`).toString("base64")}`,
    },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error("Jira request failed");
  });
  if (!response.ok) throw new Error(`Jira responded with status ${response.status}`);
  return response.json().catch(() => {
    throw new Error("Jira sent an unreadable answer");
  });
}

export async function checkJiraAccess(access: JiraAccess) {
  await request(access, "/rest/api/3/myself");
}

export async function findJiraTicket(
  access: JiraAccess,
  issueId: string,
): Promise<{ identifier: string; url: string } | null> {
  const escape = (text: string) => text.replace(/[\\"]/g, "\\$&");
  const query = new URLSearchParams({
    jql: `description ~ "${escape(`"${escape(issueId)}"`)}"`,
    maxResults: "1",
    fields: "key",
  });
  const body = (await request(access, `/rest/api/3/search/jql?${query}`)) as {
    issues?: { key?: unknown }[];
  };
  const key = body.issues?.[0]?.key;
  return typeof key === "string" ? { identifier: key, url: `${access.siteUrl}/browse/${key}` } : null;
}
