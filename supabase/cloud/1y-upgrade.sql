-- UPGRADE for a project that already ran 1x-upgrade.sql. Paste the whole file into SQL Editor and Run once.
-- Deletes nothing. Safe to run again. Makes the board and backlog load fast with many requests (same access rules).

begin;
-- Faster request list (2 Dec 2026 benchmark). The view used to ask can_view_request(id) for every row, and that
-- function looks up the user's role and module access again each time: about 1.6 ms a row, so 3,000 requests took
-- about 5 seconds to list. Now the user's identity and roles are worked out ONCE per query (the "me" row) and each
-- request is checked against them: the same rule as can_view_request, about 200 times faster (26 ms for 3,000).
-- KEEP IN STEP with public.can_view_request (the database tests compare the two for every sample user).
-- Same columns in the same order as before, so nothing else changes.
create or replace view public.request_list with (security_barrier = true) as
with me as materialized (
  select auth.uid() as uid, public.is_active_user() as active,
         public.has_role('introducer') as intro, public.has_role('ops') as ops, public.has_role('bsd') as bsd
)
select r.id, r.ref, r.introducer_id, r.status, r.assignee_id, r.plan_category, r.product, r.age_band, r.gender, r.smoker,
       r.coverage_term, r.sum_assured_band, r.premium_type, r.ci_benefit, r.remarks, r.status_reason,
       r.submitted_at, r.completed_at, r.created_at, r.updated_at,
       case when me.ops or me.bsd then
         case when r.priority = 'urgent' or public.is_overdue(r.status, r.due_at, r.paused_at) then 'urgent' else 'normal' end
       end as priority,
       case when me.ops or me.bsd then
         (r.priority = 'urgent' and r.urgent_auto) or (r.priority = 'normal' and public.is_overdue(r.status, r.due_at, r.paused_at))
       end as urgent_auto,
       case when me.ops or me.bsd then r.due_at end as due_at,
       case when me.ops or me.bsd then r.paused_at end as paused_at,
       r.date_of_birth,
       r.client_type, r.residency, r.nationality, r.insurer, r.plan_name, r.plan_kb_id, r.currency, r.amount_basis, r.amount,
       r.compare_term, r.compare_product_1, r.compare_kb_1, r.compare_product_2, r.compare_kb_2
  from public.pi_requests r
  cross join me
 where me.active and (
         (r.introducer_id = me.uid and me.intro)
         or me.bsd
         or (me.ops and (r.assignee_id = me.uid or (r.assignee_id is null and r.status = 'submitted')))
       );

-- The board asks for open requests plus recently completed ones, newest first.
create index if not exists pi_requests_submitted_at_idx on public.pi_requests (submitted_at desc);
create index if not exists pi_requests_completed_at_idx on public.pi_requests (completed_at);

commit;
