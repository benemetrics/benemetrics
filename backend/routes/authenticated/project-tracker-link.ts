import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { connectionDAO } from "db/dao/connections";
import { projectTrackerLinkDAO } from "db/dao/project-tracker-links";
import { findJiraBugTypeId, listJiraProjects } from "../../jira";
import { listLinearTeams } from "../../linear";
import { assertFound } from "../../domain/route-schemas";
import type { ProjectScoped } from "./projects";

const trimmed = arktype("string.trim").to("string > 0");

export const projectTrackerLinkRoutes = new Elysia<"", "local", ProjectScoped>()
  .get("/tracker-link", ({ project }) => assertFound(projectTrackerLinkDAO.get(project.id)))
  .put(
    "/tracker-link",
    { body: arktype({ externalId: trimmed, externalKey: trimmed, "issueTypeId?": trimmed }) },
    ({ project, body }) => assertFound(projectTrackerLinkDAO.put(project.id, body)),
  )
  .delete("/tracker-link", async ({ project }) => {
    await projectTrackerLinkDAO.delete(project.id);
  })
  .get("/tracker-options", async ({ project }) => {
    if (!project.writable) return status(403, { error: "Write access required" });
    const tracker = await assertFound(connectionDAO.trackerSecret());
    const name = tracker.type === "jira" ? "Jira" : "Linear";
    try {
      if (tracker.type === "linear") return await listLinearTeams(tracker.apiKey);
      const access = { siteUrl: tracker.siteUrl, email: tracker.email, apiToken: tracker.apiToken };
      const [projects, issueTypeId] = await Promise.all([
        listJiraProjects(access),
        findJiraBugTypeId(access),
      ]);
      return projects.map((project) => ({ ...project, issueTypeId }));
    } catch (cause) {
      console.error(
        `[${tracker.type}] listing failed: ${cause instanceof Error ? cause.message : cause}`,
      );
      return status(502, { error: `${name} could not be reached` });
    }
  });
