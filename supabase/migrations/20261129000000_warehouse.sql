create table public.warehouse_users (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z][a-z0-9_-]{2,31}$'),
  role text not null check (role in ('admin', 'staff')),
  enabled boolean not null default true
);
create table public.warehouse_catalog (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0,
  parts jsonb not null default '{}',
  donors jsonb not null default '{}'
);
insert into public.warehouse_catalog default values;
alter table public.warehouse_users enable row level security;
alter table public.warehouse_catalog enable row level security;
revoke all on public.warehouse_users, public.warehouse_catalog from public, anon, authenticated;
grant select, insert on public.warehouse_users to service_role;

create function public.warehouse_profile()
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(u) from public.warehouse_users u
  where u.id = auth.uid() and u.enabled
$$;

create function public.warehouse_read()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.warehouse_profile() is null then raise insufficient_privilege; end if;
  return (select jsonb_build_object('revision', revision, 'parts', parts, 'donors', donors)
    from public.warehouse_catalog where singleton);
end;
$$;

create function public.warehouse_apply(expected bigint, operation text, target text, payload jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  current_state public.warehouse_catalog%rowtype;
  profile jsonb;
begin
  profile := public.warehouse_profile();
  if profile is null then raise insufficient_privilege; end if;

  select * into current_state from public.warehouse_catalog where singleton for update;
  if current_state.revision <> expected then
    raise sqlstate '40001' using message = 'Данные изменились. Обновите склад и повторите действие.';
  end if;

  case operation
    when 'put' then
      if jsonb_typeof(payload) is distinct from 'object' then raise data_exception; end if;
      case target
        when 'parts' then current_state.parts := current_state.parts || payload;
        when 'donors' then current_state.donors := current_state.donors || payload;
        else raise data_exception;
      end case;
    when 'remove' then
      if target <> 'parts' or jsonb_typeof(payload) is distinct from 'string' then raise data_exception; end if;
      current_state.parts := current_state.parts - (payload #>> '{}');
    when 'restore' then
      if profile->>'role' <> 'admin' then raise insufficient_privilege; end if;
      if jsonb_typeof(payload->'parts') is distinct from 'object'
         or jsonb_typeof(payload->'donors') is distinct from 'object' then raise data_exception; end if;
      current_state.parts := payload->'parts';
      current_state.donors := payload->'donors';
    else raise data_exception;
  end case;

  update public.warehouse_catalog set parts = current_state.parts, donors = current_state.donors,
    revision = revision + 1 where singleton returning revision into current_state.revision;
  return current_state.revision;
end;
$$;

create function public.warehouse_list_users()
returns setof public.warehouse_users language plpgsql stable security definer set search_path = '' as $$
begin
  if public.warehouse_profile()->>'role' is distinct from 'admin' then raise insufficient_privilege; end if;
  return query select * from public.warehouse_users order by username;
end;
$$;

create function public.warehouse_set_user(user_id uuid, new_role text, new_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  lock table public.warehouse_users in share row exclusive mode;
  if public.warehouse_profile()->>'role' is distinct from 'admin' or user_id = auth.uid() then raise insufficient_privilege; end if;
  update public.warehouse_users set role = new_role, enabled = new_enabled where id = user_id;
  if not found then raise no_data_found; end if;
end;
$$;

revoke execute on function public.warehouse_profile(), public.warehouse_read(),
  public.warehouse_apply(bigint,text,text,jsonb), public.warehouse_list_users(),
  public.warehouse_set_user(uuid,text,boolean) from public, anon;
grant execute on function public.warehouse_profile(), public.warehouse_read(),
  public.warehouse_apply(bigint,text,text,jsonb), public.warehouse_list_users(),
  public.warehouse_set_user(uuid,text,boolean) to authenticated;

insert into storage.buckets (id, name, public) values ('warehouse', 'warehouse', false);
create policy warehouse_photo_read on storage.objects for select to authenticated
  using (bucket_id = 'warehouse' and (select public.warehouse_profile()) is not null);
create policy warehouse_photo_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'warehouse' and (select public.warehouse_profile()) is not null);
