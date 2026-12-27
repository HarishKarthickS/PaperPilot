# Teacher workspace release

## Free private-storage release

The current rollout replaces paid-only new UploadThing uploads with private MongoDB GridFS storage in the existing database. It adds authenticated binary source uploads, concurrency-safe byte/file quotas, idempotent retries, direct private extraction, private PDF exports and scoped five-minute download links. The worker can be woken by an actual queued job when running on free demo hosting. See [configuration, migration gates and limits](docs/free-private-storage.md). Existing legacy records are preserved; any existing provider objects still require a reviewed private migration before startup can pass.

The UploadThing instructions below describe the legacy provider path. They are not a requirement for new files when `STORAGE_PROVIDER=mongodb`.

PaperPilot now has a searchable, paged assignment catalogue with status filters and archive confirmation, a library limited to generated revisions, and clearer upload, generation, revision, retry and PDF export states. Creator handoff waits for the upload callback and preserves the draft when a request fails. Student and answer-key downloads follow the current revision.

New source files and exports request private ACLs; workspace-checked endpoints issue five-minute signed access. Replayed upload callbacks preserve an existing file record. Question integrity checks reject invented multiple-choice filler rather than publishing misleading options.

## Verification

44 tests, lint, types, API/web production builds, and eight desktop/mobile browser scenarios pass. Browser scenarios use intercepted fixture APIs. CI also verifies Mongoose 9's model defaults, enum validation, workspace queries and archive writes against disposable MongoDB 7. The Mongoose migration and Zod 4 upgrade remove the earlier driver/schema dependency blockers; generation uses Zod's native JSON Schema conversion. Node 20.19+ is required; CI uses Node 22.

The runtime audit has two moderate entries in the BullMQ/cron-parser chain and no high or critical entries. Do not force cron-parser 5 into BullMQ's older parser API. Re-evaluate a coordinated queue-library major upgrade separately. Development-tool advisories are not represented as cleared by this runtime-only result.

## Provider and deployment gates

Before merging a release that will auto-deploy, confirm that UploadThing supports private files for the app and has ACL overrides enabled. Private files require a provider plan that supports them; no paid plan was purchased. Inventory and migrate previously public source/export objects, deploy signed-link support with that change, and verify old unsigned URLs are denied. A source-code change alone cannot make existing public objects private.

Rehearse the full workflow in staging with MongoDB, Redis, API and worker, OpenRouter and UploadThing: upload, callback, extraction, generation, edit, both PDF variants, link expiry, retry, and denial to a different workspace. Confirm optional Study Chat separately with pgvector. The local fixture suite does not establish real provider availability or model quality. No provider setting, production data, or paid service was changed.

References: [Mongoose 9 migration](https://mongoosejs.com/docs/migrating_to_9.html), [Zod JSON Schema](https://zod.dev/json-schema), [UploadThing access controls](https://docs.uploadthing.com/concepts/regions-acl).

## In-service rollout gate

Set PAPERPILOT_STORAGE_RELEASE=apply on the API service for the first coordinated release. Before opening its HTTP listener, it connects to the existing database, inventories referenced source/export keys against a complete provider listing, uploads a non-sensitive private probe, and verifies signed access and denial of canonical/legacy unsigned URLs. It then makes only existing referenced legacy files private and verifies each. Unrelated UploadThing objects are untouched. The temporary probe is removed. Failed privacy, listing, inventory, or signed-access checks still stop startup; no database records or credentials are exported.

After the aggregate success message is recorded and the live flow passes, set the flag back to off and redeploy so future cold starts do not repeat the migration. NODE_VERSION=22 or the checked-in .node-version keeps the host aligned with CI. For rediss:// connections, certificate validation stays enabled; set REDIS_TLS_CA to the provider's trusted PEM CA only if that provider uses a private CA.
The rollout also saves a permission inventory in the existing private MongoDB database (`privateStorageReleaseAudits`) before changing any legacy ACL. It records referenced keys and their prior public/private access, without copying file contents or printing keys. If that inventory cannot be saved, no legacy permissions change. The rollout never deletes source documents, PDF exports, or database records; only its own temporary probe is removed. Restoring public access is deliberately an administrator decision.

References absent from the provider's uploaded-object listing are now included in that private inventory with `storageStatus: missing` and `previousAccess: null`; they are excluded from ACL updates and signed verification, and are reported separately as an aggregate `missingFiles` count. Existing objects still require every probe, ACL, signed and unsigned verification. A listed object whose signed link fails verification stops startup rather than being reclassified as missing. Availability metadata is saved only after the inventory succeeds and before legacy ACL changes. Source and export records retain their keys, extracted text, statuses, revisions and history.

The API returns HTTP 410 for known missing originals or exports and never supplies a fabricated download. It also checks each newly issued signed link with a bounded range request before returning it. A signed 404/410 marks only availability metadata as missing; denied access, provider/network errors and other unexpected statuses return a retryable 503 without labeling the object deleted. The UI identifies unavailable originals while keeping saved text/revisions usable, and offers a new PDF export from the saved revision. An unavailable original with no completed extraction requires a new upload. New exports create new history records; previous missing exports remain. If an administrator restores an original under the same key, rerun the inventory/privacy gate to verify it and restore availability metadata. An object can still disappear after a successful access check; a subsequent access request detects that change.
