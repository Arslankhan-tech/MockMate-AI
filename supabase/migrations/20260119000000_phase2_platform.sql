-- =====================================================================
-- MockMate — Phase 2 platform additions
-- Migration: 20260119000000_phase2_platform.sql
-- =====================================================================
-- Adds the pieces the Phase 2 feature set needs:
--
--   1. profiles.cgpa / profiles.active_backlogs  (student eligibility data)
--   2. public.notifications                       (in-app notification feed)
--   3. public.resume_analyses                     (persisted ATS history)
--   4. enforce_application_eligibility()          (server-authoritative
--      CGPA / backlog gate on job_applications, defence in depth below the
--      controller check)
--
-- PREREQUISITE: every earlier migration in this folder, in particular
--   20260101000000_init_mockmate_schema.sql  (profiles, campus_jobs,
--                                             job_applications, helpers)
--   20260117000000_student_college_verification.sql (profiles managed-column
--                                             trigger, college verification)
--
-- RERUN SAFETY: every statement is idempotent (IF NOT EXISTS /
-- CREATE OR REPLACE / DROP ... IF EXISTS), so the file can be re-applied after
-- a partial failure without duplicating objects or destroying data.
--
-- SECURITY MODEL (unchanged from Phase 1): every table is protected by Row
-- Level Security; role and college membership are read through SECURITY
-- DEFINER helpers and never trusted from the client. New tables follow the
-- same rule — a row is only reachable by its owner (and, where noted, by an
-- officer of the same college).
-- =====================================================================

-- ─────────────────────────────────────────────────────────────────────
-- GUARD: the base schema must exist before this file runs.
-- ─────────────────────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.job_applications') is null
     or to_regclass('public.campus_jobs') is null then
    raise exception
      'Migration 20260119000000 requires the base schema from 20260101000000.';
  end if;
end $$;

-- =====================================================================
-- 1. profiles: academic eligibility fields
-- =====================================================================
-- `cgpa` is stored on the 0–10 scale used by `campus_jobs.min_cgpa`.
-- `active_backlogs` is a non-negative count of currently uncleared backlogs.
-- Both are NULL-able: a student who has not supplied them is simply treated
-- as "not declared" by the eligibility layer, never as an automatic pass.

alter table public.profiles
  add column if not exists cgpa numeric(4,2);

alter table public.profiles
  add column if not exists active_backlogs integer;

-- Constraints are added separately and conditionally so re-running the file
-- does not fail on an already-present constraint.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_cgpa_range_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_cgpa_range_check
      check (cgpa is null or (cgpa >= 0 and cgpa <= 10));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_active_backlogs_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_active_backlogs_check
      check (active_backlogs is null or active_backlogs >= 0);
  end if;
end $$;

comment on column public.profiles.cgpa is
  'Student CGPA on the 0-10 scale. NULL means "not declared". Enforced against campus_jobs.min_cgpa on application.';
comment on column public.profiles.active_backlogs is
  'Number of currently active (uncleared) backlogs. NULL means "not declared". Enforced against campus_jobs.allowed_backlogs on application.';

-- =====================================================================
-- 2. notifications
-- =====================================================================
-- One row per notification per recipient. Payloads are small, non-sensitive
-- JSON blobs (ids + display labels only) — never tokens, emails of other
-- users, resume text, or interview transcripts.

create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  type        text not null check (type in (
                'application_submitted',
                'application_status_changed',
                'job_published',
                'interview_completed',
                'roadmap_generated',
                'practice_completed',
                'account_event'
              )),
  title       text not null check (char_length(title) between 1 and 160),
  body        text not null default '' check (char_length(body) <= 500),
  -- Small, non-sensitive metadata: ids and display labels only.
  payload     jsonb not null default '{}'::jsonb,
  link        text check (link is null or char_length(link) <= 200),
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);

-- Partial index: the unread badge only ever counts unread rows.
create index if not exists notifications_user_unread_idx
  on public.notifications (user_id)
  where read_at is null;

alter table public.notifications enable row level security;

-- Read: only your own notifications.
drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own
  on public.notifications for select
  to authenticated
  using (user_id = auth.uid());

-- Update: only your own notifications, and only to mark them read.
-- A recipient cannot rewrite title/body/type/payload of a delivered
-- notification because the trigger below pins every other column.
drop policy if exists notifications_update_own_read on public.notifications;
create policy notifications_update_own_read
  on public.notifications for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Delete: you may clear your own notification history.
drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_delete_own
  on public.notifications for delete
  to authenticated
  using (user_id = auth.uid());

-- Inserts are performed exclusively by the backend service role (which
-- bypasses RLS). No insert policy is granted to `authenticated` on purpose:
-- a student must not be able to fabricate notifications for another user.

-- Only `read_at` may change after insert. Everything else is immutable, so a
-- recipient marking a notification read cannot rewrite its contents.
create or replace function public.enforce_notification_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.id         is distinct from old.id
     or new.user_id  is distinct from old.user_id
     or new.type     is distinct from old.type
     or new.title    is distinct from old.title
     or new.body     is distinct from old.body
     or new.payload  is distinct from old.payload
     or new.link     is distinct from old.link
     or new.created_at is distinct from old.created_at then
    raise exception 'Only read_at may be updated on a notification.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists notifications_enforce_immutable on public.notifications;
create trigger notifications_enforce_immutable
  before update on public.notifications
  for each row execute function public.enforce_notification_immutable();

