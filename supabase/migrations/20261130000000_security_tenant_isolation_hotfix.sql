-- ============================================================================
-- PointPass — Critical Security Remediation & Tenant Isolation Hotfix
-- 20261130000000_security_tenant_isolation_hotfix.sql
--
-- Forward-only migration that:
-- 1. Revokes PUBLIC and anon table exposure on businesses, pass_instances, and
--    internal operational tables while preserving authenticated RLS policies.
-- 2. Adds high-entropy pass access_token_hash for customer-facing pass refresh
--    (get_public_pass_status) without exposing WalletWallet serials or enabling
--    short-code enumeration.
-- 3. Locks grant_welcome_stamp to service_role, folds PP-XXXXX + welcome stamp
--    into claim_public_pass, and prevents phone-based recovery of existing passes.
-- 4. Enforces mandatory cashier session + per-session rate limiting in
--    cashier_lookup_pass (preserving manual short pass-number lookup).
-- 5. Strengthens idempotency in cashier_apply_action with payload-conflict
--    detection and atomic multi-stamp (_count).
-- ============================================================================

begin;

-- ============================================================================
-- 1. REVOKE PUBLIC & ANON TABLE EXPOSURE
-- ============================================================================

drop policy if exists "Allow public read of all businesses" on public.businesses;
revoke all on public.businesses from public, anon;

drop policy if exists "Allow public read of all pass instances" on public.pass_instances;
drop policy if exists "anyone can claim a pass" on public.pass_instances;
revoke all on public.pass_instances from public, anon;
revoke insert, update, delete on public.pass_instances from authenticated;

revoke all on public.pass_transactions from public, anon;
revoke all on public.cashier_sessions from public, anon;
revoke all on public.branches from public, anon;
revoke all on public.staff_members from public, anon;
revoke all on public.staff_branch_assignments from public, anon;
revoke all on public.user_roles from public, anon;

-- ============================================================================
-- 2. PASS ACCESS CREDENTIAL COLUMN (SEPARATE FROM SHORT PP-XXXXX & WALLET SERIAL)
-- ============================================================================

alter table public.pass_instances
  add column if not exists access_token_hash bytea;

-- ============================================================================
-- 3. HARDEN get_public_business_by_slug (NARROW PUBLIC ENROLLMENT READ)
-- ============================================================================

drop function if exists public.get_public_business_by_slug(text);

