import { HttpError, requireProject } from "./projects.mjs";

/** One attachment, for the download page. */
export function getAttachment({ db, user, attachmentId }) {
  const attachment = db.attachments.get(attachmentId);
  if (!attachment) throw new HttpError(404, "attachment not found");
  requireProject(db, user, attachment.projectId);
  return { name: attachment.name, content: attachment.content };
}
