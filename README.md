# PI Request Tracker (prototype)

Taking the project over? Start with [`docs/HANDOVER.md`](docs/HANDOVER.md).

Internal web app for a Singapore insurance distribution agency. It tracks **policy illustration (PI) requests**
from submission to delivery, in the style of a simple Jira or Taiga board.

- **Introducers** submit a request through a form (client details plus the banded profile fields) and follow
  its progress. When ops finish, the PIs appear on the request. Each introducer sees only their own clients and requests.
- **Ops** pick requests from an unassigned pool or get them assigned, prepare the PIs outside the portal,
  upload them back, and mark the request completed. They can send a request back to the introducer with a reason.
- **BSD** sees every request, assigns or reassigns it to an ops user and removes requests.
- **Admin** manages the system: adds users (one by one, or many at once by **importing a CSV file**), **exports the user list
  as CSV**, changes roles and deactivates people, sets the deadline, and reads the audit log (filter it by date range, user,
  role and action, in any combination). Admin does not see requests or client details. One role per login.

Ops can assign a pooled request to themselves (**Assign to me**). Requests are due a set time after submission
(two days by default; an admin changes it under **Admin → Deadline settings**). Ops and BSD see them in orange in the "due soon"
window (one day by default) and in red once overdue, until they are completed or removed. While a request is sent back,
its clock is paused (an admin can switch that off) and the time is added back when the introducer resubmits.

**Priority (ops and BSD only):** introducers never see the urgent flag, due times or the deadline colours, and cannot set urgent.
Every overdue request is marked **Urgent** automatically. The assigned ops user or BSD can also mark a request urgent by hand, and
can remove a flag unless the request is overdue. An automatic flag clears again once the request is no longer late (an admin lengthens the
deadline, or it is reopened with a fresh deadline) or when it is completed or removed; while a request is sent back with the clock
paused, the flag stays as it was. A flag set by hand is never cleared automatically. Urgent cards are listed first, and the ops user is
told when BSD marks their request urgent.

**Reopen:** the introducer (or BSD) can reopen a completed request with a reason when the client wants changes. It goes back
to the same ops user (In progress) if they are still active, otherwise to the unassigned pool, and the deadline starts again.

**Introducer shortcuts:** **Duplicate** on a request starts a new one with the same profile and client details; on a new
request, **Previous client** fills in an earlier client's details and last profile; **My requests** can be searched by client name.

**Backlog (staff):** filters for status, handler, priority, deadline (overdue, due soon, paused), submission dates and text;
**saved filters** per user; **Export CSV** of the filtered list (no client details). BSD also see a **Workload** table (open
requests per ops user: assigned, in progress, sent back, urgent, overdue) and can tick several requests and **assign them at once**.

**Email alerts:** introducers get an email when their PIs are ready, or a request is sent back or reopened (PI number
and link only, never client details; each can switch it off on the Notifications page). Staff get the in-app bell only.
Setup: `supabase/cloud/README.md`, section 6d.

**Automatic deletion of long-overdue requests:** an open request (submitted, assigned, in progress, or sent back with the
clock running) that has been overdue for more than 30 days is deleted for good once a day, with its client details,
comments, history, files, PI comparison and PI pack. Completed and removed requests are never deleted, nor are sent-back
requests while their clock is paused. An admin sets the number of days (or switches it off) under **Admin → Deadline settings**,
sees a preview of exactly which requests would go, and can run it at once. The audit log keeps one plain-English line per
deleted request (reference, status, days overdue, number of files; no client details) and takes reasons and file names
out of that request's earlier entries. Files are removed through the Storage API by the Edge Function
`cleanup-deleted-files`; setup in `supabase/cloud/README.md` (step 6c).

Board columns: staff see Unassigned, Assigned, In progress, Sent back, Completed (cards have a drag grip); ops can drag a
request freely between Unassigned, Assigned and In progress. Introducers see only In progress (anything not yet sent back
or completed), Sent back and Completed, and never see who is handling a request. Sent-back requests are closed to comments;
the introducer edits any field and resubmits. Notifications (bell): introducers on sent back / completed; ops on
assignments, deadlines and resubmissions of their requests; BSD on all deadlines. Deadline notices are generated when
ops/BSD have the app open (every minute), or every 15 minutes on a schedule once `supabase/cloud/5-schedule-deadline-checks.sql` is run.

Statuses: Submitted, Assigned, In progress, Sent back, Completed, Removed. Views: Board (drag cards between
columns), Backlog (filterable table), and a request page with comments (shared or internal), files and an activity timeline.

> **Prototype.** All names and clients are made-up sample data. Real client details are personal data under
> PDPA: do not enter any until the go-live checklist below is done.