create or replace function public.get_public_business_by_slug(_slug text)
returns table (
  id uuid,
  slug text,
  name text,
  name_ar text,
  name_en text,
  logo_url text,
  brand_color text,
  accent_color text,
  program_type public.program_type,
  offer_ar text,
  offer_en text,
  stamps_required integer,
  target_stamps integer,
  sar_per_point integer,
  points_per_reward integer,
  template_id text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    b.id,
    b.slug,
    coalesce(nullif(b.name_en, ''), nullif(b.name_ar, ''), b.slug) as name,
    b.name_ar,
    b.name_en,
    b.logo_url,
    b.brand_color,
    b.accent_color,
    b.program_type,
    coalesce(b.offer_ar, '') as offer_ar,
    coalesce(b.offer_en, '') as offer_en,
    coalesce(b.target_stamps, 8) as stamps_required,
    coalesce(b.target_stamps, 8) as target_stamps,
    coalesce(b.sar_per_point, 10) as sar_per_point,
    coalesce(b.points_per_reward, 100) as points_per_reward,
    b.template_id
  from public.businesses b
  where b.slug = lower(trim(_slug))
    and b.status = 'active'
  limit 1
$$;

revoke all on function public.get_public_business_by_slug(text) from public;
grant execute on function public.get_public_business_by_slug(text) to anon, authenticated, service_role;

-- ============================================================================
-- 4. CUSTOMER-FACING PASS REFRESH (HIGH-ENTROPY TOKEN + DB RATE LIMIT, NO WALLET SERIAL)
-- ============================================================================

create table if not exists public.public_pass_refresh_throttle (
  target_hash bytea primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0
);

alter table public.public_pass_refresh_throttle enable row level security;
revoke all on public.public_pass_refresh_throttle from public, anon, authenticated;
grant all on public.public_pass_refresh_throttle to service_role;

drop function if exists public.get_public_pass_status(text, text);
drop function if exists public.get_public_pass_status(text, text, text);

create or replace function public.get_public_pass_status(
  _slug text,
  _serial text,
  _access_token text
)
returns table (
  pass_serial text,
  program_type public.program_type,
  stamps integer,
  points integer,
  morphed boolean,
  target_stamps integer,
  last_visit_at timestamptz,
  created_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  _pass record;
  _target_hash bytea;
  _throttle public.public_pass_refresh_throttle%rowtype;
begin
  if _access_token is null or length(trim(_access_token)) < 16 then
    return;
  end if;

  -- Validate access token BEFORE consuming rate-limit allowance so attackers
  -- cannot exhaust a legitimate customer's refresh quota using invalid tokens.
  select
    p.id as pass_id,
    p.serial as pass_serial,
    p.program_type,
    p.stamps,
    p.points,
    p.morphed,
    coalesce(b.target_stamps, 8) as target_stamps,
    p.last_visit_at,
    p.created_at
  into _pass
  from public.pass_instances p
  join public.businesses b on b.id = p.business_id
  where b.slug = lower(trim(_slug))
    and b.status = 'active'
    and p.serial = trim(_serial)
    and p.access_token_hash is not null
    and p.access_token_hash = extensions.digest(trim(_access_token), 'sha256')
  limit 1;

  if not found then
    return;
  end if;

  _target_hash := extensions.digest(_pass.pass_id::text, 'sha256');

  insert into public.public_pass_refresh_throttle (target_hash)
  values (_target_hash)
  on conflict (target_hash) do nothing;

  select * into _throttle
  from public.public_pass_refresh_throttle t
  where t.target_hash = _target_hash
  for update;

  if _throttle.window_started_at <= now() - interval '60 seconds' then
    update public.public_pass_refresh_throttle
    set window_started_at = now(), request_count = 1
    where target_hash = _target_hash;
  elsif _throttle.request_count >= 60 then
    raise exception 'Too many refresh requests. Please wait a moment.';
  else
    update public.public_pass_refresh_throttle
    set request_count = request_count + 1
    where target_hash = _target_hash;
  end if;

  return query
  select
    _pass.pass_serial,
    _pass.program_type,
    _pass.stamps,
    _pass.points,
    _pass.morphed,
    _pass.target_stamps,
    _pass.last_visit_at,
    _pass.created_at;
end;
$$;

revoke all on function public.get_public_pass_status(text, text, text) from public;
grant execute on function public.get_public_pass_status(text, text, text) to anon, authenticated, service_role;

-- ============================================================================
-- 5. LOCK DOWN grant_welcome_stamp & HARDEN claim_public_pass (NO PHONE RECOVERY LEAK)
-- ============================================================================

revoke all on function public.grant_welcome_stamp(text) from public, anon, authenticated;
grant execute on function public.grant_welcome_stamp(text) to service_role;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists private.security_secrets (
  key_name text primary key,
  secret_bytes bytea not null,
  created_at timestamptz not null default now()
);

revoke all on table private.security_secrets from public, anon, authenticated;
grant all on table private.security_secrets to service_role;

insert into private.security_secrets (key_name, secret_bytes)
values ('claim_throttle_hmac', extensions.gen_random_bytes(32))
on conflict (key_name) do nothing;

create table if not exists public.public_claim_throttle (
  scope_key text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0
);

alter table public.public_claim_throttle enable row level security;
revoke all on public.public_claim_throttle from public, anon, authenticated;
grant all on public.public_claim_throttle to service_role;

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

  return _deleted;
end;
$$;

revoke all on function public.cleanup_expired_throttles(interval, integer) from public, anon, authenticated;
grant execute on function public.cleanup_expired_throttles(interval, integer) to service_role;

drop function if exists public.claim_public_pass(text, text);
drop function if exists public.claim_public_pass(text);

create or replace function public.claim_public_pass(_slug text, _phone text default null)
returns table (
  pass_serial text,
  pass_program_type public.program_type,
  business_name text,
  business_offer text,
  business_target_stamps integer,
  business_sar_per_point integer,
  business_points_per_reward integer,
  pass_stamps integer,
  pass_points integer,
  pass_morphed boolean,
  pass_wallet_serial text,
  is_resumed boolean,
  pass_access_token text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  _business public.businesses%rowtype;
  _normalized_phone text;
  _existing_pass public.pass_instances%rowtype;
  _recent_anon_burst integer;
  _biz_pass_count integer;
  _digits integer;
  _candidate_serial text;
  _attempt integer;
  _initial_stamps integer;
  _access_token text;
  _access_token_hash bytea;
  _biz_scope text;
  _phone_scope text;
  _hmac_secret bytea;
  _throttle public.public_claim_throttle%rowtype;
begin
  -- 1. Validate active business
  select b.* into _business
  from public.businesses b
  where b.slug = lower(trim(_slug))
    and b.status = 'active';

  if not found then
    raise exception 'Business not found or inactive';
  end if;

  -- DB-backed per-business claim rate limit (applies to ALL claims: guest & phone-backed)
  _biz_scope := 'biz:' || _business.id::text;
  insert into public.public_claim_throttle (scope_key)
  values (_biz_scope)
  on conflict (scope_key) do nothing;

  select * into _throttle
  from public.public_claim_throttle t
  where t.scope_key = _biz_scope
  for update;

  if _throttle.window_started_at <= now() - interval '60 seconds' then
    update public.public_claim_throttle
    set window_started_at = now(), request_count = 1
    where scope_key = _biz_scope;
  elsif _throttle.request_count >= 120 then
    raise exception 'Too many claim requests. Please try again in a moment.';
  else
    update public.public_claim_throttle
    set request_count = request_count + 1
    where scope_key = _biz_scope;
  end if;

  _initial_stamps := case
    when _business.program_type in ('stamp', 'coupon_morph') then 1
    else 0
  end;

  -- 2. Differentiate Identified Customer vs Anonymous Guest
  if _phone is not null and trim(_phone) <> '' then
    _normalized_phone := public.normalize_customer_phone(_phone);
    if _normalized_phone is null then
      raise exception 'Phone identifier must contain a valid phone number';
    end if;

    -- DB-backed per-phone keyed-HMAC throttle BEFORE checking existing pass (no plaintext phone stored)
    select s.secret_bytes into _hmac_secret
    from private.security_secrets s
    where s.key_name = 'claim_throttle_hmac'
    limit 1;

    if _hmac_secret is null then
      raise exception 'Server security configuration incomplete';
    end if;

    _phone_scope := 'phone_hmac:' || encode(
      extensions.hmac(
        pg_catalog.convert_to(_business.id::text || ':' || _normalized_phone, 'utf8'),
        _hmac_secret,
        'sha256'
      ),
      'hex'
    );
    insert into public.public_claim_throttle (scope_key)
    values (_phone_scope)
    on conflict (scope_key) do nothing;

    select * into _throttle
    from public.public_claim_throttle t
    where t.scope_key = _phone_scope
    for update;

    if _throttle.window_started_at <= now() - interval '60 seconds' then
      update public.public_claim_throttle
      set window_started_at = now(), request_count = 1
      where scope_key = _phone_scope;
    elsif _throttle.request_count >= 10 then
      raise exception 'Too many claim requests. Please try again in a moment.';
    else
      update public.public_claim_throttle
      set request_count = request_count + 1
      where scope_key = _phone_scope;
    end if;

    perform pg_advisory_xact_lock(
      pg_catalog.hashtext('pass_claim:' || _business.id::text || ':' || _normalized_phone)
    );

    select p.* into _existing_pass
    from public.pass_instances p
    where p.business_id = _business.id
      and (
        p.phone = _normalized_phone
        or p.phone = trim(_phone)
        or public.normalize_customer_phone(p.phone) = _normalized_phone
      )
    limit 1;

    if _existing_pass.id is not null then
      -- Duplicate phone: prevent duplicate creation AND do NOT leak existing serial,
      -- balance, or WalletWallet identifier to an unauthenticated phone caller.
      return query
      select
        null::text,
        _business.program_type,
        _business.name_en,
        coalesce(_business.offer_en, ''),
        coalesce(_business.target_stamps, 9),
        coalesce(_business.sar_per_point, 10),
        coalesce(_business.points_per_reward, 100),
        null::integer,
        null::integer,
        null::boolean,
        null::text,
        true,
        null::text;
      return;
    end if;
  else
    select count(*) into _recent_anon_burst
    from public.pass_instances pi
    where pi.business_id = _business.id
      and pi.phone is null
      and pi.created_at >= (now() - interval '10 seconds');

    if _recent_anon_burst >= 60 then
      raise exception 'Too many guest pass requests. Please try again in a moment.';
    end if;
  end if;

  -- 3. Generate unique PP-XXXXX (or 6-digit) serial & high-entropy access credential
  select count(*) into _biz_pass_count
  from public.pass_instances pi
  where pi.business_id = _business.id;

  _digits := case when _biz_pass_count >= 90000 then 6 else 5 end;
  _candidate_serial := null;

  for _attempt in 1..20 loop
    declare
      _min_val integer := case when _digits = 6 then 100000 else 10000 end;
      _span integer := case when _digits = 6 then 900000 else 90000 end;
      _num integer;
      _try text;
    begin
      if _attempt > 12 then
        _digits := 6;
        _min_val := 100000;
        _span := 900000;
      end if;
      _num := _min_val + floor(pg_catalog.random() * _span)::integer;
      _try := 'PP-' || _num::text;
      if not exists (select 1 from public.pass_instances p where p.serial = _try) then
        _candidate_serial := _try;
        exit;
      end if;
    end;
  end loop;

  if _candidate_serial is null then
    _candidate_serial := 'PP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  end if;

  _access_token := encode(extensions.gen_random_bytes(24), 'hex');
  _access_token_hash := extensions.digest(_access_token, 'sha256');

  return query
  insert into public.pass_instances (
    business_slug,
    business_id,
    phone,
    serial,
    program_type,
    stamps,
    access_token_hash
  )
  values (
    _business.slug,
    _business.id,
    _normalized_phone,
    _candidate_serial,
    _business.program_type,
    _initial_stamps,
    _access_token_hash
  )
  returning
    pass_instances.serial,
    pass_instances.program_type,
    _business.name_en,
    coalesce(_business.offer_en, ''),
    coalesce(_business.target_stamps, 9),
    coalesce(_business.sar_per_point, 10),
    coalesce(_business.points_per_reward, 100),
    pass_instances.stamps,
    pass_instances.points,
    pass_instances.morphed,
    pass_instances.wallet_serial,
    false,
    _access_token;
end;
$$;

revoke all on function public.claim_public_pass(text, text) from public;
grant execute on function public.claim_public_pass(text, text) to anon, authenticated, service_role;

-- ============================================================================
-- 6. SECURE cashier_lookup_pass (MANDATORY SESSION + PER-SESSION THROTTLE)
-- ============================================================================

create table if not exists public.cashier_lookup_throttle (
  session_id uuid primary key references public.cashier_sessions(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  lookup_count integer not null default 0
);

alter table public.cashier_lookup_throttle enable row level security;
revoke all on public.cashier_lookup_throttle from public, anon, authenticated;
grant all on public.cashier_lookup_throttle to service_role;

drop function if exists public.cashier_lookup_pass(text, text, text);

create or replace function public.cashier_lookup_pass(
  _slug text,
  _query text,
  _session_token text
)
returns table (
  pass_serial text,
  program_type public.program_type,
  business_name text,
  business_offer text,
  business_target_stamps integer,
  business_sar_per_point integer,
  business_points_per_reward integer,
  pass_stamps integer,
  pass_points integer,
  pass_morphed boolean,
  customer_phone text,
  customer_name text,
  rewards_redeemed integer,
  total_stamps integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  _business public.businesses%rowtype;
  _auth record;
  _throttle public.cashier_lookup_throttle%rowtype;
  _clean_query text;
  _norm_phone text;
  _pass public.pass_instances%rowtype;
  _redeemed integer := 0;
  _total_stamps_issued integer := 0;
begin
  if _session_token is null or trim(_session_token) = '' then
    raise exception 'Cashier session invalid or expired';
  end if;

  select b, s.id as session_id, s.staff_id, s.branch_id
  into _auth
  from public.cashier_sessions s
  join public.businesses b on b.id = s.business_id
  where s.token_hash = extensions.digest(_session_token, 'sha256')
    and s.expires_at > now()
    and s.revoked_at is null
    and b.slug = lower(trim(_slug))
    and b.status = 'active'
  limit 1;

  if not found then
    raise exception 'Cashier session invalid or expired';
  end if;

  _business := _auth.b;

  if _auth.staff_id is not null and (
    _auth.branch_id is null or not exists (
      select 1
      from public.staff_members sm
      join public.branches br
        on br.id = _auth.branch_id and br.business_id = sm.business_id
      join public.staff_branch_assignments a
        on a.business_id = sm.business_id and a.staff_id = sm.id and a.branch_id = br.id
      where sm.id = _auth.staff_id
        and sm.business_id = _business.id
        and sm.status = 'active'
        and br.status = 'active'
    )
  ) then
    raise exception 'Cashier session invalid or expired';
  end if;

  -- Generous per-session rate limit (120 lookups / 60s) to stop scraping without affecting POS
  insert into public.cashier_lookup_throttle (session_id)
  values (_auth.session_id)
  on conflict (session_id) do nothing;

  select * into _throttle
  from public.cashier_lookup_throttle t
  where t.session_id = _auth.session_id
  for update;

  if _throttle.window_started_at <= now() - interval '60 seconds' then
    update public.cashier_lookup_throttle
    set window_started_at = now(), lookup_count = 1
    where session_id = _auth.session_id;
  elsif _throttle.lookup_count >= 120 then
    raise exception 'Too many lookup requests. Please wait a moment.';
  else
    update public.cashier_lookup_throttle
    set lookup_count = lookup_count + 1
    where session_id = _auth.session_id;
  end if;

  _clean_query := trim(coalesce(_query, ''));
  if _clean_query = '' then
    return;
  end if;

  -- 1. Exact or case-insensitive serial / wallet_serial match within this business only
  select * into _pass
  from public.pass_instances p
  where p.business_id = _business.id
    and (
      p.serial = _clean_query
      or lower(p.serial) = lower(_clean_query)
      or p.wallet_serial = _clean_query
    )
  order by p.created_at asc
  limit 1;

  -- 2. Phone match within this business only
  if not found then
    _norm_phone := public.normalize_customer_phone(_clean_query);
    if _norm_phone is not null then
      select * into _pass
      from public.pass_instances p
      where p.business_id = _business.id
        and (
          p.phone = _norm_phone
          or p.phone = _clean_query
        )
      order by p.created_at asc
      limit 1;
    end if;
  end if;

  if found then
    select
      coalesce(count(case when t.action = 'redeem' then 1 end), 0)::integer,
      coalesce(sum(case when t.stamp_delta > 0 then t.stamp_delta else 0 end), 0)::integer
    into _redeemed, _total_stamps_issued
    from public.pass_transactions t
    where t.pass_serial = _pass.serial
      and t.business_id = _business.id;

    return query
    select
      _pass.serial,
      _pass.program_type,
      _business.name_en,
      coalesce(_business.offer_en, ''),
      coalesce(_business.target_stamps, 9),
      coalesce(_business.sar_per_point, 10),
      coalesce(_business.points_per_reward, 100),
      _pass.stamps,
      _pass.points,
      _pass.morphed,
      _pass.phone,
      case
        when _pass.phone is not null then 'Customer (' || right(_pass.phone, 4) || ')'
        else 'Loyalty Member'
      end as customer_name,
      _redeemed,
      _total_stamps_issued;
    return;
  end if;
end;
$$;

revoke all on function public.cashier_lookup_pass(text, text, text) from public;
grant execute on function public.cashier_lookup_pass(text, text, text) to anon, authenticated, service_role;

-- ============================================================================
-- 7. STRICT IDEMPOTENCY (WITH PAYLOAD CONFLICT CHECK) & ATOMIC MULTI-STAMP
-- ============================================================================

alter table public.pass_transactions
  add column if not exists idempotency_key text;

create unique index if not exists idx_pass_transactions_business_idempotency
  on public.pass_transactions (business_id, idempotency_key)
  where idempotency_key is not null;

drop function if exists public.cashier_apply_action(text, text, text, text, numeric);
drop function if exists public.cashier_apply_action(text, text, text, text, numeric, integer, text);

create or replace function public.cashier_apply_action(
  _slug text,
  _session_token text,
  _serial text,
  _action text,
  _amount_sar numeric default null,
  _count integer default 1,
  _idempotency_key text default null
)
returns table (
  wallet_serial text,
  pass_serial text,
  pass_program_type public.program_type,
  pass_stamps integer,
  pass_points integer,
  pass_morphed boolean,
  business_name text,
  business_offer text,
  business_target_stamps integer,
  business_sar_per_point integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  _business public.businesses%rowtype;
  _authorization record;
  _pass public.pass_instances%rowtype;
  _existing_tx public.pass_transactions%rowtype;
  _clean_idem text;
  _effective_count integer := coalesce(_count, 1);
  _earned_points integer := 0;
  _stamp_delta integer := 0;
  _points_delta integer := 0;
  _morph_applied boolean := false;
  _next_stamps integer;
  _next_points integer;
  _next_morphed boolean;
begin
  if _action not in ('stamp', 'points', 'redeem') then
    raise exception 'Unsupported loyalty action';
  end if;

  if _effective_count < 1 or _effective_count > 20 then
    raise exception 'Stamp count must be between 1 and 20';
  end if;

  if _action <> 'stamp' and _effective_count <> 1 then
    raise exception 'Count is only supported for stamp actions';
  end if;

  if _action = 'points' and (
    _amount_sar is null or _amount_sar <= 0 or _amount_sar > 100000
    or _amount_sar::text in ('NaN', 'Infinity', '-Infinity')
  ) then
    raise exception 'A valid positive SAR amount is required';
  end if;

  if _action <> 'points' and _amount_sar is not null then
    raise exception 'SAR amount is only accepted for points earning';
  end if;

  select b, s.id as session_id, s.staff_id, s.branch_id, s.device_name
  into _authorization
  from public.cashier_sessions s
  join public.businesses b on b.id = s.business_id
  where s.token_hash = extensions.digest(coalesce(_session_token, ''), 'sha256')
    and s.expires_at > now()
    and s.revoked_at is null
    and b.slug = lower(trim(_slug))
    and b.status = 'active'
  for update of s;

  if not found then
    raise exception 'Cashier session invalid or expired';
  end if;

  _business := _authorization.b;

  if _authorization.staff_id is not null and (
    _authorization.branch_id is null or not exists (
      select 1
      from public.staff_members sm
      join public.branches br
        on br.id = _authorization.branch_id and br.business_id = sm.business_id
      join public.staff_branch_assignments a
        on a.business_id = sm.business_id and a.staff_id = sm.id and a.branch_id = br.id
      where sm.id = _authorization.staff_id
        and sm.business_id = _business.id
        and sm.status = 'active'
        and br.status = 'active'
    )
  ) then
    raise exception 'Cashier session invalid or expired';
  end if;

  update public.cashier_sessions set last_used_at = now()
  where id = _authorization.session_id;

  _clean_idem := nullif(trim(coalesce(_idempotency_key, '')), '');
  if _clean_idem is null then
    raise exception 'Idempotency key is required';
  end if;

  -- Serialize concurrent requests sharing the same idempotency_key (even across different passes)
  perform pg_advisory_xact_lock(
    pg_catalog.hashtext('idem:' || _business.id::text || ':' || _clean_idem)
  );

  select p.* into _pass
  from public.pass_instances p
  where p.serial = trim(_serial)
    and p.business_id = _business.id
  for update;

  if not found then
    raise exception 'Pass does not belong to this business';
  end if;

  select t.* into _existing_tx
  from public.pass_transactions t
  where t.business_id = _business.id
    and t.idempotency_key = _clean_idem
  limit 1;

  if found then
    if _existing_tx.pass_serial <> _pass.serial
      or _existing_tx.action <> _action
      or (_existing_tx.amount_sar is distinct from case when _action = 'points' then _amount_sar else null end)
      or (_action = 'stamp' and _existing_tx.stamp_delta is distinct from _effective_count)
    then
      raise exception 'Idempotency key conflict: payload mismatch';
    end if;

    return query
    select
      _pass.wallet_serial,
      _existing_tx.pass_serial,
      _existing_tx.program_type,
      coalesce(_existing_tx.stamps_after, _pass.stamps),
      coalesce(_existing_tx.points_after, _pass.points),
      coalesce(_existing_tx.morphed_after, _pass.morphed),
      _business.name_en,
      coalesce(_business.offer_en, ''),
      coalesce(_business.target_stamps, 9),
      coalesce(_business.sar_per_point, 10);
    return;
  end if;

  if _pass.stamps < 0 or _pass.points < 0 then
    raise exception 'Pass has invalid historical loyalty balance';
  end if;

  if _pass.morphed and _pass.program_type <> 'coupon_morph' then
    raise exception 'Pass has invalid historical morph state';
  end if;

  case _pass.program_type
    when 'stamp' then
      if _action not in ('stamp', 'redeem') then
        raise exception 'Action is not valid for a stamp program';
      end if;
      if _business.target_stamps is null or _business.target_stamps <= 0 then
        raise exception 'Business stamp target is invalid';
      end if;
      if _action = 'stamp' then
        _stamp_delta := _effective_count;
      elsif _pass.stamps < _business.target_stamps then
        raise exception 'Insufficient stamps for reward redemption';
      else
        _stamp_delta := -_business.target_stamps;
      end if;

    when 'points' then
      if _action not in ('points', 'redeem') then
        raise exception 'Action is not valid for a points program';
      end if;
      if _action = 'points' then
        if _business.sar_per_point is null or _business.sar_per_point <= 0 then
          raise exception 'Business points earn rate is invalid';
        end if;
        _earned_points := floor(_amount_sar / _business.sar_per_point)::integer;
        _points_delta := _earned_points;
      else
        if _business.points_per_reward <= 0 then
          raise exception 'Business points reward threshold is invalid';
        end if;
        if _pass.points < _business.points_per_reward then
          raise exception 'Insufficient points for reward redemption';
        end if;
        _points_delta := -_business.points_per_reward;
      end if;

    when 'coupon_morph' then
      if not _pass.morphed then
        if _action <> 'redeem' then
          raise exception 'Introductory coupon must be redeemed before loyalty earning';
        end if;
        if _business.target_stamps is null or _business.target_stamps <= 0 then
          raise exception 'Business stamp target is invalid';
        end if;
        _morph_applied := true;
      else
        if _action not in ('stamp', 'redeem') then
          raise exception 'Morphed coupon pass uses stamp actions';
        end if;
        if _business.target_stamps is null or _business.target_stamps <= 0 then
          raise exception 'Business stamp target is invalid';
        end if;
        if _action = 'stamp' then
          _stamp_delta := _effective_count;
        elsif _pass.stamps < _business.target_stamps then
          raise exception 'Insufficient stamps for reward redemption';
        else
          _stamp_delta := -_business.target_stamps;
        end if;
      end if;
  end case;

  _next_stamps := _pass.stamps + _stamp_delta;
  _next_points := _pass.points + _points_delta;
  _next_morphed := _pass.morphed or _morph_applied;

  if _next_stamps < 0 or _next_points < 0 then
    raise exception 'Loyalty operation would create a negative balance';
  end if;

  update public.pass_instances
  set stamps = _next_stamps,
      points = _next_points,
      morphed = _next_morphed,
      last_visit_at = now()
  where id = _pass.id;

  insert into public.pass_transactions (
    pass_serial, business_id, action, amount_sar, program_type,
    stamp_delta, points_delta, morph_applied, stamps_after,
    points_after, morphed_after, branch_id, staff_id,
    cashier_session_id, cashier_device_name, idempotency_key
  ) values (
    _pass.serial, _business.id, _action,
    case when _action = 'points' then _amount_sar else null end,
    _pass.program_type, _stamp_delta, _points_delta, _morph_applied,
    _next_stamps, _next_points, _next_morphed,
    _authorization.branch_id, _authorization.staff_id,
    _authorization.session_id, _authorization.device_name,
    _clean_idem
  );

  return query
  select
    _pass.wallet_serial,
    _pass.serial,
    _pass.program_type,
    _next_stamps,
    _next_points,
    _next_morphed,
    _business.name_en,
    coalesce(_business.offer_en, ''),
    coalesce(_business.target_stamps, 9),
    coalesce(_business.sar_per_point, 10);
end;
$$;

revoke all on function public.cashier_apply_action(text, text, text, text, numeric, integer, text) from public;
grant execute on function public.cashier_apply_action(text, text, text, text, numeric, integer, text) to anon, authenticated, service_role;

commit;
