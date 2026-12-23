export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The project, or 404 when it does not exist or the user is not a member. */
export function requireProject(db, user, projectId) {
  const project = db.projects.get(projectId);
  if (!project || !project.memberIds.includes(user.id)) throw new HttpError(404, "project not found");
  return project;
}
