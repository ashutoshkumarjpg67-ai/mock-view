-- Mock View — Supabase schema (idempotent: safe on new project or upgrade)
-- Auth: email/password. Admin (content manager) = ashutoshkumarjpg67@gmail.com
-- Role is NEVER client-set: signup creates a normal user; admin is decided
-- server-side by the verified JWT email in RLS / RPC checks below.
-- Answer key is never sent to normal users before submit: questions table is
-- admin-readable only; normal users read published questions via list_questions()
-- (no answer / explanation) and get server-side scoring via submit_attempt().
-- No anon access anywhere.

create extension if not exists pgcrypto;

-- ==================== TABLES ====================

create table if not exists public.publications (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.sections (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('foundation','category','job')),
  parent_id uuid references public.sections(id) on delete set null,
  name text not null,
  publication_id uuid references public.publications(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.topics (
  id uuid primary key default gen_random_uuid(),
  section_id uuid not null references public.sections(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references public.topics(id) on delete cascade,
  question text not null,
  question_hi text not null default '',
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  options_hi jsonb check (options_hi is null or (jsonb_typeof(options_hi) = 'array' and jsonb_array_length(options_hi) = 4)),
  answer int not null check (answer between 0 and 3),
  explanation text not null default '',
  explanation_hi text not null default '',
  topic_tag text not null default '',
  source text not null default '',
  difficulty text not null default 'medium' check (difficulty in ('easy','medium','hard')),
  status text not null default 'published' check (status in ('draft','review','approved','published')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Safe column upgrades for existing installations
alter table public.questions add column if not exists question_hi text not null default '';
alter table public.questions add column if not exists options_hi jsonb;
alter table public.questions add column if not exists explanation_hi text not null default '';
alter table public.questions add column if not exists difficulty text not null default 'medium';
alter table public.questions add column if not exists status text not null default 'published';
alter table public.questions add column if not exists updated_at timestamptz not null default now();

-- Configured mock tests (per-test marks, negative marking, duration, type; no hardcoded exam patterns)
create table if not exists public.mock_tests (
  id uuid primary key default gen_random_uuid(),
  section_id uuid not null references public.sections(id) on delete cascade,
  topic_id uuid references public.topics(id) on delete set null,
  title text not null,
  test_type text not null default 'full_mock'
    check (test_type in ('full_mock','pyq','sectional','chapter','topic','subject')),
  pyq_year int check (pyq_year is null or pyq_year between 1990 and 2100),
  duration_mins int not null default 30 check (duration_mins between 1 and 300),
  marks_per_q numeric not null default 1 check (marks_per_q > 0 and marks_per_q <= 20),
  neg_mark numeric not null default 0 check (neg_mark >= 0 and neg_mark <= 10),
  question_limit int not null default 25 check (question_limit between 1 and 500),
  question_ids jsonb not null default '[]'::jsonb check (jsonb_typeof(question_ids) = 'array'),
  instructions text not null default '',
  status text not null default 'draft' check (status in ('draft','published')),
  is_featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  test_id uuid references public.mock_tests(id) on delete set null,
  test_type text not null default 'custom',
  section_name text not null,
  topic_name text not null,
  mode text not null default 'exam' check (mode in ('exam','practice')),
  status text not null default 'in_progress' check (status in ('in_progress','submitted')),
  question_ids jsonb not null default '[]'::jsonb,
  answers jsonb not null default '[]'::jsonb,
  state jsonb not null default '{}'::jsonb,
  total int not null default 0,
  correct int not null default 0,
  wrong int not null default 0,
  skipped int not null default 0,
  score_pct int not null default 0,
  marks numeric,
  max_marks numeric,
  neg_mark numeric not null default 0,
  marks_per_q numeric not null default 1,
  accuracy int,
  time_sec int not null default 0,
  review jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  ends_at timestamptz,
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.attempts add column if not exists test_id uuid references public.mock_tests(id) on delete set null;
alter table public.attempts add column if not exists test_type text not null default 'custom';
alter table public.attempts add column if not exists state jsonb not null default '{}'::jsonb;

create table if not exists public.attempt_answers (
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  picked int not null default -1,
  is_correct boolean,
  primary key (attempt_id, question_id)
);

create table if not exists public.bookmarks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

create table if not exists public.question_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  reason text not null,
  status text not null default 'open' check (status in ('open','resolved','dismissed')),
  admin_note text not null default '',
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.question_reports add column if not exists status text not null default 'open';
alter table public.question_reports add column if not exists admin_note text not null default '';
alter table public.question_reports add column if not exists resolved_at timestamptz;
alter table public.question_reports add column if not exists resolved_by uuid references auth.users(id) on delete set null;

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  actor_email text not null default '',
  action text not null,
  entity_type text not null,
  entity_id text not null default '',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ==================== INDEXES ====================

-- Uniqueness (scoped by parent_id for jobs so SSC GD / CDS can exist under multiple categories)
create unique index if not exists publications_name_unique_idx
  on public.publications (lower(name));
create unique index if not exists sections_category_name_unique_idx
  on public.sections (lower(name)) where kind = 'category';
drop index if exists public.sections_job_name_unique_idx;
create unique index if not exists sections_job_parent_name_unique_idx
  on public.sections (coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where kind = 'job';
create unique index if not exists sections_book_name_unique_idx
  on public.sections (publication_id, lower(name)) where kind = 'book';
create unique index if not exists topics_section_name_unique_idx
  on public.topics (section_id, lower(name));

-- Foreign key and query-path indexes
create index if not exists idx_sections_parent on public.sections(parent_id);
create index if not exists idx_sections_pub on public.sections(publication_id);
create index if not exists idx_topics_section on public.topics(section_id);
create index if not exists idx_questions_topic on public.questions(topic_id);
create index if not exists idx_questions_topic_status on public.questions(topic_id, status);
create index if not exists idx_questions_status on public.questions(status);
create index if not exists idx_mock_tests_section_status on public.mock_tests(section_id, status);
create index if not exists idx_mock_tests_topic on public.mock_tests(topic_id);
create index if not exists idx_attempts_user on public.attempts(user_id, created_at desc);
create index if not exists idx_attempts_user_status on public.attempts(user_id, status);
create index if not exists idx_attempts_test on public.attempts(test_id);
create index if not exists idx_attempt_answers_question on public.attempt_answers(question_id);
create index if not exists idx_bookmarks_question on public.bookmarks(question_id);
create index if not exists idx_reports_status on public.question_reports(status, created_at desc);
create index if not exists idx_reports_question on public.question_reports(question_id);
create index if not exists idx_reports_user on public.question_reports(user_id);
create index if not exists idx_audit_logs_created on public.audit_logs(created_at desc);
create index if not exists idx_audit_logs_actor on public.audit_logs(actor_id);

-- ==================== GRANTS & RLS ====================

-- Explicitly close all anon/public table access (RLS + grants both enforced)
revoke all on table public.publications, public.sections, public.topics,
  public.questions, public.mock_tests, public.attempts, public.attempt_answers,
  public.bookmarks, public.question_reports, public.audit_logs from public, anon;

grant select, insert, update, delete on table public.publications,
  public.sections, public.topics, public.questions, public.mock_tests,
  public.bookmarks to authenticated;
grant select, insert, update on table public.question_reports to authenticated;
grant select, insert on table public.audit_logs to authenticated;
grant select on table public.attempts, public.attempt_answers to authenticated;
revoke insert, update, delete on public.attempts, public.attempt_answers from authenticated;
revoke update, delete on public.audit_logs from authenticated;

alter table public.publications     enable row level security;
alter table public.sections         enable row level security;
alter table public.topics           enable row level security;
alter table public.questions        enable row level security;
alter table public.mock_tests       enable row level security;
alter table public.attempts         enable row level security;
alter table public.attempt_answers  enable row level security;
alter table public.bookmarks        enable row level security;
alter table public.question_reports enable row level security;
alter table public.audit_logs       enable row level security;

-- Verified JWT email check only (never user_metadata)
create or replace function public.is_admin() returns boolean
language sql stable set search_path = '' as $$
  select lower(coalesce((select auth.jwt() ->> 'email'), '')) = 'ashutoshkumarjpg67@gmail.com'
$$;

-- Structure tables: authenticated read, admin-only write (split policies avoid duplicate select evaluation)
do $$
declare t text;
begin
  foreach t in array array['publications','sections','topics'] loop
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('drop policy if exists %I_insert on public.%I', t, t);
    execute format('drop policy if exists %I_update on public.%I', t, t);
    execute format('drop policy if exists %I_delete on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated using (true)', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated with check ((select public.is_admin()))', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated using ((select public.is_admin()))', t, t);
  end loop;
end $$;

-- Mock tests: students read published only; admin full access
drop policy if exists mock_tests_read on public.mock_tests;
drop policy if exists mock_tests_insert on public.mock_tests;
drop policy if exists mock_tests_update on public.mock_tests;
drop policy if exists mock_tests_delete on public.mock_tests;
create policy mock_tests_read on public.mock_tests for select to authenticated
  using (status = 'published' or (select public.is_admin()));
create policy mock_tests_insert on public.mock_tests for insert to authenticated
  with check ((select public.is_admin()));
create policy mock_tests_update on public.mock_tests for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy mock_tests_delete on public.mock_tests for delete to authenticated
  using ((select public.is_admin()));

-- Questions: admin full access only. Students read published questions via list_questions()
-- which strips answer, explanation, and explanation_hi.
drop policy if exists questions_admin on public.questions;
create policy questions_admin on public.questions for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Attempts: own rows readable (and admin for real analytics); writes strictly via RPCs
drop policy if exists attempts_read on public.attempts;
create policy attempts_read on public.attempts for select to authenticated
  using ((select auth.uid()) = user_id or (select public.is_admin()));

drop policy if exists attempt_answers_read on public.attempt_answers;
create policy attempt_answers_read on public.attempt_answers for select to authenticated
  using (
    exists (
      select 1 from public.attempts a
      where a.id = attempt_id
        and (a.user_id = (select auth.uid()) or (select public.is_admin()))
    )
  );

-- Bookmarks: strictly per-user
drop policy if exists bookmarks_own on public.bookmarks;
create policy bookmarks_own on public.bookmarks for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Question reports: students insert/read own; admin reads and updates all
drop policy if exists reports_insert on public.question_reports;
drop policy if exists reports_read on public.question_reports;
drop policy if exists reports_admin_update on public.question_reports;
create policy reports_insert on public.question_reports for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy reports_read on public.question_reports for select to authenticated
  using ((select auth.uid()) = user_id or (select public.is_admin()));
create policy reports_admin_update on public.question_reports for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Audit logs: append-only, admin-only
drop policy if exists audit_logs_read on public.audit_logs;
drop policy if exists audit_logs_insert on public.audit_logs;
create policy audit_logs_read on public.audit_logs for select to authenticated
  using ((select public.is_admin()));
create policy audit_logs_insert on public.audit_logs for insert to authenticated
  with check ((select public.is_admin()) and actor_id = (select auth.uid()));

-- ==================== RPCs (SECURITY DEFINER, EXPLICIT AUTH CHECKS) ====================

-- Drop old signatures cleanly when upgrading
drop function if exists public.list_questions();
drop function if exists public.start_attempt(text, text, jsonb, int, numeric, numeric, text);
drop function if exists public.save_answer(uuid, jsonb);
drop function if exists public.check_answer(uuid, int);
drop function if exists public.submit_attempt(uuid, jsonb);

create or replace function public.list_questions()
returns table (
  id uuid,
  topic_id uuid,
  question text,
  question_hi text,
  options jsonb,
  options_hi jsonb,
  topic_tag text,
  source text,
  difficulty text,
  status text,
  created_at timestamptz
)
language plpgsql security definer set search_path = public stable as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  return query
    select q.id, q.topic_id, q.question, q.question_hi, q.options, q.options_hi,
           q.topic_tag, q.source, q.difficulty, q.status, q.created_at
    from public.questions q
    where q.status = 'published'
    order by q.created_at
    limit 20000;
end $$;

create or replace function public.start_attempt(
  p_section_name text,
  p_topic_name text,
  p_question_ids jsonb,
  p_minutes int,
  p_neg_mark numeric,
  p_marks_per_q numeric,
  p_mode text,
  p_test_id uuid default null,
  p_test_type text default 'custom'
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  t public.mock_tests;
  v_minutes int;
  v_neg numeric;
  v_mpq numeric;
  v_type text;
  v_mode text;
  v_total int;
  v_valid_count int;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if p_question_ids is null or jsonb_typeof(p_question_ids) <> 'array' or jsonb_array_length(p_question_ids) < 1 then
    raise exception 'at least one question is required';
  end if;

  v_total := jsonb_array_length(p_question_ids);
  if v_total > 500 then
    raise exception 'too many questions in attempt';
  end if;

  -- Verify every requested question exists and is published (unless admin)
  select count(distinct q.id) into v_valid_count
  from public.questions q
  where q.id in (select (jsonb_array_elements_text(p_question_ids))::uuid)
    and (q.status = 'published' or public.is_admin());

  if v_valid_count < (select count(distinct x) from jsonb_array_elements_text(p_question_ids) x) then
    raise exception 'one or more questions are unavailable';
  end if;

  v_mode := case when p_mode = 'practice' then 'practice' else 'exam' end;
  v_minutes := greatest(1, least(300, coalesce(p_minutes, 25)));
  v_neg := greatest(0, least(10, coalesce(p_neg_mark, 0)));
  v_mpq := greatest(0.25, least(20, coalesce(p_marks_per_q, 1)));
  v_type := coalesce(nullif(p_test_type, ''), 'custom');

  -- If starting an admin-configured mock test in exam mode, enforce its server config
  if p_test_id is not null then
    select * into t from public.mock_tests
    where id = p_test_id and (status = 'published' or public.is_admin());
    if not found then
      raise exception 'test not found or not published';
    end if;
    v_type := t.test_type;
    if v_mode = 'exam' then
      v_minutes := t.duration_mins;
      v_neg := t.neg_mark;
      v_mpq := t.marks_per_q;
    end if;
  end if;

  insert into public.attempts (
    user_id, test_id, test_type, section_name, topic_name, mode,
    question_ids, total, neg_mark, marks_per_q, started_at, ends_at
  )
  values (
    auth.uid(), p_test_id, v_type, p_section_name, p_topic_name, v_mode,
    p_question_ids, v_total, v_neg, v_mpq,
    now(), now() + make_interval(mins => v_minutes)
  )
  returning * into a;

  return jsonb_build_object(
    'id', a.id,
    'started_at', a.started_at,
    'ends_at', a.ends_at,
    'server_now', now(),
    'duration_mins', v_minutes,
    'marks_per_q', a.marks_per_q,
    'neg_mark', a.neg_mark
  );
end $$;

create or replace function public.save_answer(
  p_attempt_id uuid,
  p_answers jsonb,
  p_state jsonb default null
)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  update public.attempts
  set answers = p_answers,
      state = coalesce(p_state, state)
  where id = p_attempt_id
    and user_id = auth.uid()
    and status = 'in_progress'
    and (ends_at is null or now() <= ends_at + interval '30 seconds');
  if not found then
    raise exception 'attempt not found, expired, or already submitted';
  end if;
end $$;

create or replace function public.check_answer(
  p_question_id uuid,
  p_picked int,
  p_attempt_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare
  a public.attempts;
  q public.questions;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  -- Non-admins may only check answers inside their own active practice-mode attempt
  if not public.is_admin() then
    if p_attempt_id is null then
      raise exception 'practice attempt id is required';
    end if;
    select * into a from public.attempts
    where id = p_attempt_id
      and user_id = auth.uid()
      and mode = 'practice'
      and status = 'in_progress';
    if not found then
      raise exception 'active practice attempt not found';
    end if;
    if not exists (
      select 1 from jsonb_array_elements_text(a.question_ids) qid
      where qid = p_question_id::text
    ) then
      raise exception 'question does not belong to this attempt';
    end if;
  end if;

  select * into q from public.questions
  where id = p_question_id and (status = 'published' or public.is_admin());
  if not found then
    raise exception 'question not found';
  end if;

  return jsonb_build_object(
    'correct', p_picked = q.answer,
    'answer', q.answer,
    'explanation', q.explanation,
    'explanation_hi', q.explanation_hi
  );
end $$;

create or replace function public.submit_attempt(
  p_attempt_id uuid,
  p_answers jsonb,
  p_times jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  qid uuid;
  q public.questions;
  i int := 0;
  v_correct int := 0;
  v_wrong int := 0;
  v_skipped int := 0;
  picked int;
  q_time int;
  v_review jsonb := '[]'::jsonb;
  v_elapsed int;
  v_cap int;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select * into a from public.attempts
  where id = p_attempt_id and user_id = auth.uid()
  for update;

  if not found then
    raise exception 'attempt not found';
  end if;
  if a.status = 'submitted' then
    return to_jsonb(a); -- idempotent double-submit returns immutable result
  end if;

  for qid in select (jsonb_array_elements_text(a.question_ids))::uuid loop
    select * into q from public.questions where id = qid;
    picked := coalesce((p_answers ->> i)::int, -1);
    q_time := greatest(0, coalesce((p_times ->> i::text)::int, 0));

    if not found then
      v_skipped := v_skipped + 1;
      i := i + 1;
      continue;
    end if;

    if picked < 0 then
      v_skipped := v_skipped + 1;
    elsif picked = q.answer then
      v_correct := v_correct + 1;
    else
      v_wrong := v_wrong + 1;
    end if;

    insert into public.attempt_answers (attempt_id, question_id, picked, is_correct)
    values (a.id, qid, picked, picked = q.answer)
    on conflict (attempt_id, question_id) do nothing;

    v_review := v_review || jsonb_build_object(
      'question', q.question,
      'question_hi', q.question_hi,
      'options', q.options,
      'options_hi', q.options_hi,
      'answer', q.answer,
      'picked', picked,
      'explanation', q.explanation,
      'explanation_hi', q.explanation_hi,
      'topic_tag', q.topic_tag,
      'time_sec', q_time,
      'questionId', q.id
    );
    i := i + 1;
  end loop;

  v_elapsed := greatest(0, extract(epoch from (now() - a.started_at))::int);
  v_cap := case when a.ends_at is not null
    then greatest(60, extract(epoch from (a.ends_at - a.started_at))::int)
    else v_elapsed end;

  update public.attempts set
    status = 'submitted',
    answers = p_answers,
    review = v_review,
    correct = v_correct,
    wrong = v_wrong,
    skipped = v_skipped,
    score_pct = case when a.total * a.marks_per_q > 0
      then greatest(0, least(100, round((v_correct * a.marks_per_q - v_wrong * a.neg_mark) * 100.0 / (a.total * a.marks_per_q))))
      else 0 end,
    marks = round((v_correct * a.marks_per_q - v_wrong * a.neg_mark)::numeric, 2),
    max_marks = round((a.total * a.marks_per_q)::numeric, 2),
    accuracy = case when v_correct + v_wrong > 0
      then round(v_correct * 100.0 / (v_correct + v_wrong)) else 0 end,
    time_sec = least(v_elapsed, v_cap),
    submitted_at = now()
  where id = a.id
  returning * into a;

  return to_jsonb(a);
end $$;

revoke all on function public.list_questions() from public, anon;
revoke all on function public.start_attempt(text,text,jsonb,int,numeric,numeric,text,uuid,text) from public, anon;
revoke all on function public.save_answer(uuid,jsonb,jsonb) from public, anon;
revoke all on function public.check_answer(uuid,int,uuid) from public, anon;
revoke all on function public.submit_attempt(uuid,jsonb,jsonb) from public, anon;

grant execute on function public.list_questions() to authenticated;
grant execute on function public.start_attempt(text,text,jsonb,int,numeric,numeric,text,uuid,text) to authenticated;
grant execute on function public.save_answer(uuid,jsonb,jsonb) to authenticated;
grant execute on function public.check_answer(uuid,int,uuid) to authenticated;
grant execute on function public.submit_attempt(uuid,jsonb,jsonb) to authenticated;

-- ==================== IDEMPOTENT STRUCTURE SEED ====================
-- Seeds Foundation + 8 All-India exam categories and sub-exams (structure only).
-- ZERO invented questions, ZERO unverified exam patterns.
insert into public.sections (kind, name)
select 'foundation', 'Foundation'
where not exists (select 1 from public.sections where kind = 'foundation');

do $$
declare
  cat_rec record;
  ex_name text;
  cid uuid;
begin
  for cat_rec in
    select * from (values
      ('SSC',       array['SSC CGL','SSC CHSL','SSC MTS','SSC GD','SSC CPO','SSC Stenographer']),
      ('Railway',   array['NTPC','Group D','ALP','Technician']),
      ('Banking',   array['IBPS PO','IBPS Clerk','SBI PO','SBI Clerk','RRB']),
      ('Defence',   array['NDA','CDS','AFCAT','Agniveer']),
      ('Police',    array['SSC GD','State Police','Bihar Police','SI Examinations']),
      ('UPSC',      array['Civil Services','CAPF','CDS']),
      ('State PSC', array['BPSC','UPPSC','MPPSC','Other State PSC']),
      ('Teaching',  array['CTET','State TET','Other Teaching'])
    ) as t(cat_name, exams)
  loop
    select id into cid from public.sections
    where kind = 'category' and lower(name) = lower(cat_rec.cat_name);
    if cid is null then
      insert into public.sections (kind, name) values ('category', cat_rec.cat_name)
      returning id into cid;
    end if;

    -- Attach legacy unparented Bihar Police / SSC / Railway sections before seeding sub-exams
    if cat_rec.cat_name = 'Police' then
      update public.sections set parent_id = cid
      where kind = 'job' and parent_id is null and lower(name) = 'bihar police';
    elsif cat_rec.cat_name = 'SSC' then
      update public.sections set parent_id = cid
      where kind = 'job' and parent_id is null and lower(name) = 'ssc';
    elsif cat_rec.cat_name = 'Railway' then
      update public.sections set parent_id = cid
      where kind = 'job' and parent_id is null and lower(name) = 'railway';
    end if;

    foreach ex_name in array cat_rec.exams loop
      insert into public.sections (kind, parent_id, name)
      select 'job', cid, ex_name
      where not exists (
        select 1 from public.sections
        where kind = 'job' and parent_id = cid and lower(name) = lower(ex_name)
      );
    end loop;
  end loop;
end $$;