**PI comparison (ops and BSD):** on each request page, under the uploaded PIs. The first three PI PDFs are read straight away,
with a progress bar (PI, page and percentage). A PI is reported as unreadable if nothing happens for 60 seconds, so the
screen never waits forever. There is no separate Compare PIs page any more (old links open the request).
**Scanned PIs (OCR):** a page with no text inside it (a scan or photo) is read with OCR: PaddleOCR (PP-OCRv5 mobile
models, Apache 2.0) running in the browser with ONNX Runtime Web (MIT), in a background worker. Each page is first
straightened (tilts up to 6 degrees are measured and undone), then the text is found and read, and placed like
pdf.js text so the same reading rules apply. All files are served by this site itself (models in `web/ocr-models/`,
copied to `public/ocr/` by `web/scripts/copy-ocr.mjs` before `dev` and `build`; licences in `web/ocr-models/README.md`),
so the PDF never leaves the computer and no outside service is called. The OCR engine (about 28 MB) is only downloaded
the first time a scanned page is met; digital PIs never load it. Lines the main (English) model is unsure of get a
second reading by the Latin-script model (8 MB more, loaded only then); the surer reading wins, and letters read inside
numbers ("5,oo0") are put back as digits. A scanned page takes about 15 seconds; once all six
values are found, the remaining scanned pages are skipped (with a note). Values read this way get a note asking ops
to check them against the PDF. Tested on scanned copies of the two real Singapore sample PIs (light, rough, 2 and
4 degree tilted versions): 12 of 12 values in each (`tests/pi-extract/check-ocr.mjs` and `check-browser.cjs`).
Poor, blurred or handwritten scans can still misread a value. Needs a browser from 2021 or later (WebAssembly SIMD).
The text is read in the browser with pdf.js (nothing is sent anywhere), key fields are matched by label rules in
`web/src/lib/piExtract.ts`, ops check and correct every value side by side, then export an Excel comparison with
ExcelJS (a Comparison sheet plus a Sources sheet showing where each value came from and what was changed by hand).
The rules were tested only on made-up sample PIs. Real insurer PIs will need per-insurer rules (`INSURER_RULES`).
There is no AI fallback.

## Stack

| Part | Choice |
|---|---|
| Front end | React + TypeScript (Vite) in `web/` |
| Database, login, files | Supabase (PostgreSQL with row-level security, Auth, Storage) in `supabase/` |
| Sign-in | Email and password. Admins create accounts on the Admin page (through the `admin-create-user` server function, so no secret key in the browser); public sign-up is off. Users change their password under Account. There is no "Forgot password?" on the sign-in page: an admin resets it (Admin > Users > Reset Password) and the person must choose their own password at the next sign-in |
| Hosting | Cloudflare Pages for `web/`, Supabase project in Singapore (ap-southeast-1) |

## Run it on your computer

You need Node.js 20+ and Docker Desktop running.

```bash
npm install                 # installs the Supabase CLI
npx supabase start          # first run downloads the containers (a few minutes)
npx supabase status         # copy "API URL" and "anon key"

cd web
cp .env.example .env.local  # paste the API URL and anon key in
npm install
npm run dev                 # open http://127.0.0.1:5173
```

`npx supabase db reset` wipes the local database and reloads the sample data.

### Sample logins (password `password123`)

| Email | Role | Try this |
|---|---|---|
| introducer1@example.com | Introducer (Sam) | Submit a request, attach a file, see your clients |
| introducer2@example.com | Introducer (Dana) | Reply to a request that ops sent back |
| ops1@example.com | Ops (Olivia) | Pick up a request, upload PIs, complete it, drag cards |
| ops2@example.com | Ops (Omar) | See only your own work and the unassigned pool |
| bsd@example.com | BSD (Pat) | Backlog of everything, assign, remove |
| admin@example.com | Admin (Alex) | Users (add, import and export CSV), deadline settings, audit log |

## What the database enforces

These rules live in `supabase/migrations/` and hold even if someone bypasses the screens:

- Requests change only through database functions (`create_request`, `claim_request`, `assign_request`,
  `change_status`, `resubmit_request`, `remove_request`, ...). Nobody can edit the status directly.
- Client name and contact are readable only by the introducer who submitted the request. Ops, BSD and admins never see them.
- An introducer sees only their own requests. Ops see the unassigned pool and their own assignments. BSD see all. Admins see none.
- Internal comments and internal events never reach introducers. PIs reach the introducer only once the request is completed.
- Introducers cannot read the priority, due time or paused clock of a request: the app reads requests through the `request_list`
  view, which returns those fields only to ops and BSD, and introducers cannot read those columns of `pi_requests` at all.
- Sending back or removing needs a reason. Completing needs at least one uploaded PI. Only BSD assign, reassign and remove. Only admins manage users, change settings and read the audit log.
- Deactivated users see nothing. Removal keeps the record. Every status change, assignment, removal, document view
  and user change is written to an append-only audit log.

## Tests

```bash
PGURL=postgres://user:password@127.0.0.1:5432/postgres npm run test:db   # access-rule tests on plain PostgreSQL
```

`tests/e2e/` holds the browser walkthrough (74 checks) that was used to verify the full flow; see its README.

## Put it online (sample data only)

1. Supabase: follow `supabase/cloud/README.md` (about 15 minutes, Singapore region).
2. Cloudflare Pages: connect the GitHub repo, leave **Root directory** empty, set **Build command** `npm run build`,
   **Output directory** `dist` (the root build installs and builds `web/` itself), and add the variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
   Then add the Pages URL in Supabase under Authentication, URL Configuration.
3. Search engines are told to stay away (`robots.txt`, a `noindex` tag and an `X-Robots-Tag` header), but this is
   not access control: the app itself requires login.

## Not done yet (before real client data)

- Phase 2: invite emails sent from the app (password-reset emails are done), deactivation review. (MFA skipped for now by decision.)
- Email alerts: on for introducers (section 6d of `supabase/cloud/README.md`); staff emails can be added via `EMAIL_ROLES`.
- PDF comparison: tune the rules on real PIs from each insurer, fill your own Excel template instead of the default layout, optional AI fallback (switchable off). (OCR for scanned PDFs is done.)
- Supabase Pro (backups, no pausing), sample users removed, MAS outsourcing assessment, PDPA review, compliance
  sign-off, and a professional security test. Make this GitHub repository private.
