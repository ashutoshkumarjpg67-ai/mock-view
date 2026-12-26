-- Mock View — Supabase schema (run once in SQL Editor of the NEW project)
-- Auth: email/password. Admin (content manager) = ashutoshkumarjpg67@gmail.com
-- Role is NEVER client-set: signup creates a normal user; admin is decided
-- server-side by the verified JWT email in RLS / RPC checks below.
-- Answer key is never sent to normal users before submit: questions table is
-- admin-readable only; normal users read via list_questions() (no answer /
-- explanation) and get scoring from submit_attempt() on the server.
-- No anon access anywhere.

create extension if not exists pgcrypto;

create table if not exists public.publications (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.sections (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('category','job','book')),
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
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  answer int not null check (answer between 0 and 3),
  explanation text not null default '',
  topic_tag text not null default '',
  source text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists public.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  section_name text not null,
  topic_name text not null,
  mode text not null default 'exam' check (mode in ('exam','practice')),
  status text not null default 'in_progress' check (status in ('in_progress','submitted')),
  question_ids jsonb not null default '[]'::jsonb,
  answers jsonb not null default '[]'::jsonb,
  total int not null default 0, correct int not null default 0,
  wrong int not null default 0, skipped int not null default 0,
  score_pct int not null default 0,
  marks numeric, max_marks numeric, neg_mark numeric not null default 0,
  marks_per_q numeric not null default 1, accuracy int,
  time_sec int not null default 0,
  review jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  ends_at timestamptz,
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);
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
  created_at timestamptz not null default now()
);

-- Name uniqueness (prevents duplicate sections/subjects/publications)
create unique index if not exists publications_name_unique_idx
  on public.publications (lower(name));
create unique index if not exists sections_job_name_unique_idx
  on public.sections (lower(name)) where kind = 'job';
create unique index if not exists sections_book_name_unique_idx
  on public.sections (publication_id, lower(name)) where kind = 'book';
create unique index if not exists topics_section_name_unique_idx
  on public.topics (section_id, lower(name));

-- Explicitly no anon/public table access (RLS + grants both closed)
revoke all on table public.publications, public.sections, public.topics,
  public.questions, public.attempts, public.attempt_answers,
  public.bookmarks, public.question_reports from public, anon;
grant select, insert, update, delete on table public.publications,
  public.sections, public.topics, public.questions, public.bookmarks,
  public.question_reports to authenticated;
grant select on table public.attempts, public.attempt_answers to authenticated;

create index if not exists idx_topics_section on public.topics(section_id);
create index if not exists idx_questions_topic on public.questions(topic_id);
create index if not exists idx_attempts_user on public.attempts(user_id, created_at desc);
create index if not exists idx_sections_pub on public.sections(publication_id);

alter table public.publications    enable row level security;
alter table public.sections        enable row level security;
alter table public.topics          enable row level security;
alter table public.questions       enable row level security;
alter table public.attempts        enable row level security;
alter table public.attempt_answers enable row level security;
alter table public.bookmarks       enable row level security;
alter table public.question_reports enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable as $$
  select lower(coalesce((select auth.jwt() ->> 'email'),'')) = 'ashutoshkumarjpg67@gmail.com'
$$;

