# PaperPilot

PaperPilot helps teachers create question papers and answer keys from study material, review generated content, and export PDFs.

[Open the web app](https://veda-ai-assignment-web-sepia.vercel.app) — application access requires an account.

## What Is Included

- Administrator and teacher authentication with expiring invitation links.
- Assessment creation with validation, question totals, study-material upload, and generation preferences.
- Private MongoDB GridFS storage for source documents and PDFs, with workspace access and storage caps.
- BullMQ workers for document extraction, OpenRouter assessment generation, and PDF export.
- Socket.IO progress updates and immutable paper revisions for regeneration and manual changes.
- Student-paper and teacher-answer-key PDF exports in a protected access flow.
- Workspace overview, searchable and paginated assignments, a generated-paper library, and teacher invite links.

## Architecture

```mermaid
flowchart LR
  Web["Next.js web app"] -->|JWT cookie + REST| API["Express API"]
  Web <-->|Socket.IO progress| API
  API --> Mongo["MongoDB"]
  API --> Redis["Redis / BullMQ"]
  API --> Files["Private GridFS files in MongoDB"]
  Redis --> Worker["BullMQ worker"]
  Worker --> OpenRouter["OpenRouter structured AI"]
  Worker --> Mongo
  Worker --> Files
  Worker -->|Redis socket emitter| API
```

The API creates durable assignment and run records before queueing work. Workers never expose an LLM response directly: generated JSON is schema-constrained at OpenRouter, parsed with shared Zod contracts, checked against required marks and question counts, then written as an immutable revision.

New study materials and PDFs can use private GridFS files in the existing MongoDB database. Workspace-authorized endpoints issue five-minute signed download capabilities; there is no public file bucket. Atomic byte/file quotas and idempotent upload retries protect the free storage budget. Review the [storage switch and limits](docs/free-private-storage.md) before serving legacy files.

## Repository

```text
apps/web              Next.js 15 frontend
apps/api              Express API, Socket.IO server and BullMQ worker
packages/contracts    Shared Zod input, AI and event schemas
packages/ui           Small Shadcn-style UI primitive library
docker-compose.yml    MongoDB, Redis, API, worker and web services
```

## Local Setup

Prerequisites: Node.js 22+ and Docker Desktop for MongoDB/Redis, or reachable MongoDB and Redis-compatible instances.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create configuration:

   ```bash
   cp .env.example .env
   ```

3. Supply required credentials in `.env`:

   - `OPENROUTER_API_KEY` and a structured-output-capable `OPENROUTER_MODEL`.
   - `STORAGE_PROVIDER=mongodb` and the public API origin; the example uses bounded private storage without an additional provider subscription.
   - long random `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` values.

4. Start infrastructure and application:

   ```bash
   docker compose up mongodb redis -d
   npm run dev
   npm run worker
   ```

5. Open [http://localhost:3000](http://localhost:3000). Swagger is available at [http://localhost:4000/docs](http://localhost:4000/docs), with service probes at `/health` and `/ready`.

## Environment

`NEXT_PUBLIC_API_URL` must be visible to the browser. Configure MongoDB, Redis/Valkey, JWT secrets, OpenRouter, `WEB_ORIGIN`, `STORAGE_PROVIDER` and `PUBLIC_API_ORIGIN`. MongoDB mode does not require a new UploadThing subscription. Its token is needed only when inventorying legacy UploadThing references. The legacy uploadthing provider still requires its private-file entitlement. Generated papers are never replaced with fake provider output.

## Workflows

1. An administrator signs up and creates a school workspace.
2. The administrator shares an expiring teacher invite link.
3. A teacher builds an assessment and optionally attaches a text-based PDF or DOCX up to 10 MB, or a TXT file up to 2 MB.
4. The authenticated API stores the file privately; a worker reads its bytes and extracts context.
5. OpenRouter generates strict structured sections and questions; live events update the UI.
6. The teacher edits or regenerates content as new revisions, then prepares and opens the student paper or teacher answer key from the current revision.
7. The teacher searches by title, subject, or class, filters assignments by status, and confirms any archive from the assignment list. The library includes papers with a generated revision.

## Study Chat

Study Chat is a **separate product feature** from assessment generation — not an optional add-on to paper creation. Teachers open **Study Chat** in the sidebar and ask questions about extracted study documents.

Under the hood it uses **pgvector top-8 retrieval** (OpenRouter embeddings) plus an **agentic grounding loop**:

1. Draft an answer from the retrieved chunks
2. Run a verifier agent (`grounded` JSON check against those chunks)
3. If ungrounded: **retry once** with the unsupported claims listed
4. If still ungrounded: **reject** the draft and return a safe refusal instead of inventing facts

Malformed verifier JSON **fails closed** (treated as not grounded). Assistant messages persist `groundingStatus`, `retryCount`, and `latencyMs`.

Assessment flows (`create-assignment`, extraction, `generatePaper`) never call this path.

### Guardrail metrics (offline fixture eval)

Run from `apps/api`:

```bash
npm run eval:rag-grounding
```

Latest fixture run (mocked retrieve + model; exercises the real verify → retry → reject path):

| Metric | Value |
|--------|------:|
| Scenario match rate | **100%** (6/6) |
| Hallucination reject rate | **100%** (3/3 intentional ungrounded cases) |
| Accept accuracy | **100%** (3/3) |
| p50 end-to-end latency | **~46 ms** (fixture path) |

Optional live verifier check (needs `OPENROUTER_API_KEY`): `RAG_EVAL_LIVE=1 npm run eval:rag-grounding`.

To enable locally:

1. Start Postgres with pgvector: `docker compose up postgres -d`
2. In `.env` set:
   - `ENABLE_RAG=true`
   - `DATABASE_URL=postgresql://paperpilot:paperpilot@localhost:5432/paperpilot_rag`
   - `OPENROUTER_API_KEY` (also used for embeddings)
   - optional `OPENROUTER_EMBEDDING_MODEL`, `OPENROUTER_CHAT_MODEL`, `RAG_TOP_K`, `RAG_MAX_ANSWER_ATTEMPTS` (default `2`)
3. Restart API and worker. After a document is extracted, a fire-and-forget `document-rag-indexing` job embeds chunks into Postgres. Index failures never mark extraction as failed and never block paper generation.

When Study Chat is not enabled on the server, the UI shows a setup empty state; assignments continue to work as before.

## Testing

```bash
npm run test
npm run typecheck
npm run lint
npm run build
npx playwright install chromium
npm run test:e2e -w @veda/web
```

The repository includes contract validation, API/service, generation-integrity, RAG, UI component, and desktop/mobile browser-smoke tests. Browser smoke tests use fixture API responses. Validate real provider behavior in a configured staging environment.

## Deployment

- Deploy `apps/web` to Vercel with `NEXT_PUBLIC_API_URL` set to the public API URL.
- Deploy the API and worker as separate processes. The current demo uses Render, the existing MongoDB database and a dedicated free Aiven Valkey queue with TLS and `noeviction`.
- Use identical application secrets and database/queue settings on both processes. Set `WEB_ORIGIN` to the Vercel origin and `PUBLIC_API_ORIGIN` to the API origin.
- Select `STORAGE_PROVIDER=mongodb` on both processes. Keep storage budgets within the existing database allocation and back up file bytes with the other database records.
- For a storage switch, keep the reviewed inventory/private-probe release gate enabled. It stops if legacy objects still need migration; it never silently leaves public copies behind or deletes original records. After a successful release and hosted verification, switch the one-time flag off. [Migration and free-host details](docs/free-private-storage.md).
- In staging, confirm an upload reaches the extraction worker, a generated paper can be edited and exported in both PDF variants, another workspace cannot obtain the link, and the signed access expires. Verify the optional Study Chat path with pgvector if you enable it.

## Tradeoffs

- PDFMake is used server-side instead of printing browser HTML, producing stable school-paper formatting and controlled answer-key variants.
- Revisions are immutable so regenerating one question never silently destroys a teacher's earlier paper.
- The first release supports administrator and teacher roles; student delivery and grading are outside this assignment's assessment-authoring scope.
- The code favors direct services and explicit schemas over a heavy abstraction layer so a reviewer can follow each production boundary quickly.
