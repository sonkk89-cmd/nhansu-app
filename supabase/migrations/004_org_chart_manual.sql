-- Org Chart: manual reporting relationships and organization labels.
-- This migration adds a separate table and does not modify employee records.
create table if not exists public.org_chart_assignments (
  employee_id text primary key,
  manager_employee_id text null,
  position_title text not null default '',
  department text not null default '',
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

create index if not exists org_chart_assignments_manager_idx
  on public.org_chart_assignments (manager_employee_id);

alter table public.org_chart_assignments enable row level security;
revoke all on public.org_chart_assignments from anon, authenticated;
grant all on public.org_chart_assignments to service_role;
