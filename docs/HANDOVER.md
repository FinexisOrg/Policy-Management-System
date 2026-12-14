# PWS Service Hub: handover notes

For whoever takes this project over. It sums up how the system is built, how to set it up and keep it running, and
the decisions behind it. Step-by-step setup is in [`supabase/cloud/README.md`](../supabase/cloud/README.md); feature
details are in the main [`README.md`](../README.md). This file holds no passwords, keys or client data, and none
belong in this repository.

Last updated: 9 December 2026 (main at PR #74).

## 1. What it is

An internal web app for a Singapore insurance distribution agency, branded **PWS Service Hub**. It started as a
Jira/Taiga-style tracker for **policy illustration (PI) requests** and is growing into a set of modules.

- **Introducers** (outside partners, no company accounts) sign in, submit a PI request or a case preparation request,
  and follow its progress. They see only their own requests and clients.
- **Ops** prepare the PIs **outside** the app (in insurer systems), upload them back, compare them on the request page
  and complete the request. The introducer then gets a restricted **PI pack** PDF.
- **BSD** (the processing team) see every request, assign, reassign, bulk assign, remove and reopen.
- **Admin** manages users, module access, deadline and auto-delete settings and reads the audit log. Admins see no
  requests and no client details.

One role per login. Roles are stored as `profiles.role` (`introducer`, `ops`, `bsd`, `admin`).

### Modules

After sign-in everyone lands on the module picker (even with one module). An admin switches modules on or off **per
module, per person** (Admin > Module access); the role shapes what a person sees inside a module. The planned
modules Introducer Intelligence, Content Studio and LinkedIn Outreach were removed on 9 Dec 2026 (`1zg-upgrade.sql`).

| Module key | Status | What it does |
|---|---|---|
| `pi_requests` | live | PI requests and case preparation requests: board, backlog, request page, PI comparison, PI pack |
| `product_matrix` | live | Product Comparison Matrix: filter Knowledge Bank products, compare 2-3 side by side, "Add to PI request" by PI number |
| `knowledge_hub` | live | Knowledge Bank: insurer documents with versions and expiry, product records read from uploads |

Tables: `app_modules` (which roles a module allows), `module_role_defaults`, `user_module_access`. In SQL,
`has_role('introducer'|'ops'|'bsd')` also requires the `pi_requests` module; newer modules use `is_role()` plus
`has_module()`.

## 2. Architecture

| Part | Choice | Where |
|---|---|---|
| Front end | React + TypeScript, built with Vite | `web/` (pages in `web/src/pages`, logic in `web/src/lib`) |
| Database, sign-in, files | Supabase: PostgreSQL with row-level security (RLS), Auth (email + password), Storage | `supabase/` |
| Server functions | Supabase Edge Functions (Deno) | `supabase/functions/` |
| Hosting | Cloudflare Pages (static site) + Supabase project in Singapore (ap-southeast-1) | |
| Scheduled jobs | `pg_cron` + `pg_net` inside Supabase | `supabase/cloud/5-*.sql` |

Key points:

- **The database enforces the rules**, not the screens. Requests change only through database functions
  (`create_request`, `change_status`, `assign_request`, ...). RLS decides who reads what. The app reads requests
  through the `request_list` view, which hides priority, due times and the paused clock from introducers (they have
  no column grants on those fields of `pi_requests` either).
- **Client name and contact** live in a separate table (`request_clients`) that only the submitting introducer can
  read. Everyone else sees the client as "Mr VIP" / "Ms VIP" (from gender). Date of birth is on the request itself
  because ops need it for PIs.
- **Files**: private Storage buckets `request-docs` (request files, PIs, PI packs) and `kb-docs` (Knowledge Bank).
  Files are deleted only through the Storage API, never by SQL on `storage.objects` (Supabase refuses it).
- **Audit log**: append-only; every status change, assignment, removal, document view and user change. Shown to
  admins as plain-English sentences (`web/src/lib/audit.ts`).
- **Everything that reads documents runs in the user's browser** (pdf.js, OCR, the optional AI helper), so PI and
  product documents are never sent to an outside service. See section 6.
- `supabase/migrations/` is the change history used by the local stack and the database tests.
  `supabase/cloud/` holds what is pasted into the hosted project: `1-setup.sql` (everything, for a new project) and
  the numbered upgrades (for a project set up earlier). Each change has both a migration and a cloud upgrade.

## 3. Setting up and deploying

### Supabase (hosted)

Follow [`supabase/cloud/README.md`](../supabase/cloud/README.md). In short:

1. Create the project in **Southeast Asia (Singapore)**.
2. **New project:** paste `1-setup.sql` into the SQL Editor and run it. It already contains every upgrade below.
   **Existing project:** run the upgrades it has not had yet, in order (section 4).
3. Turn off public sign-up (Authentication > Sign In / Providers). Accounts are created by admins only.
4. Create the first login, then make it Admin (`1e-upgrade.sql` on an old project, or `2-assign-roles.sql`).
5. Deploy the Edge Functions (below).
6. Optional schedules: `5-schedule-deadline-checks.sql` (deadline notices every 15 min) and
   `5b-schedule-auto-delete.sql` (daily auto-delete at 3 AM Singapore time + hourly file clean-up). In 5b, replace
   `YOUR-PROJECT-REF` with the project reference first.
7. Authentication > URL Configuration: Site URL and Redirect URLs for the live site and Cloudflare previews
   (README step 6e; only for reset links Supabase already sent, the sign-in page no longer has "Forgot password").

### Edge Functions

Deploy each by pasting `supabase/functions/<name>/index.ts` in Edge Functions > Deploy a new function > Via Editor,
with exactly this name:

| Function | Needed for | Verify JWT | Notes |
|---|---|---|---|
| `admin-create-user` | Admins adding users (one by one or CSV import) | off if "Invalid JWT" appears | Checks itself that the caller is an active admin. Uses the service key, which stays on Supabase. Redeploy after role changes in code (e.g. it was redeployed for the Admin role). |
| `cleanup-deleted-files` | Auto-delete of long-overdue requests | **off** | Called by the 5b schedule; removes files queued in `storage_cleanup_queue` (only files of already-deleted requests). |
| `notify-email` | Email alerts to introducers (optional) | **off** | Called by a Database Webhook on `notifications` that sends header `x-webhook-secret`. Needs secrets `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL`, `WEBHOOK_SECRET` (README step 6d). Emails hold only the PI number and a link. |
| `claude-reader` | Admin > Document reader set to Claude (optional) | **on** | Reads PIs and Knowledge Bank documents with Claude when an admin switches it on. Keys are saved through the page, encrypted; optional secret `READER_SECRET` (README step 6f). Needs 1zd. |

Secrets are set in Supabase (Edge Functions > Secrets) and never committed.

### Cloudflare Pages

- Connect the GitHub repository. Root directory empty, **Build command** `npm run build`, **Output directory** `dist`
  (the root build installs and builds `web/` and copies `web/dist` to `dist`).
- Environment variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the anon/publishable key only; never the
  service_role key).
