# Set up the hosted Supabase project (about 15 minutes)

No Docker or command line needed except for step 7. Use made-up data only until the go-live checklist in the main README is done.

## 1. Create the project
1. Sign in at supabase.com and click **New project**.
2. Name: `pi-tracker`. Region: **Southeast Asia (Singapore)**. Plan: **Free** for now.
3. Set a strong database password and keep it in a password manager.
4. Wait about 2 minutes for the project to start.

(Reusing an existing project? Run `0-check-existing-project.sql` first and send Claude a screenshot. If you already ran
the old approval-flow setup on it, run `0-clear-old-prototype.sql` once, which deletes that prototype's data.)

## 2. Create the tables and access rules
1. Left menu: **SQL Editor** → **New query**.
2. Paste the whole of `1-setup.sql` and click **Run**. You should see "Success. No rows returned".
3. **Already ran an earlier `1-setup.sql`?** Don't run it again. Run the upgrade files you haven't run yet, in order
   (a new project set up with today's `1-setup.sql` needs none of them). See also `docs/HANDOVER.md`, section 4:
   - `1b-upgrade.sql` (9 Nov: notifications, new workflow rules, tighter privacy)
   - `1c-upgrade.sql` (10 Nov: urgent flag, deadline settings, reopen, bulk assign, saved filters)
   - `1d-upgrade.sql` (11 Nov: urgent and due times hidden from introducers, overdue requests marked urgent automatically)
   - `1e-upgrade.sql` (12 Nov: separate Admin role). **Edit it first:** put the email of the login that should become
     Admin on the line marked `CHANGE THIS`. It stops without changing anything until you do.
   - `1f-upgrade.sql` (12 Nov: NRIC/FIN no longer collected). **Warning:** it permanently deletes every NRIC stored so far;
     client name and contact are kept. Export the request_clients table first if the firm must keep them.
   - `1g-upgrade.sql` (13 Nov: fixes "Direct deletion from storage tables is not allowed" when removing a file)
   - `1i-upgrade.sql` (14 Nov: module access, so an admin can switch modules on or off per role and per person).
     Nobody's access changes when you run it.
   - `1j-upgrade.sql` (15 Nov: PI pack). Introducers get one restricted PDF (the comparison, then the PIs) and never the
     Excel; "Mark completed" needs an up-to-date PI pack. Requests completed earlier keep their PI PDFs (Excel hidden).
   - `1k-upgrade.sql` (19 Nov: automatic deletion of requests overdue for more than 30 days). Running it deletes nothing;
     see step 6c to switch the daily run on.
   - `1l-upgrade.sql` (19 Nov: the request form asks for the client's date of birth, compulsory, instead of an age band).
     Existing requests keep their age band.
   - `1m-upgrade.sql` (20 Nov: teach a new insurer). Keeps the places the PI reader learns from saved comparisons
     (label words and positions only, never client values). Until you run it, comparisons save as before but nothing
     is learned.
   - `1n-upgrade.sql` (22 Nov: the PI reader learns more). It also learns values in year-by-year tables (e.g. the total
     premium on the policy term's row) and remembers when ops CORRECT one of its values, so the next PI of that insurer
     uses the taught place instead. Until you run it, the rest of the learning works as before.
   - `1o-upgrade.sql` (22 Nov: the PI reader remembers the NAs ops set per plan: no rider, no cash value, no campaign).
     Until you run it, everything else is learned as before.
   - `1p-upgrade.sql` (23 Nov: the new PI request form from the deck's wireframe 2, with the optional term product
     comparison, and the Knowledge Bank tables it reads products from). Deletes nothing: old requests keep their
     details. The compare pop-up lists only checked Knowledge Bank products; to try it before real products are added,
     run `3c-sample-products.sql` (6 made-up plans marked "(sample)"), and remove them later with
     `4c-remove-sample-products.sql`.
   - `1q-upgrade.sql` (23 Nov: the Knowledge Hub module with the Knowledge Bank screens: upload documents with versions
     and expiry dates, product records, and checking by a second person). Ops and BSD get the module the first time you
     run it; introducers only if an admin switches it on for them (they then see checked documents only). Files go to
     a new private storage bucket `kb-docs`, created by the script.
   - `1r-upgrade.sql` (23 Nov: the Product Comparison Matrix module: the Compare products pop-up as its own page,
     with "Add to PI request" by PI number). Introducers, ops and BSD get the module the first time you run it.
   - `1s-upgrade.sql` (25 Nov: more Knowledge Bank document types: Training material, Product Financing, Circulars,
     and Others, where the uploader types the name shown as the type; the insurer is optional for these four).
     Existing "Other" documents become "Others" named "Other". Until you run it, uploading still works with the old types
     only (the new ones are refused).
   - `1t-upgrade.sql` (25 Nov: no BSD check in the Knowledge Bank. A Product Summary or rate sheet you upload is read
     into a product record that Compare products finds straight away, tagged "Auto-read, not yet reviewed"; saving a
     record puts it in search at once; it is searchable only once its policy currency and entry ages are known).
     Changes and documents that were waiting for a check go live when you run it. Run it after 1s. Until you run it,
     uploads still work but products wait for a check as before.
   - `1u-upgrade.sql` (25 Nov: products are searchable without entry ages. Real Product Summaries often do not state
     them; such a product is marked "Entry ages not stated in the document" and the age filter skips it instead of
     leaving it out. Only the policy currency is still needed). Run it after 1t. Until you run it, those products stay
     out of search.
   - `1v-upgrade.sql` (25 Nov: 12 product categories, each Insurance (ins) or Investment (inv); every kind of plan,
     not only term plans, is read from an upload into a searchable product; only Product Summary, Rate sheet, Brochure
     and Product Financing documents are linked to a product). Run it after 1u. Until you run it, uploads of other
     plan types are kept as documents but make no product record, and the category lists show but are not saved.
   - `1w-upgrade.sql` (25 Nov: one Product field with the 12 categories under it; a document such as a bank's
     premium financing rates can belong to a whole category, e.g. "All Universal life incl. indexed (inv) products").
     Run it after 1v. Until you run it, uploads work but a category picked without a product is not saved.
   - `1x-upgrade.sql` (25 Nov: a 13th category, Premium financing (ins). A bank's Product Financing document (CIMB
     factsheet, iFAST monthly cost-of-funds sheet) is read into a Premium financing product record with its facts and
     cost-of-funds rates, and can be saved, edited and versioned like any record. Premium financing is not offered in
     Compare products for now. Product Financing documents filed under "All products" move to Premium financing).
     Run it after 1w. Until you run it, financing documents are kept as documents but make no product record.
   - `1y-upgrade.sql` (2 Dec: the board and backlog load about 200 times faster with many requests. The request list
     used to check each request's access rules one row at a time (about 5 seconds for 3,000 requests); it now works out
     who you are once per page load. Same rules: nobody sees more or less than before). Run it after 1x. Until you run
     it, the app still works, just slower once there are a few hundred requests.
   - `1z-upgrade.sql` (2 Dec: a Product Summary that does not state the entry ages gets 18 to 55, saved on the record and
     shown as "Assumed: 18 to 55 ... not stated in the document". The age filter in Compare products and the Product
     Comparison Matrix now uses it. Ages a document states, or that someone typed in, are never replaced. Also changes
     earlier uploads: records still marked "Entry ages not stated" go from the 18 to 65 placeholder to 18 to 55; nothing
     else is touched. The list at the end shows every record's entry ages). Run it after 1y. Until you run it, those
     records show 18 to 65 as assumed.
   - `1za-upgrade.sql` (3 Dec: the Knowledge Bank reader learns from your corrections. When ops or BSD save a product
     record read from a Product Summary, the reader remembers where each value they filled in or corrected sits in that
     document (label words only, never values) and reads the next Product Summary from that insurer with those places,
     tagged "Learned". It shares what it learns with the PI reader: product name, insurer, policy term and premium term
     places work on both. BSD sees and deletes places on Knowledge Hub > "What the reader learned"). Run it after 1z
     (needs 1m). Until you run it, records save as before but nothing is learned.
   - `1zb-upgrade.sql` (3 Dec: case preparation requests, and the PI form without "Client type". Introducers can submit a
     case preparation request with a preferred date at least 5 working days away (weekends and the Singapore public
     holidays in the new `public_holidays` table don't count; 2026 and 2027 are filled in, add 2028 when MOM publishes
     it). Ops or BSD confirm the appointment and mark the emailed case documents received. Run it after 1za. Until you
     run it, new PI requests fail with "Fill in client type" and case preparation is switched off).
   - `1zc-upgrade.sql` (3 Dec: "Save draft" on the case preparation form. Drafts are private to the introducer who
     saved them, listed under New request > Your drafts, and deleted after 30 days without a save. Run it after 1zb).
   - `1zd-upgrade.sql` (9 Dec: Admin > Document reader, Claude or the current reader for everyone. Run it after 1zc,
     then deploy the `claude-reader` function, 6f below. It starts on the current reader, so nothing changes until an
     admin saves a key and switches to Claude).
   - `1ze-upgrade.sql` (9 Dec: Quote requests, "Get Quote" on My Requests, same form as a PI request. Run it after
     1zd. Until you run it, submitting a quote fails with "Unknown request type").
   - `1zf-upgrade.sql` (10 Dec: the document reader remembers, per plan, the main values its documents do not show and a
     Knowledge Bank product's plan type, so the next document of that plan needs no Claude. Run it after 1ze. Until you
     run it, everything works; those two are just not remembered).
   - `1zg-upgrade.sql` (9 Dec: removes the planned modules Introducer Intelligence, Content Studio and LinkedIn Outreach,
     with their role defaults and per-person switches. Run it after 1zf. Until you run it, the app already hides them).
   - `1zh-upgrade.sql` (10 Dec: the Claude document reader keeps each answer 14 days, so a document read again, such as a
     request page opened again, costs nothing. Run it after 1zg, and deploy the updated `claude-reader` function, 6f.
     Until you run it, everything works; every reading is just paid again).
   - `1zi-upgrade.sql` (10 Dec: the reader remembers more of a new layout after one confirmed save: values inside
     sentences, numbers written 1.500.000 or 1 131,00, words in other languages, the policy currency, Terminal Illness and
     Accidental Death. Run it after 1zf. Until you run it, everything works; those places are just not saved).
   - `check-why-not-in-matrix.sql` (read only, changes nothing): one row per product document with its product record,
     whether it is in the Product Comparison Matrix, and why not (no record made, policy currency not found, out of date,
     financing ...). The Documents tab shows the same reason under each document's status.

   **Not sure which ones you have run?** Paste `check-what-is-applied.sql` into a new query and Run. It only reads and
   changes nothing. It shows `yes` or `NO` for every upgrade above (and the 5 / 5b schedules). Run the `NO` ones in
   the order listed, starting from the first `NO`.

   **Never re-run an older upgrade after a newer one.** Each upgrade replaces database functions with its own version,
   so re-running an older file puts older functions back (for example, running `1f` again after `1l` takes the date of
   birth back out of the request form). If you are unsure, use the check query instead of re-running files.

   **Do not run `1h-undo-new-form.sql`.** It is not part of the upgrade order. It only undoes the withdrawn
   `1h-upgrade.sql` (11-12 Nov 2026) and drops the date of birth and the new request form's fields, so it would break a
   project that has had `1l` or later. It stops without changing anything when 1h never ran, but run it only if the
   check query's "1h-undo needed?" row says YES, and then ask for help first.
4. Run each file once only. If it fails part-way nothing is saved (it runs as one transaction); send the error.

## 3. Lock down sign-up
1. **Authentication** → **Sign In / Providers**: keep Email enabled, turn **off** "Allow new users to sign up".
2. **Authentication** → **URL Configuration**: Site URL `http://localhost:5173`. Add your Cloudflare Pages URL later.

## 4. Add yourself and testers
**Authentication** → **Users** → **Add user** → **Create new user**. Enter the email and a password and tick
**Auto Confirm User**. You only need to do this for yourself (the first admin); once step 4b is done, an admin can add
everyone else from the website.

## Roles
- **Introducer** submits PI requests and sees only their own.
- **Ops** picks up requests, uploads PIs, compares them.
- **BSD** sees every request, assigns, reassigns, bulk assigns, removes and reopens requests.
- **Admin** manages the system: adds users (one by one or from a CSV file), changes roles, deactivates people,
  sets the deadline and reads the audit log. Admin does not see requests or client details.
One role per login.

## 5. Give people roles
New query → paste `2-assign-roles.sql`, change the emails, names and roles, **Run**. The result lists everyone.
Until this step a new user sees "Waiting for access". Afterwards, an admin can change roles from the Admin page.

## 4b. Let admins create users from the website (about 5 minutes, once)
Creating a login needs Supabase's secret key, which must never be in the web app. So the website asks a small
server function, `admin-create-user`, which runs on Supabase, checks the caller is an active admin user, creates the
login and sets the role. No command line needed:
1. Left menu: **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. Name it exactly `admin-create-user`.
3. Delete the example code, paste the whole of `supabase/functions/admin-create-user/index.ts`, click **Deploy**.
4. Sign in as an admin → **Admin** → **Users and roles** → **Add a user**. Pick the role, keep or change the suggested
   temporary password, **Create user**, and pass the email and password to the person privately. They can change
   the password under **Account** (top right) after signing in.

If **Create user** says "Invalid JWT" or "Unauthorized", open the function's **Details** and turn off
**Verify JWT** (the function checks the caller's sign-in itself), then try again.
Command-line alternative: `npx supabase functions deploy admin-create-user --project-ref <ref>`.

**Reset password** (Admin → Users and roles, a button on each person's row) uses the same function. It sets the
person's password to `Finexis2026!`, shows it to the admin, and makes the person choose their own password the next
time they sign in. The audit log records who reset whose password, never the password. Added 10 Dec 2026: if your
function was deployed before then, open it in **Edge Functions**, paste the whole of the new `index.ts` again and click
**Deploy** (no SQL needed). Until then the button says the function needs redeploying.

## 6. (Optional) Load sample requests
Run `3-sample-data.sql` after step 5. `4-remove-sample-data.sql` removes them again.

## 6a. (Optional) 20 fake sample users with 3 requests each per introducer
`3b-sample-users.sql` adds 5 introducers, 5 ops, 5 bsd and 5 admin users (`sample.introducer1@example.com` …
`sample.bsd5@example.com`, `sample.admin1@example.com` … `sample.admin5@example.com`, all named "[Sample] …") and
3 requests for each sample introducer (one waiting, one in progress with a sample ops user, one completed).
**First change `sample_password` near the top**; the script refuses to run until you do. All 20 share that password
and five are admins, so pick a strong one. Already ran it before 12 Nov? Run it again to add the 5 admins
(users that exist are skipped).
`4b-remove-sample-users.sql` removes all of them (admins included) and their requests again (real users and requests are kept).
Remove them before any real client data goes in.

## 6b. (Optional) Deadline checks on a schedule
Run `5-schedule-deadline-checks.sql` once. It checks deadlines every 15 minutes, so "due soon" and "overdue" notices
arrive even when nobody has the app open.

## 6c. Automatic deletion of long-overdue requests (about 10 minutes, once)
An open request (submitted, assigned, in progress, or sent back with the clock running) whose due time passed more than
30 days ago is **deleted for good** once a day at 3 AM Singapore time: the request, its client details, comments, history,
files, PI comparison and PI pack. Completed and removed requests are never deleted, nor are sent-back requests while
their clock is paused. The audit log keeps one line per deleted request (its reference, status and how late it was;
no client details), shown as done by "System". An admin changes the number of days, or switches it off, under
**Admin → Deadline settings**, which also lists exactly which requests would be deleted now.

1. Run `1k-upgrade.sql` (step 2) if you haven't. Nothing is deleted yet.
2. Deploy the file clean-up function (Supabase does not let SQL delete stored files, so this function removes them with
   the Storage API): **Edge Functions** → **Deploy a new function** → **Via Editor**, name it exactly `cleanup-deleted-files`,
   paste the whole of `supabase/functions/cleanup-deleted-files/index.ts`, **Deploy**. Then open its **Details** and turn
   **off** "Verify JWT" (the schedule calls it without a key; it takes no input and can only remove files of requests
   that are already deleted).
3. Sign in as an admin → **Admin → Deadline settings** and check the **Preview** list. These are the requests the first
   run will delete. Untick "Delete long-overdue requests automatically" and **Save** if you are not ready.
4. Open `5b-schedule-auto-delete.sql`, replace `YOUR-PROJECT-REF` everywhere (Find and replace, "Replace all") with your
   project reference (the part before `.supabase.co` in the Project URL), paste it into SQL Editor and **Run**. The result
   lists two jobs. If "create extension" fails: **Database → Extensions**, switch on `pg_cron` and `pg_net`, run it again.

Admins can also press **Delete these now** on that page instead of waiting for the night. A note there shows if files
of deleted requests are still waiting to be removed (nobody can open them; **Remove now** retries).
Command-line alternative for step 2: `npx supabase functions deploy cleanup-deleted-files --no-verify-jwt --project-ref <ref>`.

## 6d. Email alerts for introducers (about 20 minutes, once)
Introducers get an email when their PIs are ready, or when a request is sent back or reopened, so they need not sign
in to check. Staff get no emails. Each introducer can switch them off on their Notifications page.

The email holds only the PI number (for example "PI-00012 was sent back to you. Sign in to see what to change") and a
link. It never holds client names, contact details, dates of birth or the send-back reason (which ops type and could
mention a client): the introducer reads those after signing in.

How it works: a new notice in the `notifications` table → a Supabase **Database Webhook** → the **notify-email** Edge
Function → **Resend** sends the email. (Edge Functions cannot use ordinary SMTP, so an email API is used.)

> **PDPA / MAS:** Resend is a US service. It sees each introducer's email address and the PI numbers, never client
> data. Add it to the outsourcing / PDPA review before real users. If you prefer a provider in Singapore (for example
> Amazon SES in ap-southeast-1) or one you already use, ask Claude to switch the function.

1. **Resend:** sign up at resend.com. **Domains → Add domain**: a domain or subdomain you control (for example
   `alerts.yourfirm.sg`); add the DNS records it shows and wait until it says Verified. **API Keys → Create API key**
   with "Sending access" and copy it.
2. **Deploy the function:** Supabase → **Edge Functions → Deploy a new function → Via Editor**. Name it `notify-email`,
   replace the sample code with the whole of `supabase/functions/notify-email/index.ts`, **Deploy**. Turn **off**
   "Verify JWT" for it (the webhook proves itself with its own secret instead).
3. **Secrets** (Edge Functions → Secrets), add:
   - `RESEND_API_KEY` = the key from step 1
   - `EMAIL_FROM` = `PWS Service Hub <alerts@alerts.yourfirm.sg>` (an address on the verified domain)
   - `APP_URL` = `https://policy-management-systems.pages.dev` (your Cloudflare Pages address)
   - `WEBHOOK_SECRET` = a long random text (make one with a password manager)
4. **Webhook:** **Database → Webhooks → Create a new hook** (enable webhooks first if asked). Name `notify-email`,
   table `notifications`, events **Insert** only, type **Supabase Edge Functions**, function `notify-email`, method
   POST, timeout 5000 ms. Under HTTP Headers **add** `x-webhook-secret` with the same value as `WEBHOOK_SECRET`.
   **Create webhook**.
5. **Test:** as ops, send one of a test introducer's requests back (use an introducer account whose email you can
   read). The email should arrive within a minute. If not, **Edge Functions → notify-email → Logs** shows why: 401 =
   the secret in the webhook and the function differ; "not configured" = a secret is missing; "no emails for the ops
   role" = that account is not an introducer; Resend errors show their own message (often: domain not verified yet).

Optional, same provider: **Authentication → Emails → SMTP Settings**, custom SMTP host `smtp.resend.com`, port `465`,
user `resend`, password = the Resend API key, sender = the `EMAIL_FROM` address. Supabase's own "Forgot your password"
emails then come from your domain too, without Supabase's low hourly limit.

## 6e. Password reset links (optional; no SQL)
Since 14 Dec 2026 the sign-in page has **no "Forgot password?"**: only an admin resets a password (Admin > Users >
Reset Password), and the person must choose their own password at the next sign-in. Nothing below is needed for that.
The app still opens a Supabase reset link at `/reset-password` (for example one sent from Supabase's own
Authentication > Users page): the link works once, expires after an hour, and the user must save a new password
before the rest of the app opens. The steps below only matter if you send such links.

1. **Authentication → URL Configuration**:
   - **Site URL**: `https://policy-management-systems.pages.dev`
   - **Redirect URLs** → **Add URL**, add both:
     - `https://policy-management-systems.pages.dev/**` (the live site; the link goes to `/reset-password`)
     - `https://*.policy-management-systems.pages.dev/**` (Cloudflare preview builds, for testing a pull request)
     - For a local copy, also `http://localhost:5173/**`.
   Without these, the link sends people to the Site URL instead (it still works there, but a preview can't be tested).
2. **Authentication → Emails → Templates → Reset Password** (optional): change the subject to e.g.
   "Reset your PWS Service Hub password". Keep `{{ .ConfirmationURL }}` in the message; never add client details.
3. **Email sender.** Until you choose an email provider, Supabase's built-in sender is used. It is only meant for
   testing: a handful of emails an hour for the whole project, and it may only send to your team's own addresses.
   Before giving accounts to introducers, point **Authentication → Emails → SMTP Settings** at a real provider
   (Resend, Brevo, Amazon SES or Microsoft 365: host, port, user, password and a sender address on your domain).
   No code change is needed. Then raise **Authentication → Rate Limits → emails sent per hour** to suit.
4. **Test:** send yourself a reset link from Authentication > Users, open it, set a new password, and sign in with it.

## 6f. Claude document reader (about 10 minutes, once)
Admin > **Document reader** switches how every PI and Knowledge Bank document is read, for everyone: the current
reader (in the browser) or Claude. Claude needs an API key from the Claude Console and a small server function,
`claude-reader`, which keeps the keys (encrypted, never sent back to a browser) and calls Anthropic.
1. Run `1zd-upgrade.sql` (step 2) if you have not.
2. **Edge Functions** → **Deploy a new function** → **Via Editor**, name it exactly `claude-reader`, paste the whole of
   `supabase/functions/claude-reader/index.ts`, **Deploy**. Keep **Verify JWT** on.
3. Optional, recommended: **Edge Functions** → **Secrets** → add `READER_SECRET` with a long random value (for example
   from a password manager). Keys are encrypted with it. Without it the service role key is used; if you ever change
   either, save the API keys again on the Document reader page.
4. In the Claude Console (console.anthropic.com): **API keys** → **Create key**. It starts with `sk-ant-api`. Claude Code
   sign-in tokens (`sk-ant-oat...`) are refused: Anthropic does not allow them in other apps. A second key, for
   example from another Console workspace, can be added as a backup. Set a spending limit in the Console too.
5. Sign in as an admin → **Admin** → **Document reader**: paste the key under **Main key** → **Save key** (it is tested
   first). Choose **Claude**, a model (Haiku 5.5 or Sonnet 5.5) and a monthly limit → **Save**. Every PI and Knowledge
   Bank document is still read by the current reader first; only when it does not recognise one (on a PI, fewer than 4 of
   the 7 main values read; on a Product Summary, no name, insurer, plan type or currency, or under half the key facts; a
   rate sheet with no rates) is it sent to Claude, which fills only what the current reader left blank (tagged "Claude").
   Saving the checked result teaches the current reader where those values sit, so the next document of that layout
   may need no Claude. If Claude cannot read a document, the current reader's values are used and a note says so.
6. To go back: choose **Current reader** → **Save**.

Command-line alternative for step 2: `npx supabase functions deploy claude-reader --project-ref <ref>`.

## 7. Connect the web app
**Project Settings** → **API** (or the **Connect** button): copy the **Project URL** and the **anon / publishable** key.
Never put the `service_role` / secret key in the web app.
```bash
cd web
cp .env.example .env.local     # paste the Project URL and anon key
npm install
npm run dev                    # open http://localhost:5173 and sign in
```

## Notes
- Free projects pause after about a week without use and have no backups. Move to Pro before real data.
- Password reset emails use Supabase's built-in sender, which is rate-limited. Set up your own email (SMTP) before
  giving accounts to introducers (step 6e).
- Future database changes come as new files in `supabase/migrations/`. Apply them by pasting into the SQL Editor,
  or from the command line with `npx supabase link --project-ref <ref>` and `npx supabase db push`.
