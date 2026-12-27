export const swaggerDocument = {
  openapi: "3.0.3",
  info: {
    title: "PaperPilot API",
    version: "1.0.0",
    description: "Teacher assessment generation, revision and export API.",
  },
  paths: {
    "/health": { get: { summary: "Service health", responses: { "200": { description: "Healthy" } } } },
    "/api/auth/signup": { post: { summary: "Create an administrator and workspace", responses: { "201": { description: "Created" } } } },
    "/api/assignments": {
      get: { summary: "List workspace assessments", responses: { "200": { description: "Assessments" } } },
      post: { summary: "Create assessment configuration", responses: { "201": { description: "Created" } } },
    },
    "/api/assignments/{assignmentId}/generate": {
      post: { summary: "Queue AI paper generation", responses: { "202": { description: "Queued" } } },
    },
    "/api/files/upload": {
      post: {
        summary: "Upload private study material to the signed-in workspace",
        description: "MongoDB storage only. Raw PDF/DOCX up to 10 MiB or UTF-8 plain text up to 2 MiB. Reuse a draft UUID only for retries of the same document. Limit: 30 attempts per workspace per 15 minutes.",
        parameters: [
          { in: "header", name: "X-File-Name", required: true, description: "encodeURIComponent of the document filename", schema: { type: "string" } },
          { in: "header", name: "X-Source-Draft-Id", required: true, description: "Stable UUID for this document draft", schema: { type: "string", format: "uuid" } },
        ],
        requestBody: { required: true, content: {
          "application/pdf": { schema: { type: "string", format: "binary" } },
          "text/plain": { schema: { type: "string", format: "binary" } },
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { schema: { type: "string", format: "binary" } },
        } },
        responses: {
          "201": { description: "Saved; returns sourceDocumentId and extractionStatus" },
          "200": { description: "Same document replay; returns the existing sourceDocumentId" },
          "401": { description: "Teacher session required" },
          "409": { description: "Draft already used for another document or still being saved" },
          "413": { description: "File, workspace, or total storage limit reached" },
          "415": { description: "Unsupported document format" },
          "429": { description: "Workspace upload attempt limit reached" },
        },
      },
    },
  },
};