-- Structure tables: authenticated read, admin-only write
do $$
declare t text;
begin
  foreach t in array array['publications','sections','topics'] loop
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated using (true)', t, t);
    execute format('create policy %I_write on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
end $$;

-- Questions: admin full access only. Normal users use list_questions() below,
-- which never returns answer/explanation.
drop policy if exists questions_admin on public.questions;
create policy questions_admin on public.questions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Attempts: own rows readable; writes only through RPCs (immutable once submitted)
drop policy if exists attempts_read on public.attempts;
create policy attempts_read on public.attempts for select to authenticated
  using (auth.uid() = user_id);
revoke insert, update, delete on public.attempts from authenticated;
drop policy if exists attempt_answers_read on public.attempt_answers;
create policy attempt_answers_read on public.attempt_answers for select to authenticated
  using (exists (select 1 from public.attempts a where a.id = attempt_id and a.user_id = auth.uid()));
revoke insert, update, delete on public.attempt_answers from authenticated;

drop policy if exists bookmarks_own on public.bookmarks;
create policy bookmarks_own on public.bookmarks for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists reports_insert on public.question_reports;
create policy reports_insert on public.question_reports for insert to authenticated
  with check (auth.uid() = user_id);
drop policy if exists reports_read on public.question_reports;
create policy reports_read on public.question_reports for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

-- ---------- RPCs (security definer, explicit auth checks) ----------
create or replace function public.list_questions()
returns table (id uuid, topic_id uuid, question text, options jsonb,
               topic_tag text, source text, created_at timestamptz)
language sql security definer set search_path = public stable as $$
  select id, topic_id, question, options, topic_tag, source, created_at
  from public.questions order by created_at limit 20000
$$;

create or replace function public.start_attempt(
  p_section_name text, p_topic_name text, p_question_ids jsonb,
  p_minutes int, p_neg_mark numeric, p_marks_per_q numeric, p_mode text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.attempts;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into public.attempts (user_id, section_name, topic_name, mode,
    question_ids, total, neg_mark, marks_per_q, started_at, ends_at)
  values (auth.uid(), p_section_name, p_topic_name, coalesce(p_mode,'exam'),
    p_question_ids, jsonb_array_length(p_question_ids),
    coalesce(p_neg_mark,0), coalesce(p_marks_per_q,1),
    now(), now() + make_interval(mins => greatest(1, coalesce(p_minutes,25))))
  returning * into a;
  return jsonb_build_object('id', a.id, 'started_at', a.started_at, 'ends_at', a.ends_at);
end $$;

create or replace function public.save_answer(p_attempt_id uuid, p_answers jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.attempts set answers = p_answers
  where id = p_attempt_id and user_id = auth.uid() and status = 'in_progress';
  if not found then raise exception 'attempt not found or already submitted'; end if;
end $$;

create or replace function public.check_answer(p_question_id uuid, p_picked int)
returns jsonb language plpgsql security definer set search_path = public stable as $$
declare q public.questions;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  select * into q from public.questions where id = p_question_id;
  if not found then raise exception 'question not found'; end if;
  return jsonb_build_object('correct', p_picked = q.answer,
    'answer', q.answer, 'explanation', q.explanation);
end $$;

create or replace function public.submit_attempt(p_attempt_id uuid, p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.attempts; qid uuid; q public.questions; i int := 0;
  v_correct int := 0; v_wrong int := 0; v_skipped int := 0; picked int;
  v_review jsonb := '[]'::jsonb;
begin
  select * into a from public.attempts
  where id = p_attempt_id and user_id = auth.uid() for update;
  if not found then raise exception 'attempt not found'; end if;
  if a.status = 'submitted' then
    return to_jsonb(a);  -- double submit: return the immutable result
  end if;
  for qid in select (jsonb_array_elements_text(a.question_ids))::uuid loop
    select * into q from public.questions where id = qid;
    picked := coalesce((p_answers ->> i)::int, -1);
    if picked < 0 then v_skipped := v_skipped + 1;
    elsif picked = q.answer then v_correct := v_correct + 1;
    else v_wrong := v_wrong + 1; end if;
    insert into public.attempt_answers (attempt_id, question_id, picked, is_correct)
    values (a.id, qid, picked, picked = q.answer)
    on conflict (attempt_id, question_id) do nothing;
    v_review := v_review || jsonb_build_object(
      'question', q.question, 'options', q.options, 'answer', q.answer,
      'picked', picked, 'explanation', q.explanation, 'questionId', q.id);
    i := i + 1;
  end loop;
  update public.attempts set
    status = 'submitted', answers = p_answers, review = v_review,
    correct = v_correct, wrong = v_wrong, skipped = v_skipped,
    score_pct = case when a.total > 0 then round(v_correct * 100.0 / a.total) else 0 end,
    marks = v_correct * a.marks_per_q - v_wrong * a.neg_mark,
    max_marks = a.total * a.marks_per_q,
    accuracy = case when v_correct + v_wrong > 0
      then round(v_correct * 100.0 / (v_correct + v_wrong)) else 0 end,
    time_sec = greatest(0, extract(epoch from (now() - a.started_at))::int),
    submitted_at = now()
  where id = a.id returning * into a;
  return to_jsonb(a);
end $$;

revoke all on function public.list_questions() from public, anon;
revoke all on function public.start_attempt(text,text,jsonb,int,numeric,numeric,text) from public, anon;
revoke all on function public.save_answer(uuid,jsonb) from public, anon;
revoke all on function public.check_answer(uuid,int) from public, anon;
revoke all on function public.submit_attempt(uuid,jsonb) from public, anon;
grant execute on function public.list_questions() to authenticated;
grant execute on function public.start_attempt(text,text,jsonb,int,numeric,numeric,text) to authenticated;
grant execute on function public.save_answer(uuid,jsonb) to authenticated;
grant execute on function public.check_answer(uuid,int) to authenticated;
grant execute on function public.submit_attempt(uuid,jsonb) to authenticated;

-- Seed (idempotent): 3 jobs x 4 subjects, Khan Sir Publication, ZERO books/questions
insert into public.publications (name)
select 'Khan Sir Publication'
where not exists (select 1 from public.publications where name = 'Khan Sir Publication');

do $$
declare job text; sub text; sid uuid;
begin
  foreach job in array array['SSC','Railway','Bihar Police'] loop
    select id into sid from public.sections where kind='job' and name=job;
    if sid is null then
      insert into public.sections (kind,name) values ('job',job) returning id into sid;
    end if;
    foreach sub in array array['Maths','Reasoning','English','GK / GS'] loop
      insert into public.topics (section_id,name)
      select sid, sub
      where not exists (select 1 from public.topics where section_id=sid and name=sub);
    end loop;
  end loop;
end $$;