-- =====================================================================
-- 3. resume_analyses
-- =====================================================================
-- Persists the *result* of a resume analysis, never the resume itself.
-- `analysis` holds the validated ResumeAnalysis JSON the model returned;
-- `file_name` is the original upload name for display only. No raw resume
-- text, no file bytes, and no extracted keywords beyond the analysis JSON
-- are stored.

create table if not exists public.resume_analyses (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  job_id          uuid references public.campus_jobs (id) on delete set null,
  job_title       text check (job_title is null or char_length(job_title) <= 200),
  file_name       text check (file_name is null or char_length(file_name) <= 255),
  overall_score   integer not null check (overall_score >= 0 and overall_score <= 100),
  ats_score       integer check (ats_score is null or (ats_score >= 0 and ats_score <= 100)),
  -- The validated analysis document. Bounded so a malformed response cannot
  -- grow a row without limit.
  analysis        jsonb not null,
  created_at      timestamptz not null default now()
);

-- Guard: keep the stored analysis document small (the validated shape is a
-- few kilobytes; 64 kB is a generous ceiling).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'resume_analyses_analysis_size_check'
      and conrelid = 'public.resume_analyses'::regclass
  ) then
    alter table public.resume_analyses
      add constraint resume_analyses_analysis_size_check
      check (pg_column_size(analysis) <= 65536);
  end if;
end $$;

create index if not exists resume_analyses_user_created_idx
  on public.resume_analyses (user_id, created_at desc);

create index if not exists resume_analyses_job_idx
  on public.resume_analyses (job_id)
  where job_id is not null;

alter table public.resume_analyses enable row level security;

-- Read / insert / delete are owner-scoped. There is deliberately no officer
-- policy: a placement officer has no reason to read a student's resume
-- analysis, and Phase 2 requires that there is no cross-user access.
drop policy if exists resume_analyses_select_own on public.resume_analyses;
create policy resume_analyses_select_own
  on public.resume_analyses for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists resume_analyses_insert_own on public.resume_analyses;
create policy resume_analyses_insert_own
  on public.resume_analyses for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists resume_analyses_delete_own on public.resume_analyses;
create policy resume_analyses_delete_own
  on public.resume_analyses for delete
  to authenticated
  using (user_id = auth.uid());

-- No update policy: a stored analysis is an immutable historical record. A
-- new analysis is a new row.

-- =====================================================================
-- 4. Server-authoritative application eligibility
-- =====================================================================
-- The controller performs the same checks so it can return friendly,
-- specific error codes. This trigger is the second gate: even if a client
-- bypasses the API (or a future controller forgets a check), the database
-- refuses an ineligible application.
--
-- Rules (all evaluated against the *stored* profile, never the request):
--   * job.min_cgpa > 0 and profile.cgpa is null      -> reject (undeclared)
--   * profile.cgpa < job.min_cgpa                    -> reject
--   * profile.active_backlogs > job.allowed_backlogs -> reject
--   * profile.active_backlogs is null and
--     job.allowed_backlogs = 0                       -> reject (undeclared)
--
-- SQLSTATE 42501 is already mapped to HTTP 403 `not_eligible` by the apply
-- controller, so a rejected insert surfaces as a clean 403, not a 500.

create or replace function public.enforce_application_eligibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  job_min_cgpa     numeric(4,2);
  job_backlogs     integer;
  student_cgpa     numeric(4,2);
  student_backlogs integer;
begin
  select j.min_cgpa, j.allowed_backlogs
    into job_min_cgpa, job_backlogs
    from public.campus_jobs j
   where j.id = new.job_id;

  -- Missing job row is handled by the FK; nothing to enforce here.
  if not found then
    return new;
  end if;

  select p.cgpa, p.active_backlogs
    into student_cgpa, student_backlogs
    from public.profiles p
   where p.id = new.student_id;

  if not found then
    return new;
  end if;

  if job_min_cgpa is not null and job_min_cgpa > 0 then
    if student_cgpa is null then
      raise exception 'Declare your CGPA before applying to this job.'
        using errcode = '42501';
    end if;
    if student_cgpa < job_min_cgpa then
      raise exception 'Your CGPA does not meet this job''s minimum.'
        using errcode = '42501';
    end if;
  end if;

  if job_backlogs is not null then
    if student_backlogs is null then
      if job_backlogs = 0 then
        raise exception 'Declare your active backlog count before applying to this job.'
          using errcode = '42501';
      end if;
    elsif student_backlogs > job_backlogs then
      raise exception 'You have more active backlogs than this job allows.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists job_applications_enforce_eligibility on public.job_applications;
create trigger job_applications_enforce_eligibility
  before insert on public.job_applications
  for each row execute function public.enforce_application_eligibility();

-- =====================================================================
-- 5. Keep the managed-column trigger aware of the new student fields
-- =====================================================================
-- `enforce_profile_managed_columns()` (20260117) freezes role / college /
-- verification columns for non-admin callers. The new academic columns are
-- ordinary student-editable fields, so nothing needs to change there — but a
-- student must not be able to set them on *another* profile. The existing
-- `profiles_update_self` policy already restricts updates to the caller's own
-- row, and the backend validator restricts which columns are sent at all.
-- Nothing further to add; this comment records the reasoning.

-- =====================================================================
-- 6. Grants
-- =====================================================================
-- `authenticated` needs table privileges; RLS still decides row visibility.
grant select, insert, update, delete on public.notifications    to authenticated;
grant select, insert, delete         on public.resume_analyses  to authenticated;