- **Production branch must be `main`.** In November it was found serving an old build while `main` merges only made
  previews. After a merge, check that the live JavaScript actually changed, not just that the check is green.
- Each pull request gets a preview at `https://<branch>.policy-management-systems.pages.dev`.
- `web/public/_headers` sets `noindex`, and cross-origin isolation (COOP `same-origin`, COEP `credentialless`) so the
  OCR and AI helper can use several processor cores. Keep it in step with `web/vite.config.ts`.
- Every deploy changes the file names of lazy-loaded pages, so tabs left open show an "update, please reload" bar
  (`web/src/lib/update.ts`). Ask users to reload after a release.
- A Cloudflare Pages project cannot be moved to another Cloudflare account: add the new owner as a member, or create a
  new Pages project. After a GitHub repository transfer, reconnect Git in Pages.

## 4. SQL upgrades: run order and the re-run hazard

A project set up with today's `1-setup.sql` needs none of these. For a project set up earlier, run the missing ones
**in this order**, each once:

`1b, 1c, 1d, 1e, 1f, 1g, 1i, 1j, 1k, 1l, 1m, 1n, 1o, 1p, 1q, 1r, 1s, 1t, 1u, 1v, 1w, 1x, 1y, 1z, 1za, 1zb, 1zc, 1zd, 1ze, 1zf, 1zg, 1zh, 1zi`

