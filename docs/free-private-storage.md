# Free private file storage

PaperPilot can keep study material and PDF exports in GridFS inside its existing MongoDB database. This adds no storage-provider subscription or new credentials. The database's own capacity and hosting terms still apply.

Set `STORAGE_PROVIDER=mongodb` on both the API and worker. Set `PUBLIC_API_ORIGIN` to the public API's HTTPS origin so issued download links open the correct host. The legacy UploadThing upload route is disabled in this mode. Browser uploads go to the authenticated API as bounded binary requests; extraction reads private bytes directly, and exports are written back to GridFS.

The default hard budgets are 128 MiB of file payload and 2,000 files across the app, and 32 MiB / 100 files per workspace. Configuration can reduce these budgets, but cannot raise them above the checked-in maximum. PDF/DOCX uploads are limited to 10 MiB and text uploads to 2 MiB. Metadata and other database records also consume database space. An atomic shared quota document reserves bytes and file counts before each write, including concurrent API/worker writes. Interrupted or uncertain cleanup retains its reservation and fails closed for operator review. Missing accounting with existing objects blocks new writes rather than resetting usage.

Uploads use a workspace/user/draft receipt and content fingerprint. A retry of the same file reuses the saved source; changing a file requires a new draft. Receipts for failed uploads with confirmed cleanup expire after one hour. Saved/uploading or uncertain-cleanup receipts are retained. Upload requests are also limited per workspace. Replacing a draft never deletes an earlier assessment's material.

File access first checks source/export ownership in the workspace. Download URLs carry a five-minute token scoped to the specific file, workspace and download audience. The API checks the source/export record again when the URL is used, serves a bounded response with private/no-store caching and nosniff headers, and omits query strings from request logs. Missing objects return 410 where recorded as unavailable; temporary storage failures remain retryable. This is an expiring download capability, so someone with the complete signed link can use it until expiry. There is no public file bucket or unsigned file-download endpoint.

## Switching an existing deployment

Keep `PAPERPILOT_STORAGE_RELEASE=apply` for the coordinated release. Before accepting traffic, the API saves an inventory in `privateStorageReleaseAudits`, verifies referenced GridFS bytes and ownership, writes/reads a non-sensitive private probe, checks rejection from another workspace, deletes only its own probe and updates availability metadata. The complete UploadThing listing is required before any legacy reference can be marked missing.

If referenced UploadThing objects still exist, startup stops with `storage_rollout_legacy_objects_require_private_migration`. Changing providers must not silently leave old public copies accessible. Existing files, extracted text, assessment revisions and export records are not deleted by this gate. A separate reviewed migration is needed for any extant legacy objects. If the old objects are already absent, their records remain and are marked unavailable; saved text and revisions remain usable.

After the gate and real hosted upload/extraction/generation/revision/student-PDF/answer-key-PDF checks pass, set the release flag to `off` and redeploy. Normal starts then avoid repeating the inventory/probe. Protect and back up the database because it now contains file bytes as well as application records.

## Free demo worker

The queue uses a dedicated free Aiven Valkey service with TLS certificate verification and `noeviction`. Aiven can allocate a different region for a free plan; use the actual returned region. Queue credentials belong only in the provider's API/worker secret settings.

Set `WORKER_PUBLIC_ORIGIN` on the API when using a sleeping free web service for the worker. A real queued job sends a bounded, debounced health request to wake that service. It never runs a scheduled keepalive and does not fail a saved job if a cold start takes longer than the wake request. Cold starts and free-service interruptions can delay jobs; always-on background processing needs suitable paid hosting. Optional Study Chat has its separate pgvector/provider requirements.

References: [MongoDB GridFS](https://www.mongodb.com/docs/drivers/node/current/crud/gridfs/), [Aiven free Valkey](https://aiven.io/docs/products/valkey/concepts/valkey-free-tier), [Aiven memory policy](https://aiven.io/docs/products/valkey/concepts/memory-usage).
