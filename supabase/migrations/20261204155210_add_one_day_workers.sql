-- Store manually entered one-day temporary workforce counts separately from employee records.
create table if not exists public.one_day_workers (
  id bigint generated always as identity primary key,
  work_date date not null,
  group_shift text not null check (group_shift in ('A','C','HC')),
  work_shift text not null check (work_shift in ('day','night')),
  labor_type text not null default 'Thời Vụ 1 ngày' check (labor_type = 'Thời Vụ 1 ngày'),
  vendor text not null check (length(trim(vendor)) between 1 and 120),
  quantity integer not null check (quantity between 1 and 100000),
  created_by text not null,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ix_one_day_workers_date_shift
  on public.one_day_workers(work_date, group_shift, work_shift);
create index if not exists ix_one_day_workers_vendor
  on public.one_day_workers(vendor);
alter table public.one_day_workers enable row level security;
revoke all on public.one_day_workers from anon, authenticated;
grant all on public.one_day_workers to service_role;
grant usage, select on sequence public.one_day_workers_id_seq to service_role;