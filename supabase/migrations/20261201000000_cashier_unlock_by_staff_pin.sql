-- Additive RPC for per-staff cashier PIN unlock without exposing
-- staff_members, staff_branch_assignments, branches, or staff_cashier_credentials to anon.

create table if not exists public.cashier_staff_pin_business_throttle (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  failed_attempts integer not null default 0
);

alter table public.cashier_staff_pin_business_throttle enable row level security;
revoke all on public.cashier_staff_pin_business_throttle from public, anon, authenticated;
grant all on public.cashier_staff_pin_business_throttle to service_role;

create or replace function public.cleanup_expired_throttles(
  _max_age interval default interval '10 minutes',
  _batch_size integer default 1000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  _effective_age interval := greatest(coalesce(_max_age, interval '10 minutes'), interval '5 minutes');
  _effective_limit integer := least(greatest(coalesce(_batch_size, 1000), 1), 10000);
  _deleted integer := 0;
  _step integer := 0;
begin
  delete from public.public_claim_throttle
  where ctid in (
    select ctid from public.public_claim_throttle
    where window_started_at <= now() - _effective_age
    limit _effective_limit
  );
  get diagnostics _step = row_count;
  _deleted := _deleted + _step;

  delete from public.public_pass_refresh_throttle
  where ctid in (
    select ctid from public.public_pass_refresh_throttle
    where window_started_at <= now() - _effective_age
    limit _effective_limit
  );
  get diagnostics _step = row_count;
  _deleted := _deleted + _step;

  delete from public.cashier_lookup_throttle
  where ctid in (
    select ctid from public.cashier_lookup_throttle
    where window_started_at <= now() - _effective_age
    limit _effective_limit
  );
  get diagnostics _step = row_count;
  _deleted := _deleted + _step;

  delete from public.cashier_staff_pin_business_throttle
  where ctid in (
    select ctid from public.cashier_staff_pin_business_throttle
    where window_started_at <= now() - _effective_age
    limit _effective_limit
  );
  get diagnostics _step = row_count;
  _deleted := _deleted + _step;

  return _deleted;
end;
$$;

revoke all on function public.cleanup_expired_throttles(interval, integer) from public, anon, authenticated;
grant execute on function public.cleanup_expired_throttles(interval, integer) to service_role;

create or replace function public.cashier_unlock_by_staff_pin(
  _slug text,
  _pin text,
  _cashier_name text default null,
  _device_name text default null
)
returns table (
  business_id uuid,
  business_slug text,
  name_ar text,
  name_en text,
  branch_id uuid,
  branch_name_ar text,
  branch_name_en text,
  staff_id uuid,
  staff_name_ar text,
  staff_name_en text,
  cashier_session text,
  session_expires_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_slug text := lower(trim(coalesce(_slug, '')));
  v_pin text := trim(coalesce(_pin, ''));
  v_name text := lower(trim(coalesce(_cashier_name, '')));
  v_device text := nullif(trim(coalesce(_device_name, '')), '');
  v_business record;
  v_biz_throttle public.cashier_staff_pin_business_throttle%rowtype;
  v_named_count integer := 0;
  v_named_staff_id uuid;
  v_match_count integer := 0;
  v_match record;
  v_throttle record;
  v_failed_attempts integer;
  v_window_started timestamptz;
  v_blocked_until timestamptz;
  v_raw_token text;
  v_token_hash bytea;
  v_expires_at timestamptz := v_now + interval '30 minutes';
begin
  if v_slug = '' or v_pin !~ '^[0-9]{4}$' then
    return;
  end if;

  select b.id, b.slug, b.name_ar, b.name_en
  into v_business
  from public.businesses b
  where lower(b.slug) = v_slug
    and b.status = 'active'
  limit 1;

  if not found then
    return;
  end if;

  -- Business-level sliding-window rate limit (15 failed attempts / 300s)
  -- Checked BEFORE any PIN verification to block brute-force even when _cashier_name is null.
  select *
  into v_biz_throttle
  from public.cashier_staff_pin_business_throttle t
  where t.business_id = v_business.id
  for update;

  if found
     and v_biz_throttle.window_started_at > v_now - interval '300 seconds'
     and v_biz_throttle.failed_attempts >= 15 then
    raise exception 'Too many failed cashier PIN attempts. Try again later.'
      using errcode = 'P0001';
  end if;

  -- If a cashier name or staff code is supplied and uniquely identifies one active staff member,
  -- apply per-staff brute-force throttling before/after checking their PIN hash.
  if v_name <> '' then
    select count(*), min(s.id::text)::uuid
    into v_named_count, v_named_staff_id
    from public.staff_members s
    where s.business_id = v_business.id
      and s.status = 'active'
      and (
        lower(trim(coalesce(s.name_ar, ''))) = v_name
        or lower(trim(coalesce(s.name_en, ''))) = v_name
        or lower(trim(coalesce(s.code, ''))) = v_name
      );

    if v_named_count = 1 and v_named_staff_id is not null then
      select t.failed_attempts, t.window_started_at, t.blocked_until
      into v_throttle
      from public.staff_cashier_auth_throttle t
      where t.staff_id = v_named_staff_id;

      if found and v_throttle.blocked_until is not null and v_throttle.blocked_until > v_now then
        raise exception 'Too many failed cashier PIN attempts. Try again later.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  select count(distinct s.id)
  into v_match_count
  from public.staff_members s
  join public.staff_cashier_credentials c
    on c.staff_id = s.id
   and c.business_id = v_business.id
  where s.business_id = v_business.id
    and s.status = 'active'
    and extensions.crypt(v_pin, c.pin_hash) = c.pin_hash
    and (
      v_name = ''
      or lower(trim(coalesce(s.name_ar, ''))) = v_name
      or lower(trim(coalesce(s.name_en, ''))) = v_name
      or lower(trim(coalesce(s.code, ''))) = v_name
    )
    and exists (
      select 1
      from public.staff_branch_assignments sba
      join public.branches br
        on br.id = sba.branch_id
      where sba.staff_id = s.id
        and sba.business_id = v_business.id
        and br.business_id = v_business.id
        and br.status = 'active'
    );

  if v_match_count = 0 then
    insert into public.cashier_staff_pin_business_throttle (
      business_id,
      window_started_at,
      failed_attempts
    )
    values (
      v_business.id,
      v_now,
      1
    )
    on conflict on constraint cashier_staff_pin_business_throttle_pkey do update
    set window_started_at = case
          when public.cashier_staff_pin_business_throttle.window_started_at <= v_now - interval '300 seconds'
            then v_now
          else public.cashier_staff_pin_business_throttle.window_started_at
        end,
        failed_attempts = case
          when public.cashier_staff_pin_business_throttle.window_started_at <= v_now - interval '300 seconds'
            then 1
          else public.cashier_staff_pin_business_throttle.failed_attempts + 1
        end;

    if v_named_count = 1 and v_named_staff_id is not null then
      if v_throttle.window_started_at is null or v_throttle.window_started_at < v_now - interval '5 minutes' then
        v_failed_attempts := 1;
        v_window_started := v_now;
      else
        v_failed_attempts := coalesce(v_throttle.failed_attempts, 0) + 1;
        v_window_started := v_throttle.window_started_at;
      end if;

      if v_failed_attempts >= 5 then
        v_blocked_until := v_now + interval '15 minutes';
      else
        v_blocked_until := null;
      end if;

      insert into public.staff_cashier_auth_throttle (
        staff_id,
        business_id,
        failed_attempts,
        window_started_at,
        blocked_until,
        updated_at
      )
      values (
        v_named_staff_id,
        v_business.id,
        v_failed_attempts,
        v_window_started,
        v_blocked_until,
        v_now
      )
      on conflict on constraint staff_cashier_auth_throttle_pkey do update
      set failed_attempts = excluded.failed_attempts,
          window_started_at = excluded.window_started_at,
          blocked_until = excluded.blocked_until,
          updated_at = excluded.updated_at;
    end if;

    return;
  end if;

  if v_match_count > 1 then
    raise exception 'Multiple cashiers share this PIN. Enter your cashier name or staff code.'
      using errcode = 'P0001';
  end if;

  select
    s.id as staff_id,
    s.name_ar as staff_name_ar,
    s.name_en as staff_name_en,
    br.id as branch_id,
    br.name_ar as branch_name_ar,
    br.name_en as branch_name_en
  into v_match
  from public.staff_members s
  join public.staff_cashier_credentials c
    on c.staff_id = s.id
   and c.business_id = v_business.id
  join public.staff_branch_assignments sba
    on sba.staff_id = s.id
   and sba.business_id = v_business.id
  join public.branches br
    on br.id = sba.branch_id
   and br.business_id = v_business.id
   and br.status = 'active'
  where s.business_id = v_business.id
    and s.status = 'active'
    and extensions.crypt(v_pin, c.pin_hash) = c.pin_hash
    and (
      v_name = ''
      or lower(trim(coalesce(s.name_ar, ''))) = v_name
      or lower(trim(coalesce(s.name_en, ''))) = v_name
      or lower(trim(coalesce(s.code, ''))) = v_name
    )
  order by br.created_at asc, br.id asc
  limit 1;

  if not found then
    return;
  end if;

  select t.blocked_until
  into v_blocked_until
  from public.staff_cashier_auth_throttle t
  where t.staff_id = v_match.staff_id;

  if found and v_blocked_until is not null and v_blocked_until > v_now then
    raise exception 'Too many failed cashier PIN attempts. Try again later.'
      using errcode = 'P0001';
  end if;

  delete from public.staff_cashier_auth_throttle t
  where t.staff_id = v_match.staff_id;

  v_raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := extensions.digest(v_raw_token, 'sha256');

  insert into public.cashier_sessions (
    business_id,
    branch_id,
    staff_id,
    token_hash,
    device_name,
    expires_at
  )
  values (
    v_business.id,
    v_match.branch_id,
    v_match.staff_id,
    v_token_hash,
    v_device,
    v_expires_at
  );

  return query
  select
    v_business.id,
    v_business.slug,
    v_business.name_ar,
    v_business.name_en,
    v_match.branch_id,
    v_match.branch_name_ar,
    v_match.branch_name_en,
    v_match.staff_id,
    v_match.staff_name_ar,
    v_match.staff_name_en,
    v_raw_token,
    v_expires_at;
end;
$$;

revoke all on function public.cashier_unlock_by_staff_pin(text, text, text, text) from public;
grant execute on function public.cashier_unlock_by_staff_pin(text, text, text, text) to anon, authenticated, service_role;
