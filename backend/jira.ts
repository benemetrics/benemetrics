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

export async function listJiraProjects(access: JiraAccess) {
  const projects: { id: string; key: string; name: string }[] = [];
  let startAt = 0;
  for (let page = 0; page < 10; page++) {
    const body = (await request(access, `/rest/api/3/project/search?maxResults=100&startAt=${startAt}`)) as {
      values?: { id: string; key: string; name: string }[];
      isLast?: boolean;
      startAt?: number;
      maxResults?: number;
    };
    const values = body.values ?? [];
    projects.push(...values.map(({ id, key, name }) => ({ id, key, name })));
    if (body.isLast !== false || values.length === 0) break;
    startAt = (body.startAt ?? startAt) + (body.maxResults ?? values.length);
  }
  return projects;
}

export async function findJiraBugTypeId(access: JiraAccess) {
  const body = (await request(access, "/rest/api/3/issuetype")) as { id: string; name: string; subtask?: boolean }[];
  return (Array.isArray(body) ? body : []).find((type) => type.name === "Bug" && !type.subtask)?.id;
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
