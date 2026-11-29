create schema if not exists vault;
create extension if not exists supabase_vault with schema vault;

-- The browser calls the warehouse function, which checks the user's current
-- role. Only its service role can access these encrypted credentials.
create function public.warehouse_integration_get(provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if provider is distinct from 'avito' then raise data_exception; end if;

  return (
    select decrypted_secret::jsonb
    from vault.decrypted_secrets
    where name = 'razberi.integration.' || provider
  );
end;
$$;

create function public.warehouse_integration_set(provider text, credentials jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  vault_name text := 'razberi.integration.' || provider;
  secret_id uuid;
begin
  if provider is distinct from 'avito'
    or jsonb_typeof(credentials) is distinct from 'object'
    or jsonb_typeof(credentials->'clientId') is distinct from 'string'
    or jsonb_typeof(credentials->'clientSecret') is distinct from 'string'
    or length(credentials->>'clientId') not between 8 and 256
    or length(credentials->>'clientSecret') not between 8 and 256 then
    raise data_exception;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(vault_name, 0));
  select id into secret_id from vault.secrets where name = vault_name;
  if secret_id is null then
    perform vault.create_secret(credentials::text, vault_name);
  else
    perform vault.update_secret(secret_id, credentials::text);
  end if;
end;
$$;

revoke execute on function public.warehouse_integration_get(text),
  public.warehouse_integration_set(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.warehouse_integration_get(text),
  public.warehouse_integration_set(text,jsonb) to service_role;
