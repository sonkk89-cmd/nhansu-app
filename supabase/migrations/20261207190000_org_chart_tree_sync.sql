-- Store the manually designed Org Chart as one versioned JSON document.
-- Existing org_chart_assignments and employee records are intentionally untouched.
create table if not exists public.org_chart_tree (
  id integer primary key check (id = 1),
  nodes jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
alter table public.org_chart_tree enable row level security;
revoke all on public.org_chart_tree from anon, authenticated;
grant all on public.org_chart_tree to service_role;
