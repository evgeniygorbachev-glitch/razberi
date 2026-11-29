-- Return the rows just committed, with the same permissions and checks as warehouse_apply.
create function public.warehouse_write(expected bigint, operation text, target text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  applied_revision bigint;
  saved jsonb;
begin
  if operation is null or target is null
    or not ((operation = 'put' and target in ('parts', 'donors'))
      or (operation = 'review' and target = 'parts')) then
    raise data_exception;
  end if;

  applied_revision := public.warehouse_apply(expected, operation, target, payload);
  if operation = 'review' then
    select jsonb_build_array(parts -> (payload->>'id')) into saved
    from public.warehouse_catalog where singleton;
  elsif target = 'parts' then
    select coalesce(jsonb_agg(catalog.parts -> item.id), '[]'::jsonb) into saved
    from public.warehouse_catalog as catalog
    cross join jsonb_object_keys(payload) as item(id)
    where catalog.singleton;
  else
    select coalesce(jsonb_agg(catalog.donors -> item.id), '[]'::jsonb) into saved
    from public.warehouse_catalog as catalog
    cross join jsonb_object_keys(payload) as item(id)
    where catalog.singleton;
  end if;
  return jsonb_build_object('revision', applied_revision, 'rows', saved);
end;
$$;

revoke execute on function public.warehouse_write(bigint,text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.warehouse_write(bigint,text,text,jsonb) to authenticated;
