async function graphql(apiKey: string, query: string, variables?: Record<string, unknown>) {
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ query, variables }),
  }).catch(() => {
    throw new Error("Linear request failed");
  });
  if (!response.ok)
    throw new Error(`Linear responded with status ${response.status}`);
  const body = (await response.json().catch(() => {
    throw new Error("Linear sent an unreadable answer");
  })) as { errors?: unknown; data?: unknown };
  if (body.errors) throw new Error("Linear answered with errors");
  return body.data;
}

export async function checkLinearAccess(apiKey: string) {
  await graphql(apiKey, "query { viewer { id } }");
}

export async function findLinearTicket(
  apiKey: string,
  issueId: string,
): Promise<{ identifier: string; url: string } | null> {
  const data = (await graphql(
    apiKey,
    "query($id: String!) { issues(filter: { description: { contains: $id } }, first: 1) { nodes { identifier url } } }",
    { id: issueId },
  )) as { issues?: { nodes?: { identifier?: unknown; url?: unknown }[] } } | undefined;
  const node = data?.issues?.nodes?.[0];
  return typeof node?.identifier === "string" && typeof node.url === "string"
    ? { identifier: node.identifier, url: node.url }
    : null;
}

export async function listLinearTeams(apiKey: string): Promise<{ id: string; key: string; name: string }[]> {
  const data = (await graphql(apiKey, "query { teams(first: 250) { nodes { id key name } } }")) as
    | { teams?: { nodes?: { id: string; key: string; name: string }[] } }
    | undefined;
  return (data?.teams?.nodes ?? []).map(({ id, key, name }) => ({ id, key, name }));
}
