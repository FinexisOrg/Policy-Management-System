# Email alerts

Switched on for introducers on 2 Dec 2026 (Kumar): an email when their PIs are ready, or a request is sent back or
reopened. The function is now `supabase/functions/notify-email/index.ts`, and the setup steps are in
`supabase/cloud/README.md`, section "6d. Email alerts for introducers". Staff (ops, BSD, admin) get no emails for now;
the function's `EMAIL_ROLES` secret can add them later.
