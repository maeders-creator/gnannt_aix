-- MES data is separate from the existing project lifecycle. Only the authenticated
-- gnannt-production Edge Function may access these tables via its service role.
create table public.production_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id bigint not null references public.projects(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  workflow_type text not null check (workflow_type in ('inhouse','purchase','service')),
  owner text not null default '' check (char_length(owner) <= 120),
  phase text not null check (phase in ('preparation','cutting','assembly','surface','glazing','quality','ready','ordered','receiving','installation')),
  work_state text not null default 'waiting' check (work_state in ('waiting','working','paused','done')),
  planned_start date, planned_end date, delivery_date date, assembly_start date, assembly_end date,
  planned_hours numeric check (planned_hours between 0 and 100000),
  quantity integer check (quantity between 1 and 10000),
  completed_quantity integer check (completed_quantity between 0 and 10000),
  readiness jsonb not null default '{}'::jsonb check (jsonb_typeof(readiness) = 'object'),
  step_history jsonb not null default '[]'::jsonb check (jsonb_typeof(step_history) = 'array'),
  revision integer not null default 1 check (revision >= 1),
  created_by text not null, updated_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (planned_start is null or planned_end is null or planned_end >= planned_start),
  check (assembly_start is null or assembly_end is null or assembly_end >= assembly_start),
  check (quantity is null or completed_quantity is null or completed_quantity <= quantity),
  check (work_state <> 'done' or phase = 'ready')
);
create index production_jobs_project on public.production_jobs(project_id);
create index production_jobs_planned_end on public.production_jobs(planned_end) where work_state <> 'done';

create table public.production_issues (
  id uuid primary key default gen_random_uuid(),
  project_id bigint not null references public.projects(id) on delete cascade,
  job_id uuid references public.production_jobs(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 500),
  category text not null default '' check (char_length(category) <= 80),
  owner text not null default '' check (char_length(owner) <= 120),
  due_at timestamptz, severity text not null default 'info' check (severity in ('info','risk','blocked')),
  stage text not null default '' check (char_length(stage) <= 80),
  state text not null default 'open' check (state in ('open','resolved')),
  resolved_at timestamptz, resolved_by text,
  revision integer not null default 1 check (revision >= 1),
  created_by text not null, updated_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index production_issues_project_state on public.production_issues(project_id, state);
create index production_issues_job on public.production_issues(job_id) where job_id is not null;
create index production_issues_open_due on public.production_issues(due_at) where state = 'open';

create table public.production_slides (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('text','checklist','roles','image','pdf')),
  title text not null check (char_length(title) between 1 and 160),
  body text not null default '' check (char_length(body) <= 4000),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  asset_path text check (asset_path is null or asset_path ~ '^production/[0-9a-f-]{36}\.(png|jpg|webp|pdf)$'),
  enabled boolean not null default false,
  valid_from date, valid_until date,
  months integer[] not null default '{}',
  duration_seconds integer not null default 30 check (duration_seconds between 10 and 180),
  position integer not null default 0 check (position between 0 and 10000),
  revision integer not null default 1 check (revision >= 1),
  created_by text not null, updated_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (valid_from is null or valid_until is null or valid_until >= valid_from),
  check (months <@ array[1,2,3,4,5,6,7,8,9,10,11,12])
);
create index production_slides_enabled_position on public.production_slides(enabled, position);

create table public.production_checklist_runs (
  id uuid primary key default gen_random_uuid(),
  slide_id uuid not null references public.production_slides(id) on delete cascade,
  day date not null,
  slide_revision integer not null check (slide_revision >= 1),
  checks jsonb not null default '{}'::jsonb check (jsonb_typeof(checks) = 'object'),
  history jsonb not null default '[]'::jsonb check (jsonb_typeof(history) = 'array'),
  revision integer not null default 1 check (revision >= 1),
  created_by text not null, updated_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(slide_id, day)
);
create index production_checklist_runs_day on public.production_checklist_runs(day);

create table public.production_settings (
  id text primary key default 'main' check (id = 'main'),
  holidays jsonb not null default '[]'::jsonb check (jsonb_typeof(holidays) = 'array'),
  presentation jsonb not null default '{"mode":"split","paused":false,"slide_id":null}'::jsonb check (jsonb_typeof(presentation) = 'object'),
  revision integer not null default 1 check (revision >= 1),
  updated_by text not null, updated_at timestamptz not null default now()
);
insert into public.production_settings(id, updated_by) values('main', 'Initialisierung');

create table public.production_screen_devices (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  pair_hash text unique check (pair_hash is null or pair_hash ~ '^[0-9a-f]{64}$'),
  pair_expires_at timestamptz,
  token_hash text unique check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz, revoked_at timestamptz,
  created_by text not null, created_at timestamptz not null default now(), paired_at timestamptz
);

alter table public.production_jobs enable row level security;
alter table public.production_issues enable row level security;
alter table public.production_slides enable row level security;
alter table public.production_checklist_runs enable row level security;
alter table public.production_settings enable row level security;
alter table public.production_screen_devices enable row level security;
revoke all on public.production_jobs, public.production_issues, public.production_slides,
  public.production_checklist_runs, public.production_settings, public.production_screen_devices from public, anon, authenticated;
grant select, insert, update, delete on public.production_jobs, public.production_issues, public.production_slides,
  public.production_checklist_runs, public.production_settings, public.production_screen_devices to service_role;

-- A dedicated private bucket keeps screen media separate from customer documents.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('production-media', 'production-media', false, 10485760,
  array['image/png','image/jpeg','image/webp','application/pdf'])
on conflict(id) do nothing;