What each one does is listed in `supabase/cloud/README.md`, step 2. Before and after, run
**`supabase/cloud/check-what-is-applied.sql`**: it only reads, and says `yes` or `NO` for every step (plus the 5 / 5b
schedules and the email webhook).

Rules:

- **Never re-run an older upgrade after a newer one.** Upgrades replace database functions with the version they
  carry, so re-running an old file puts old functions back. Example: re-running `1f` after `1l` takes the date of
  birth back out of `create_request`. If you are unsure, run the check query and start from the **first NO**,
  then run everything after it in order.
- **Never run `1h-undo-new-form.sql`** on a project that has had `1l` or later unless the check query's
  "1h-undo needed?" row says YES. It only exists to undo the withdrawn `1h-upgrade.sql` (11-12 Nov 2026), which is no
  longer in the repository. It drops `pi_requests.date_of_birth` and the new request form's columns. It now refuses
  to run when 1h never ran (no `riders` column), but if that row ever says YES, stop and get help first.
- `1e-upgrade.sql` needs the first admin's email typed into it (line marked `CHANGE THIS`); it stops until you do.
- `1f-upgrade.sql` **permanently deletes** stored NRIC numbers.
- The next new upgrade is **`1zj`**. Each new database change needs: a migration in `supabase/migrations/`, the same
  change in `supabase/cloud/1-setup.sql`, a numbered upgrade in `supabase/cloud/`, a line in the README list and a
  row in the check query.
- Sample data: `3-sample-data.sql`, `3b-sample-users.sql` (20 "[Sample]" users; set `sample_password` first),
  `3c-sample-products.sql` (plans marked "(sample)"). Remove them with the matching `4*` files **before any real
  client data goes in**.

## 5. Main features (as of PR #74)

- **PI request form**: client name (introducer only), gender, date of birth (compulsory; age band worked out by the
  server), nationality, residency, smoker, insurer, product, currency, sum assured or premium, coverage term, CI
  benefit, optional term product comparison (2-3 products from the Knowledge Bank). No "client type". No NRIC.
