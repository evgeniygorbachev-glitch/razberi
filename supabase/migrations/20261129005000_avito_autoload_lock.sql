create table public.warehouse_avito_locks (
  account text primary key,
  operation_id uuid not null,
  expires_at timestamptz not null
);
alter table public.warehouse_avito_locks enable row level security;
revoke all on public.warehouse_avito_locks from public, anon, authenticated;

create function public.warehouse_avito_lock(account_id text, operation_id uuid, acquire boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if account_id is null or account_id !~ '^[0-9]{1,22}$'
    or operation_id is null or acquire is null then raise data_exception; end if;
  if acquire then
    insert into public.warehouse_avito_locks as locks (account, operation_id, expires_at)
    values (account_id, warehouse_avito_lock.operation_id, now() + interval '3 minutes')
    on conflict (account) do update
    set operation_id = excluded.operation_id, expires_at = excluded.expires_at
    where locks.expires_at <= now();
    return found;
  end if;
  delete from public.warehouse_avito_locks as locks
    where locks.account = account_id and locks.operation_id = warehouse_avito_lock.operation_id;
  return found;
end;
$$;

revoke execute on function public.warehouse_avito_lock(text,uuid,boolean) from public, anon, authenticated;
grant execute on function public.warehouse_avito_lock(text,uuid,boolean) to service_role;

-- Feed validation runs exclusively in the warehouse Edge Function.
grant select (singleton, parts) on public.warehouse_catalog to service_role;
