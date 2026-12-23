import { HttpError, requireProject } from "./projects.mjs";

/** The project's title and notes, plus the attachments that the request lists. */
export function exportProject({ db, user, projectId, attachmentIds = [] }) {
  const project = requireProject(db, user, projectId);
  const attachments = attachmentIds.map((id) => {
    const attachment = db.attachments.get(id);
    if (!attachment) throw new HttpError(404, "attachment not found");
    return { name: attachment.name, content: attachment.content };
  });
  return { title: project.title, notes: project.notes, attachments };
}