- **Case preparation requests**: same workflow; preferred date at least 5 working days away (weekends and the
  holidays in `public_holidays` don't count). **2026 and 2027 holidays are loaded; add 2028 when MOM publishes them.**
  Drafts are private to the introducer and deleted after 30 days without a save.
- **Deadlines**: due a set time after submission (admin setting); overdue requests are marked urgent automatically;
  introducers never see urgency or due times. Sent-back requests pause the clock.
- **Auto-delete**: open requests overdue for more than N days (default 30) are deleted daily at 3 AM Singapore time
  with their client details, comments and files; the audit keeps one line without client details. Admin can preview,
  switch off or run it now.
- **PI comparison** (ops and BSD) on each request page, Excel export for staff, **PI pack** PDF (comparison + PIs) for
  the introducer. The exports carry no notes section (owner's decision), only the one-line "not advice" disclaimer.
- **Knowledge Bank**: uploads of Product Summaries, rate sheets and financing documents are read into product
  records that are searchable at once, tagged "Auto-read, not yet reviewed" (no second-person check, owner's
  decision). Entry ages not stated in a document are assumed 18 to 55 and shown as assumed. 13 product categories;
  Premium financing is kept out of Compare and the Matrix for now.
- **Notifications**: in-app bell for everyone; optional email to introducers (section 3).
- **No "Forgot password"** (Kumar, 14 Dec 2026): only an admin resets passwords; the person then sets their own.
- **Every number shows thousands separators** (shared formatter `web/src/lib/num.ts`; the build fails on a raw number
  via `web/scripts/check-number-format.mjs`).

## 6. How documents are read (PI reader and Knowledge Bank reader)

All reading runs in the browser; no document leaves the user's computer and no paid or cloud AI is used.

1. **Text PDFs**: pdf.js (legacy build, for older browsers) extracts positioned text.
2. **Scanned pages**: PaddleOCR PP-OCRv5 (English model, with a Latin-script re-read of unsure lines) via ONNX Runtime
   Web in a worker; pages are straightened first. Models are served by the site itself (`web/ocr-models/`, copied to
   `public/ocr/` by `web/scripts/copy-ocr.mjs` before dev/build). First use downloads about 28 MB.
3. **Rules**: per-layout label rules (`web/src/lib/piExtract.ts`), then general rules for unknown layouts
   (`piGeneric.ts`, see [`docs/pi-reading/unknown-formats.md`](pi-reading/unknown-formats.md)); Knowledge Bank
   documents use `kbExtract.ts`, `kbFinancing.ts`, `kbAuto.ts`.
4. **Teaching**: when ops/BSD save a comparison or product record, the reader remembers **where** each value sat
   (label words and positions, never the values) per insurer/plan in `insurer_label_rules`, including corrections and
   NAs. BSD can delete learned places.
5. **Optional free AI helper**: a small open model (Qwen3.5-0.8B, ONNX, about 1 GB) runs in the browser to fill
   blank cells only; every answer must be found in the document text or it is dropped. The model downloads from
   huggingface.co and the engine from cdn.jsdelivr.net, so office networks must allow those two sites. Rate sheets
   never use AI.

Each cell is tagged Sure / Learned / Check / AI so ops know what to verify. Ops always check every value against the
PDF before saving. Tests live in `tests/pi-extract/` and `tests/kb-extract/`; sample PIs are not in the repository.

## 7. Key decisions (do not reverse without the owner)

- **No NRIC/FIN.** Client details are name and contact only. Do not reintroduce NRIC fields.
- **Term life only** for PI requests for now; other plan types later.
- **No Microsoft/Entra sign-in** (introducers have no company accounts). Own email + password via Supabase Auth.
  **No MFA** for now.
- **No cloud or paid AI**, and no data sent to outside services for reading documents. Any AI or OCR service outside
  the browser needs a PDPA decision first.
- **Email alerts**: only introducers, only PI number + link, never client data. The Resend provider is a US service:
  include it in the outsourcing / PDPA review. Not confirmed as set up yet.
- **No suitability advice**: comparisons show facts from insurer documents with no ranking or "best match".
- **Introducers see only their own requests and never who handles them, urgency or due times.**
- Pull requests are merged by the owner (or with the owner's go-ahead) after tests and a green Cloudflare preview.

## 8. Before real client data (go-live)

Personal data of Singapore clients falls under the **PDPA**, and the firm's use of cloud services under the **MAS
Guidelines on Outsourcing** and **Technology Risk Management**. Before real data:

- Move Supabase to **Pro** (free projects pause when idle and have no backups). Storage files are not in database
  backups: keep a separate copy.
- If wanted, custom SMTP for email alerts.
- Remove all sample users, sample requests and sample products.
- **Make the GitHub repository private** (it is public) and protect the `main` branch.
- MAS cloud outsourcing assessment, PDPA review (including Supabase, Cloudflare, Resend, Hugging Face/jsDelivr
  downloads), compliance sign-off, and a professional security test.

## 9. Testing

- Database access rules: `npm run test:db` with `PGURL` pointing at a throwaway PostgreSQL (`tests/test-db.sh`).
- Browser walkthrough: `tests/e2e/` (see its README; run `node web/scripts/copy-ocr.mjs` before starting Vite or the
  OCR checks fail).
- Readers: `tests/pi-extract/` and `tests/kb-extract/` scripts (`node <script>.mjs`).
- The repository has no GitHub test checks; run the suites before merging.

## 10. Housekeeping

- Add the next year's Singapore public holidays to `public_holidays` each year.
- Watch Knowledge Bank document expiry dates (warnings start 40 days before).
- Keep the AI and OCR model versions pinned (`web/src/lib/aiConfig.ts`, `web/src/lib/ocrConfig.ts`).
- Supabase projects can be transferred between organisations (same region). Cloudflare Pages projects cannot be moved
  between accounts (see section 3).
