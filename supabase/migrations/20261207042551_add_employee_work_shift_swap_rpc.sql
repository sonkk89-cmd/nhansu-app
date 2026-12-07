create or replace function public.hr_swap_employee_work_shifts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  day_to_night integer := 0;
  night_to_day integer := 0;
begin
  select
    count(*) filter (where work_shift = 'Ca ngày')::integer,
    count(*) filter (where work_shift = 'Ca đêm')::integer
  into day_to_night, night_to_day
  from public.employees
  where status = 'active'
    and work_shift in ('Ca ngày', 'Ca đêm');

  update public.employees
  set work_shift = case work_shift
    when 'Ca ngày' then 'Ca đêm'
    when 'Ca đêm' then 'Ca ngày'
  end
  where status = 'active'
    and work_shift in ('Ca ngày', 'Ca đêm');

  return jsonb_build_object(
    'updated', day_to_night + night_to_day,
    'dayToNight', day_to_night,
    'nightToDay', night_to_day
  );
end;
$$;

revoke all on function public.hr_swap_employee_work_shifts() from public, anon, authenticated;
grant execute on function public.hr_swap_employee_work_shifts() to service_role;