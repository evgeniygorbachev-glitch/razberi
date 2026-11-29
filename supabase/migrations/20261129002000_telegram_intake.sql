create table public.warehouse_telegram (
  user_id uuid primary key references public.warehouse_users(id) on delete cascade,
  telegram_id bigint unique,
  code_hash bytea unique,
  code_expires timestamptz,
  draft jsonb,
  last_update bigint not null default -1,
  last_reply jsonb
);

alter table public.warehouse_telegram enable row level security;
revoke all on public.warehouse_telegram from public, anon, authenticated;
grant select, update on public.warehouse_telegram to service_role;

create function public.warehouse_telegram_manage(action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  staff_id uuid := auth.uid();
  token text;
begin
  if public.warehouse_profile() is null then raise insufficient_privilege; end if;
  case action
    when 'status' then
      return jsonb_build_object('linked', exists (
        select 1 from public.warehouse_telegram where user_id = staff_id and telegram_id is not null
      ));
    when 'issue' then
      token := replace(gen_random_uuid()::text, '-', '');
      insert into public.warehouse_telegram as link (user_id, code_hash, code_expires)
      values (staff_id, sha256(convert_to(token, 'UTF8')), now() + interval '10 minutes')
      on conflict (user_id) do update set code_hash = excluded.code_hash, code_expires = excluded.code_expires
      where link.telegram_id is null;
      if not found then return jsonb_build_object('linked', true); end if;
      return jsonb_build_object('linked', false, 'code', token);
    when 'disconnect' then
      delete from public.warehouse_telegram where user_id = staff_id;
      return jsonb_build_object('linked', false);
    else raise data_exception;
  end case;
end;
$$;

create function public.warehouse_telegram_link(chat bigint, token text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if chat is null or chat <= 0 or token is null or token !~ '^[0-9a-f]{32}$' then return false; end if;
  update public.warehouse_telegram link
  set telegram_id = chat, code_hash = null, code_expires = null
  from public.warehouse_users employee
  where employee.id = link.user_id and employee.enabled
    and link.telegram_id is null and link.code_expires > now()
    and link.code_hash = sha256(convert_to(token, 'UTF8'));
  return found;
exception when unique_violation then
  return false;
end;
$$;

create function public.warehouse_telegram_save(
  chat bigint, previous_update bigint, event_id bigint, part jsonb, reply jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  link public.warehouse_telegram%rowtype;
  stock_id text := part->>'id';
  catalog_revision bigint;
  saved_claim text := current_setting('request.jwt.claim.sub', true);
begin
  select * into link from public.warehouse_telegram where telegram_id = chat for update;
  if not found or link.last_update is distinct from previous_update
    or link.draft->>'step' is distinct from 'confirm'
    or link.draft->>'id' is distinct from stock_id then
    return false;
  end if;

  perform 1 from public.warehouse_users where id = link.user_id and enabled for share;
  if not found then return false; end if;

  if stock_id is null or stock_id !~ '^P-[0-9A-F]{12}$'
    or coalesce(char_length(btrim(part->>'name')), 0) not between 1 and 180
    or part->>'status' is distinct from 'В наличии' then raise data_exception; end if;

  select revision into catalog_revision from public.warehouse_catalog
    where singleton and not (parts ? stock_id) for update;
  if not found then raise unique_violation; end if;

  -- Only the verified service-only bot can assume the linked employee here.
  perform set_config('request.jwt.claim.sub', link.user_id::text, true);
  catalog_revision := public.warehouse_apply(catalog_revision, 'put', 'parts', jsonb_build_object(stock_id, part));
  if (part->>'price')::numeric > 0 then
    perform public.warehouse_apply(catalog_revision, 'review', 'parts', jsonb_build_object('id', stock_id, 'action', 'submit'));
  end if;
  perform set_config('request.jwt.claim.sub', coalesce(saved_claim, ''), true);

  update public.warehouse_telegram set draft = null, last_update = event_id, last_reply = reply
    where user_id = link.user_id;
  return true;
end;
$$;

revoke execute on function public.warehouse_telegram_manage(text),
  public.warehouse_telegram_link(bigint,text),
  public.warehouse_telegram_save(bigint,bigint,bigint,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.warehouse_telegram_manage(text) to authenticated;
grant execute on function public.warehouse_telegram_link(bigint,text),
  public.warehouse_telegram_save(bigint,bigint,bigint,jsonb,jsonb) to service_role;
