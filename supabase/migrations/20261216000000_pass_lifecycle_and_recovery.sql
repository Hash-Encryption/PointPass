-- ============================================================================
-- PointPass — Immutable Pass Versioning, Frozen Rewards, Loyalty Ledger,
-- Cashier Undo, Pass Options, and Authorized Single-Customer Recovery
-- 20261216000000_pass_lifecycle_and_recovery.sql
-- ============================================================================

begin;

-- ============================================================================
-- 1. SCHEMA ADDITIONS ON EXISTING TABLES
-- ============================================================================

alter table public.businesses
  add column if not exists design_version integer not null default 1;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'businesses_design_version_positive'
      and conrelid = 'public.businesses'::regclass
  ) then
    alter table public.businesses
      add constraint businesses_design_version_positive
      check (design_version >= 1);
  end if;
end $$;

-- ============================================================================
-- 2. IMMUTABLE OFFER VERSIONS TABLE
-- ============================================================================

create table if not exists public.offer_versions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  version integer not null check (version >= 1),
  mode text not null default 'stamp' check (mode in ('stamp', 'points')),
  target_stamps integer not null check (target_stamps >= 1),
  reward_title_en text,
  reward_title_ar text,
  earn_rule_json jsonb,
  is_current boolean not null default false,
  created_at timestamptz not null default now(),
  constraint offer_versions_reward_title_nonempty check (
    nullif(trim(coalesce(reward_title_en, '')), '') is not null
    or nullif(trim(coalesce(reward_title_ar, '')), '') is not null
  )
);

create unique index if not exists offer_versions_business_version_uidx
  on public.offer_versions (business_id, version);

create unique index if not exists offer_versions_one_current_per_business_uidx
  on public.offer_versions (business_id)
  where is_current = true;

create index if not exists offer_versions_business_created_idx
  on public.offer_versions (business_id, created_at desc);

alter table public.offer_versions enable row level security;
revoke all on public.offer_versions from public, anon, authenticated;
grant select on public.offer_versions to authenticated;
grant all on public.offer_versions to service_role;

drop policy if exists "merchant reads own offer versions" on public.offer_versions;
create policy "merchant reads own offer versions"
on public.offer_versions for select to authenticated
using (public.can_manage_business(auth.uid(), business_id));

-- Backfill existing businesses with version = 1, is_current = true
insert into public.offer_versions (
  business_id,
  version,
  mode,
  target_stamps,
  reward_title_en,
  reward_title_ar,
  is_current
)
select
  b.id,
  1,
  case when b.program_type = 'points' then 'points' else 'stamp' end,
  greatest(1, coalesce(b.target_stamps, 8)),
  coalesce(nullif(trim(b.offer_en), ''), nullif(trim(b.offer_ar), ''), 'Free Reward'),
  nullif(trim(b.offer_ar), ''),
  true
from public.businesses b
where not exists (
  select 1 from public.offer_versions ov where ov.business_id = b.id
);

-- ============================================================================
-- 3. PASS INSTANCES LIFECYCLE & PREFERENCE COLUMNS
-- ============================================================================

alter table public.pass_instances
  add column if not exists offer_version_id uuid references public.offer_versions(id) on delete set null,
  add column if not exists allow_geo_alerts boolean not null default true,
  add column if not exists preferred_lang text not null default 'en';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pass_instances_preferred_lang_check'
      and conrelid = 'public.pass_instances'::regclass
  ) then
    alter table public.pass_instances
      add constraint pass_instances_preferred_lang_check
      check (preferred_lang in ('en', 'ar'));
  end if;
end $$;

create index if not exists pass_instances_business_offer_version_idx
  on public.pass_instances (business_id, offer_version_id);

-- Link existing pass_instances to their business's current v1 offer version
update public.pass_instances p
set offer_version_id = ov.id
from public.offer_versions ov
where ov.business_id = p.business_id
  and ov.is_current = true
  and p.offer_version_id is null;

-- ============================================================================
-- 4. FROZEN CUSTOMER REWARDS TABLE
-- ============================================================================

create table if not exists public.customer_rewards (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  pass_instance_id uuid not null references public.pass_instances(id) on delete cascade,
  offer_version_id uuid not null references public.offer_versions(id) on delete restrict,
  reward_title_snapshot_en text,
  reward_title_snapshot_ar text,
  status text not null default 'unlocked' check (status in ('unlocked', 'redeemed', 'voided')),
  unlocked_at timestamptz not null default now(),
  redeemed_at timestamptz,
  redeemed_by_cashier_id uuid references public.staff_members(id) on delete set null
);

create index if not exists customer_rewards_pass_status_idx
  on public.customer_rewards (pass_instance_id, status, unlocked_at asc);

create index if not exists customer_rewards_business_status_idx
  on public.customer_rewards (business_id, status);

alter table public.customer_rewards enable row level security;
revoke all on public.customer_rewards from public, anon, authenticated;
grant select on public.customer_rewards to authenticated;
grant all on public.customer_rewards to service_role;

drop policy if exists "merchant reads own customer rewards" on public.customer_rewards;
create policy "merchant reads own customer rewards"
on public.customer_rewards for select to authenticated
using (public.can_manage_business(auth.uid(), business_id));

-- ============================================================================
-- 5. APPEND-ONLY LOYALTY LEDGER TABLE
-- ============================================================================

create table if not exists public.loyalty_ledger (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  pass_instance_id uuid not null references public.pass_instances(id) on delete cascade,
  offer_version_id uuid references public.offer_versions(id) on delete set null,
  event_type text not null check (
    event_type in (
      'stamp_add',
      'points_add',
      'reward_unlock',
      'reward_redeem',
      'undo',
      'version_upgrade',
      'pass_option_change',
      'pass_recovery_issued'
    )
  ),
  delta integer not null default 0,
  actor_type text not null default 'system' check (actor_type in ('owner', 'cashier', 'system')),
  actor_cashier_id uuid references public.staff_members(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists loyalty_ledger_pass_created_idx
  on public.loyalty_ledger (pass_instance_id, created_at desc);

create index if not exists loyalty_ledger_business_created_idx
  on public.loyalty_ledger (business_id, created_at desc);

alter table public.loyalty_ledger enable row level security;
revoke all on public.loyalty_ledger from public, anon, authenticated;
grant select on public.loyalty_ledger to authenticated;
grant all on public.loyalty_ledger to service_role;

drop policy if exists "merchant reads own loyalty ledger" on public.loyalty_ledger;
create policy "merchant reads own loyalty ledger"
on public.loyalty_ledger for select to authenticated
using (public.can_manage_business(auth.uid(), business_id));

-- ============================================================================
-- 6. AUTHORIZED SINGLE-CUSTOMER PASS RECOVERY TOKENS
-- ============================================================================

create table if not exists public.pass_recovery_tokens (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  pass_instance_id uuid not null references public.pass_instances(id) on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  used_at timestamptz,
  issued_by_type text not null check (issued_by_type in ('owner', 'cashier')),
  issued_by_cashier_id uuid references public.staff_members(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists pass_recovery_tokens_expires_idx
  on public.pass_recovery_tokens (expires_at);

alter table public.pass_recovery_tokens enable row level security;
revoke all on public.pass_recovery_tokens from public, anon, authenticated;
grant all on public.pass_recovery_tokens to service_role;

-- ============================================================================
-- 7. INTERNAL HELPER: ENSURE CURRENT OFFER VERSION
-- ============================================================================

create or replace function public.ensure_current_offer_version(_business_id uuid)
returns public.offer_versions
language plpgsql
security definer
set search_path = ''
as $$
declare
  _ov public.offer_versions%rowtype;
  _biz public.businesses%rowtype;
begin
  select * into _ov
  from public.offer_versions
  where business_id = _business_id
    and is_current = true
  limit 1;

  if found then
    return _ov;
  end if;

  select * into _biz
  from public.businesses
  where id = _business_id;

  if not found then
    raise exception 'Business not found';
  end if;

  insert into public.offer_versions (
    business_id,
    version,
    mode,
    target_stamps,
    reward_title_en,
    reward_title_ar,
    is_current
  )
  values (
    _biz.id,
    1,
    case when _biz.program_type = 'points' then 'points' else 'stamp' end,
    greatest(1, coalesce(_biz.target_stamps, 8)),
    coalesce(nullif(trim(_biz.offer_en), ''), nullif(trim(_biz.offer_ar), ''), 'Free Reward'),
    nullif(trim(_biz.offer_ar), ''),
    true
  )
  on conflict (business_id) where is_current = true do nothing
  returning * into _ov;

  if _ov.id is null then
    select * into _ov
    from public.offer_versions
    where business_id = _business_id
      and is_current = true
    limit 1;
  end if;

  return _ov;
end;
$$;

revoke all on function public.ensure_current_offer_version(uuid) from public, anon, authenticated;
grant execute on function public.ensure_current_offer_version(uuid) to service_role;

-- Auto-seed offer_versions v1 whenever a new business is inserted
create or replace function public.trg_seed_initial_offer_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.ensure_current_offer_version(new.id);
  return new;
end;
$$;

drop trigger if exists businesses_seed_offer_version_trg on public.businesses;
create trigger businesses_seed_offer_version_trg
after insert on public.businesses
for each row
execute function public.trg_seed_initial_offer_version();

-- ============================================================================
-- 8. OFFER LIFECYCLE SUMMARY & PUBLISH NEW OFFER VERSION RPCs
-- ============================================================================

create or replace function public.get_offer_lifecycle_summary(_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  _current public.offer_versions%rowtype;
  _zero_stamp_count integer := 0;
  _mid_cycle_count integer := 0;
  _unlocked_rewards_count integer := 0;
  _legacy_holders_count integer := 0;
  _legacy_breakdown jsonb := '[]'::jsonb;
  _design_version integer := 1;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if not public.can_manage_business(auth.uid(), _business_id) then
    raise exception 'Access denied';
  end if;

  select coalesce(b.design_version, 1) into _design_version
  from public.businesses b
  where b.id = _business_id;

  select * into _current
  from public.offer_versions
  where business_id = _business_id
    and is_current = true
  limit 1;

  select
    count(*) filter (
      where coalesce(p.stamps, 0) = 0
        and not exists (
          select 1 from public.customer_rewards cr
          where cr.pass_instance_id = p.id and cr.status = 'unlocked'
        )
    )::integer,
    count(*) filter (
      where coalesce(p.stamps, 0) > 0
        or exists (
          select 1 from public.customer_rewards cr
          where cr.pass_instance_id = p.id and cr.status = 'unlocked'
        )
    )::integer,
    count(*) filter (
      where _current.id is not null
        and p.offer_version_id is not null
        and p.offer_version_id <> _current.id
    )::integer
  into _zero_stamp_count, _mid_cycle_count, _legacy_holders_count
  from public.pass_instances p
  where p.business_id = _business_id;

  select count(*)::integer into _unlocked_rewards_count
  from public.customer_rewards cr
  where cr.business_id = _business_id
    and cr.status = 'unlocked';

  if _current.id is not null then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'offer_version_id', sub.id,
          'version', sub.version,
          'target_stamps', sub.target_stamps,
          'reward_title_en', sub.reward_title_en,
          'reward_title_ar', sub.reward_title_ar,
          'count', sub.holder_count
        ) order by sub.version desc
      ),
      '[]'::jsonb
    )
    into _legacy_breakdown
    from (
      select
        ov.id,
        ov.version,
        ov.target_stamps,
        ov.reward_title_en,
        ov.reward_title_ar,
        count(p.id)::integer as holder_count
      from public.offer_versions ov
      join public.pass_instances p
        on p.offer_version_id = ov.id
       and p.business_id = _business_id
      where ov.business_id = _business_id
        and ov.id <> _current.id
      group by ov.id, ov.version, ov.target_stamps, ov.reward_title_en, ov.reward_title_ar
      having count(p.id) > 0
    ) sub;
  end if;

  return jsonb_build_object(
    'design_version', _design_version,
    'current_offer', case
      when _current.id is not null then jsonb_build_object(
        'id', _current.id,
        'version', _current.version,
        'mode', _current.mode,
        'target_stamps', _current.target_stamps,
        'reward_title_en', _current.reward_title_en,
        'reward_title_ar', _current.reward_title_ar,
        'created_at', _current.created_at
      )
      else null
    end,
    'zero_stamp_count', coalesce(_zero_stamp_count, 0),
    'mid_cycle_count', coalesce(_mid_cycle_count, 0),
    'unlocked_rewards_count', coalesce(_unlocked_rewards_count, 0),
    'legacy_holders_count', coalesce(_legacy_holders_count, 0),
    'legacy_breakdown', _legacy_breakdown
  );
end;
$$;

revoke all on function public.get_offer_lifecycle_summary(uuid) from public;
grant execute on function public.get_offer_lifecycle_summary(uuid) to authenticated, service_role;

create or replace function public.publish_offer_version(
  _business_id uuid,
  _target_stamps integer,
  _reward_title_en text default null,
  _reward_title_ar text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _prev public.offer_versions%rowtype;
  _next public.offer_versions%rowtype;
  _clean_en text := nullif(trim(coalesce(_reward_title_en, '')), '');
  _clean_ar text := nullif(trim(coalesce(_reward_title_ar, '')), '');
  _migrated_ids uuid[];
  _migrated_count integer := 0;
  _legacy_protected integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if not public.can_manage_business(auth.uid(), _business_id) then
    raise exception 'Access denied';
  end if;

  if _target_stamps is null or _target_stamps < 1 or _target_stamps > 30 then
    raise exception 'Target stamps must be between 1 and 30';
  end if;

  if _clean_en is null and _clean_ar is null then
    raise exception 'At least one reward title (English or Arabic) is required';
  end if;

  -- Lock business row to serialize version increments
  perform 1 from public.businesses where id = _business_id for update;
  if not found then
    raise exception 'Business not found';
  end if;

  _prev := public.ensure_current_offer_version(_business_id);

  update public.offer_versions
  set is_current = false
  where business_id = _business_id
    and is_current = true;

  insert into public.offer_versions (
    business_id,
    version,
    mode,
    target_stamps,
    reward_title_en,
    reward_title_ar,
    is_current
  )
  values (
    _business_id,
    coalesce(_prev.version, 0) + 1,
    'stamp',
    _target_stamps,
    _clean_en,
    _clean_ar,
    true
  )
  returning * into _next;

  update public.businesses
  set target_stamps = _target_stamps,
      offer_en = coalesce(_clean_en, _clean_ar, ''),
      offer_ar = coalesce(_clean_ar, _clean_en, '')
  where id = _business_id;

  -- Auto-migrate 0-stamp customers with zero unlocked rewards immediately
  with migrated as (
    update public.pass_instances p
    set offer_version_id = _next.id
    where p.business_id = _business_id
      and coalesce(p.stamps, 0) = 0
      and p.offer_version_id is distinct from _next.id
      and not exists (
        select 1 from public.customer_rewards cr
        where cr.pass_instance_id = p.id
          and cr.status = 'unlocked'
      )
    returning p.id
  )
  select coalesce(array_agg(id), array[]::uuid[]), count(*)::integer
  into _migrated_ids, _migrated_count
  from migrated;

  if _migrated_count > 0 then
    insert into public.loyalty_ledger (
      business_id,
      pass_instance_id,
      offer_version_id,
      event_type,
      delta,
      actor_type,
      metadata
    )
    select
      _business_id,
      mid,
      _next.id,
      'version_upgrade',
      0,
      'owner',
      jsonb_build_object(
        'reason', 'zero_stamp_auto_migration',
        'from_version', _prev.version,
        'to_version', _next.version
      )
    from unnest(_migrated_ids) as mid;
  end if;

  select count(*)::integer into _legacy_protected
  from public.pass_instances p
  where p.business_id = _business_id
    and p.offer_version_id is distinct from _next.id;

  return jsonb_build_object(
    'offer_version_id', _next.id,
    'version', _next.version,
    'target_stamps', _next.target_stamps,
    'reward_title_en', _next.reward_title_en,
    'reward_title_ar', _next.reward_title_ar,
    'migrated_count', _migrated_count,
    'legacy_protected_count', _legacy_protected,
    'migrated_pass_ids', coalesce(to_jsonb(_migrated_ids), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.publish_offer_version(uuid, integer, text, text) from public;
grant execute on function public.publish_offer_version(uuid, integer, text, text) to authenticated, service_role;

-- ============================================================================
-- 9. PUBLIC CLAIM WITH preferred_lang & OPTION B SECURITY BOUNDARY
-- Keep exact 2-arg signature public.claim_public_pass(text, text) intact for
-- verify_security_tenant_isolation.sql and add 3-arg overload with _preferred_lang.
-- ============================================================================

create or replace function public.claim_public_pass_with_lang(
  _slug text,
  _phone text default null,
  _preferred_lang text default 'en'
)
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
  _current_offer public.offer_versions%rowtype;
  _normalized_phone text;
  _clean_lang text := case when lower(trim(coalesce(_preferred_lang, 'en'))) = 'ar' then 'ar' else 'en' end;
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
  select b.* into _business
  from public.businesses b
  where b.slug = lower(trim(_slug))
    and b.status = 'active';

  if not found then
    raise exception 'Business not found or inactive';
  end if;

  _current_offer := public.ensure_current_offer_version(_business.id);

  -- DB-backed per-business claim rate limit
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

  if _phone is not null and trim(_phone) <> '' then
    _normalized_phone := public.normalize_customer_phone(_phone);
    if _normalized_phone is null then
      raise exception 'Phone identifier must contain a valid phone number';
    end if;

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
    order by (p.wallet_serial is not null) desc, p.created_at asc
    limit 1;

    if _existing_pass.id is not null then
      -- Option B Security Hardening:
      -- If a pass was already claimed/issued (wallet_serial or access_token_hash present),
      -- NEVER leak serial, stamps, wallet_serial, or access_token to an unauthenticated phone caller.
      if _existing_pass.wallet_serial is not null or _existing_pass.access_token_hash is not null then
        return query
        select
          null::text,
          _business.program_type,
          _business.name_en,
          coalesce(_current_offer.reward_title_en, _business.offer_en, ''),
          coalesce(_current_offer.target_stamps, _business.target_stamps, 9),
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

      -- Pre-pass phone-only exception (wallet_serial IS NULL AND access_token_hash IS NULL):
      -- Hydrate pre-pass visits onto the merchant's latest is_current offer version on first install.
      _access_token := encode(extensions.gen_random_bytes(24), 'hex');
      _access_token_hash := extensions.digest(_access_token, 'sha256');

      update public.pass_instances
      set offer_version_id = _current_offer.id,
          preferred_lang = _clean_lang,
          access_token_hash = _access_token_hash
      where id = _existing_pass.id;

      return query
      select
        _existing_pass.serial,
        _existing_pass.program_type,
        _business.name_en,
        coalesce(_current_offer.reward_title_en, _business.offer_en, ''),
        coalesce(_current_offer.target_stamps, _business.target_stamps, 9),
        coalesce(_business.sar_per_point, 10),
        coalesce(_business.points_per_reward, 100),
        _existing_pass.stamps,
        _existing_pass.points,
        _existing_pass.morphed,
        _existing_pass.wallet_serial,
        false,
        _access_token;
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
    access_token_hash,
    offer_version_id,
    preferred_lang,
    allow_geo_alerts
  )
  values (
    _business.slug,
    _business.id,
    _normalized_phone,
    _candidate_serial,
    _business.program_type,
    _initial_stamps,
    _access_token_hash,
    _current_offer.id,
    _clean_lang,
    true
  )
  returning
    pass_instances.serial,
    pass_instances.program_type,
    _business.name_en,
    coalesce(_current_offer.reward_title_en, _business.offer_en, ''),
    coalesce(_current_offer.target_stamps, _business.target_stamps, 9),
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

revoke all on function public.claim_public_pass_with_lang(text, text, text) from public;
grant execute on function public.claim_public_pass_with_lang(text, text, text) to anon, authenticated, service_role;

-- Preserve 2-argument public.claim_public_pass(text, text) wrapper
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
language sql
security definer
set search_path = ''
as $$
  select * from public.claim_public_pass_with_lang(_slug, _phone, 'en');
$$;

revoke all on function public.claim_public_pass(text, text) from public;
grant execute on function public.claim_public_pass(text, text) to anon, authenticated, service_role;

-- ============================================================================
-- 10. ENHANCED cashier_lookup_pass (VERSIONED OFFER + FROZEN REWARDS + OPTIONS)
-- ============================================================================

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
  total_stamps integer,
  pass_instance_id uuid,
  offer_version_id uuid,
  offer_version integer,
  is_legacy_offer boolean,
  current_offer_version integer,
  current_offer_target_stamps integer,
  current_offer_title_en text,
  current_offer_title_ar text,
  offer_title_en text,
  offer_title_ar text,
  unlocked_rewards_count integer,
  unlocked_rewards jsonb,
  allow_geo_alerts boolean,
  preferred_lang text,
  wallet_attached boolean,
  last_undoable_ledger_id uuid,
  last_undoable_event_type text,
  last_undoable_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  _business public.businesses%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _auth record;
  _throttle public.cashier_lookup_throttle%rowtype;
  _clean_query text;
  _norm_phone text;
  _pass public.pass_instances%rowtype;
  _redeemed integer := 0;
  _total_stamps_issued integer := 0;
  _unlocked_count integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
  _undo_row record;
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

  if not found then
    _norm_phone := public.normalize_customer_phone(_clean_query);
    if _norm_phone is not null then
      select * into _pass
      from public.pass_instances p
      where p.business_id = _business.id
        and (
          p.phone = _norm_phone
          or p.phone = _clean_query
          or public.normalize_customer_phone(p.phone) = _norm_phone
        )
      order by (p.wallet_serial is not null) desc, p.created_at asc
      limit 1;
    end if;
  end if;

  if not found then
    return;
  end if;

  _current_offer := public.ensure_current_offer_version(_business.id);
  if _pass.offer_version_id is not null then
    select * into _pass_offer
    from public.offer_versions
    where id = _pass.offer_version_id;
  end if;
  if _pass_offer.id is null then
    _pass_offer := _current_offer;
  end if;

  select
    coalesce(count(case when t.action = 'redeem' then 1 end), 0)::integer,
    coalesce(sum(case when t.stamp_delta > 0 then t.stamp_delta else 0 end), 0)::integer
  into _redeemed, _total_stamps_issued
  from public.pass_transactions t
  where t.pass_serial = _pass.serial
    and t.business_id = _business.id;

  select
    count(*)::integer,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', cr.id,
          'offer_version_id', cr.offer_version_id,
          'reward_title_snapshot_en', cr.reward_title_snapshot_en,
          'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
          'unlocked_at', cr.unlocked_at,
          'offer_version', ov.version
        ) order by cr.unlocked_at asc
      ),
      '[]'::jsonb
    )
  into _unlocked_count, _unlocked_json
  from public.customer_rewards cr
  left join public.offer_versions ov on ov.id = cr.offer_version_id
  where cr.pass_instance_id = _pass.id
    and cr.status = 'unlocked';

  -- Find latest undoable stamp_add or reward_redeem within 10 minutes that hasn't been undone
  select l.id, l.event_type, l.created_at
  into _undo_row
  from public.loyalty_ledger l
  where l.pass_instance_id = _pass.id
    and l.business_id = _business.id
    and l.event_type in ('stamp_add', 'reward_redeem')
    and l.created_at >= now() - interval '10 minutes'
    and not exists (
      select 1 from public.loyalty_ledger u
      where u.pass_instance_id = _pass.id
        and u.event_type = 'undo'
        and (u.metadata->>'target_ledger_id') = l.id::text
    )
  order by l.created_at desc
  limit 1;

  return query
  select
    _pass.serial,
    _pass.program_type,
    _business.name_en,
    coalesce(_pass_offer.reward_title_en, _business.offer_en, ''),
    coalesce(_pass_offer.target_stamps, _business.target_stamps, 9),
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
    _total_stamps_issued,
    _pass.id,
    _pass_offer.id,
    _pass_offer.version,
    (_pass_offer.id <> _current_offer.id) as is_legacy_offer,
    _current_offer.version,
    _current_offer.target_stamps,
    _current_offer.reward_title_en,
    _current_offer.reward_title_ar,
    _pass_offer.reward_title_en,
    _pass_offer.reward_title_ar,
    coalesce(_unlocked_count, 0),
    _unlocked_json,
    coalesce(_pass.allow_geo_alerts, true),
    coalesce(_pass.preferred_lang, 'en'),
    (_pass.wallet_serial is not null),
    _undo_row.id,
    _undo_row.event_type,
    _undo_row.created_at;
end;
$$;

revoke all on function public.cashier_lookup_pass(text, text, text) from public;
grant execute on function public.cashier_lookup_pass(text, text, text) to anon, authenticated, service_role;

-- ============================================================================
-- 11. VERSIONED cashier_apply_action (FROZEN REWARDS + OVERFLOW + AUTO-UPGRADE)
-- Preserves exact signature & first 10 return columns for backwards compatibility.
-- ============================================================================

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
  business_sar_per_point integer,
  ledger_id uuid,
  unlocked_rewards_count integer,
  upgraded_to_latest boolean,
  offer_version integer,
  offer_title_en text,
  offer_title_ar text,
  preferred_lang text,
  allow_geo_alerts boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  _business public.businesses%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _final_offer public.offer_versions%rowtype;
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
  _next_offer_id uuid;
  _overflow integer := 0;
  _unlocked_ids uuid[] := array[]::uuid[];
  _new_reward_id uuid;
  _redeem_reward public.customer_rewards%rowtype;
  _remaining_unlocked integer := 0;
  _upgraded boolean := false;
  _main_ledger_id uuid;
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

  _current_offer := public.ensure_current_offer_version(_business.id);
  if _pass.offer_version_id is not null then
    select * into _pass_offer
    from public.offer_versions
    where id = _pass.offer_version_id;
  end if;
  if _pass_offer.id is null then
    _pass_offer := _current_offer;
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

    select count(*)::integer into _remaining_unlocked
    from public.customer_rewards cr
    where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

    return query
    select
      _pass.wallet_serial,
      _existing_tx.pass_serial,
      _existing_tx.program_type,
      coalesce(_existing_tx.stamps_after, _pass.stamps),
      coalesce(_existing_tx.points_after, _pass.points),
      coalesce(_existing_tx.morphed_after, _pass.morphed),
      _business.name_en,
      coalesce(_pass_offer.reward_title_en, _business.offer_en, ''),
      coalesce(_pass_offer.target_stamps, _business.target_stamps, 9),
      coalesce(_business.sar_per_point, 10),
      null::uuid,
      _remaining_unlocked,
      false,
      _pass_offer.version,
      _pass_offer.reward_title_en,
      _pass_offer.reward_title_ar,
      coalesce(_pass.preferred_lang, 'en'),
      coalesce(_pass.allow_geo_alerts, true);
    return;
  end if;

  if _pass.stamps < 0 or _pass.points < 0 then
    raise exception 'Pass has invalid historical loyalty balance';
  end if;

  if _pass.morphed and _pass.program_type <> 'coupon_morph' then
    raise exception 'Pass has invalid historical morph state';
  end if;

  _next_offer_id := _pass_offer.id;
  _next_stamps := _pass.stamps;
  _next_points := _pass.points;
  _next_morphed := _pass.morphed;

  case _pass.program_type
    when 'stamp' then
      if _action not in ('stamp', 'redeem') then
        raise exception 'Action is not valid for a stamp program';
      end if;

      if _action = 'stamp' then
        _stamp_delta := _effective_count;
        _next_stamps := _pass.stamps + _effective_count;

        if _next_stamps >= _pass_offer.target_stamps then
          -- Unlock frozen reward on the pass's current offer version
          insert into public.customer_rewards (
            business_id,
            pass_instance_id,
            offer_version_id,
            reward_title_snapshot_en,
            reward_title_snapshot_ar,
            status
          )
          values (
            _business.id,
            _pass.id,
            _pass_offer.id,
            _pass_offer.reward_title_en,
            _pass_offer.reward_title_ar,
            'unlocked'
          )
          returning id into _new_reward_id;
          _unlocked_ids := array_append(_unlocked_ids, _new_reward_id);

          insert into public.loyalty_ledger (
            business_id, pass_instance_id, offer_version_id, event_type, delta,
            actor_type, actor_cashier_id, metadata
          ) values (
            _business.id, _pass.id, _pass_offer.id, 'reward_unlock', 0,
            'cashier', _authorization.staff_id,
            jsonb_build_object('reward_id', _new_reward_id, 'offer_version', _pass_offer.version)
          );

          _overflow := _next_stamps - _pass_offer.target_stamps;

          if _overflow > 0 then
            -- Roll overflow into fresh cycle(s) on the merchant's latest is_current offer version
            while _overflow >= _current_offer.target_stamps loop
              insert into public.customer_rewards (
                business_id,
                pass_instance_id,
                offer_version_id,
                reward_title_snapshot_en,
                reward_title_snapshot_ar,
                status
              )
              values (
                _business.id,
                _pass.id,
                _current_offer.id,
                _current_offer.reward_title_en,
                _current_offer.reward_title_ar,
                'unlocked'
              )
              returning id into _new_reward_id;
              _unlocked_ids := array_append(_unlocked_ids, _new_reward_id);

              insert into public.loyalty_ledger (
                business_id, pass_instance_id, offer_version_id, event_type, delta,
                actor_type, actor_cashier_id, metadata
              ) values (
                _business.id, _pass.id, _current_offer.id, 'reward_unlock', 0,
                'cashier', _authorization.staff_id,
                jsonb_build_object('reward_id', _new_reward_id, 'offer_version', _current_offer.version)
              );

              _overflow := _overflow - _current_offer.target_stamps;
            end loop;

            _next_stamps := _overflow;
            if _pass_offer.id <> _current_offer.id then
              _next_offer_id := _current_offer.id;
              _upgraded := true;
              insert into public.loyalty_ledger (
                business_id, pass_instance_id, offer_version_id, event_type, delta,
                actor_type, actor_cashier_id, metadata
              ) values (
                _business.id, _pass.id, _current_offer.id, 'version_upgrade', 0,
                'cashier', _authorization.staff_id,
                jsonb_build_object(
                  'reason', 'overflow_new_cycle',
                  'from_offer_version_id', _pass_offer.id,
                  'to_offer_version_id', _current_offer.id
                )
              );
            end if;
          else
            -- Exact target reached (e.g. 5/5 or 8/8): keep stamps at target until redeemed
            _next_stamps := _pass_offer.target_stamps;
          end if;
        end if;

        insert into public.loyalty_ledger (
          business_id, pass_instance_id, offer_version_id, event_type, delta,
          actor_type, actor_cashier_id, metadata
        ) values (
          _business.id, _pass.id, _next_offer_id, 'stamp_add', _effective_count,
          'cashier', _authorization.staff_id,
          jsonb_build_object(
            'prev_stamps', _pass.stamps,
            'next_stamps', _next_stamps,
            'prev_offer_version_id', _pass_offer.id,
            'next_offer_version_id', _next_offer_id,
            'unlocked_reward_ids', to_jsonb(_unlocked_ids)
          )
        )
        returning id into _main_ledger_id;

      else
        -- Redeem action: prefer oldest unlocked frozen reward
        select cr.* into _redeem_reward
        from public.customer_rewards cr
        where cr.pass_instance_id = _pass.id
          and cr.status = 'unlocked'
        order by cr.unlocked_at asc
        limit 1
        for update;

        if found then
          update public.customer_rewards
          set status = 'redeemed',
              redeemed_at = now(),
              redeemed_by_cashier_id = _authorization.staff_id
          where id = _redeem_reward.id;

          -- If stamps were sitting at exact target (no overflow rolled yet), reset to 0;
          -- if overflow already rolled stamps into a fresh cycle (< target), preserve overflow!
          if _pass.stamps >= _pass_offer.target_stamps then
            _stamp_delta := -_pass_offer.target_stamps;
            _next_stamps := greatest(0, _pass.stamps - _pass_offer.target_stamps);
          else
            _stamp_delta := 0;
            _next_stamps := _pass.stamps;
          end if;
        elsif _pass.stamps >= _pass_offer.target_stamps then
          -- Legacy pass that reached target before frozen rewards table existed
          _stamp_delta := -_pass_offer.target_stamps;
          _next_stamps := _pass.stamps - _pass_offer.target_stamps;
        else
          raise exception 'Insufficient stamps for reward redemption';
        end if;

        select count(*)::integer into _remaining_unlocked
        from public.customer_rewards cr
        where cr.pass_instance_id = _pass.id
          and cr.status = 'unlocked';

        -- Auto-upgrade to latest offer version once all frozen rewards are consumed
        if _remaining_unlocked = 0 and _pass_offer.id <> _current_offer.id then
          _next_offer_id := _current_offer.id;
          _upgraded := true;
          insert into public.loyalty_ledger (
            business_id, pass_instance_id, offer_version_id, event_type, delta,
            actor_type, actor_cashier_id, metadata
          ) values (
            _business.id, _pass.id, _current_offer.id, 'version_upgrade', 0,
            'cashier', _authorization.staff_id,
            jsonb_build_object(
              'reason', 'post_redemption_upgrade',
              'from_offer_version_id', _pass_offer.id,
              'to_offer_version_id', _current_offer.id
            )
          );
        end if;

        insert into public.loyalty_ledger (
          business_id, pass_instance_id, offer_version_id, event_type, delta,
          actor_type, actor_cashier_id, metadata
        ) values (
          _business.id, _pass.id, _next_offer_id, 'reward_redeem', _stamp_delta,
          'cashier', _authorization.staff_id,
          jsonb_build_object(
            'reward_id', _redeem_reward.id,
            'prev_stamps', _pass.stamps,
            'next_stamps', _next_stamps,
            'prev_offer_version_id', _pass_offer.id,
            'next_offer_version_id', _next_offer_id,
            'upgraded', _upgraded
          )
        )
        returning id into _main_ledger_id;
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
      _next_points := _pass.points + _points_delta;

      insert into public.loyalty_ledger (
        business_id, pass_instance_id, offer_version_id, event_type, delta,
        actor_type, actor_cashier_id, metadata
      ) values (
        _business.id, _pass.id, _pass_offer.id,
        case when _action = 'points' then 'points_add' else 'reward_redeem' end,
        _points_delta,
        'cashier', _authorization.staff_id,
        jsonb_build_object('amount_sar', _amount_sar)
      )
      returning id into _main_ledger_id;

    when 'coupon_morph' then
      if not _pass.morphed then
        if _action <> 'redeem' then
          raise exception 'Introductory coupon must be redeemed before loyalty earning';
        end if;
        _morph_applied := true;
        _next_morphed := true;
      else
        if _action not in ('stamp', 'redeem') then
          raise exception 'Morphed coupon pass uses stamp actions';
        end if;
        if _action = 'stamp' then
          _stamp_delta := _effective_count;
          _next_stamps := _pass.stamps + _stamp_delta;
        elsif _pass.stamps < _pass_offer.target_stamps then
          raise exception 'Insufficient stamps for reward redemption';
        else
          _stamp_delta := -_pass_offer.target_stamps;
          _next_stamps := _pass.stamps + _stamp_delta;
        end if;
      end if;
  end case;

  if _next_stamps < 0 or _next_points < 0 then
    raise exception 'Loyalty operation would create a negative balance';
  end if;

  update public.pass_instances
  set stamps = _next_stamps,
      points = _next_points,
      morphed = _next_morphed,
      offer_version_id = _next_offer_id,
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

  select * into _final_offer
  from public.offer_versions
  where id = _next_offer_id;

  select count(*)::integer into _remaining_unlocked
  from public.customer_rewards cr
  where cr.pass_instance_id = _pass.id
    and cr.status = 'unlocked';

  return query
  select
    _pass.wallet_serial,
    _pass.serial,
    _pass.program_type,
    _next_stamps,
    _next_points,
    _next_morphed,
    _business.name_en,
    coalesce(_final_offer.reward_title_en, _business.offer_en, ''),
    coalesce(_final_offer.target_stamps, _business.target_stamps, 9),
    coalesce(_business.sar_per_point, 10),
    _main_ledger_id,
    _remaining_unlocked,
    _upgraded,
    _final_offer.version,
    _final_offer.reward_title_en,
    _final_offer.reward_title_ar,
    coalesce(_pass.preferred_lang, 'en'),
    coalesce(_pass.allow_geo_alerts, true);
end;
$$;

revoke all on function public.cashier_apply_action(text, text, text, text, numeric, integer, text) from public;
grant execute on function public.cashier_apply_action(text, text, text, text, numeric, integer, text) to anon, authenticated, service_role;

-- ============================================================================
-- 12. SHORT-WINDOW CASHIER UNDO RPC (5-10 MIN)
-- ============================================================================

create or replace function public.cashier_undo_action(
  _slug text,
  _session_token text,
  _ledger_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _auth record;
  _business public.businesses%rowtype;
  _entry public.loyalty_ledger%rowtype;
  _pass public.pass_instances%rowtype;
  _restored_stamps integer;
  _restored_offer_id uuid;
  _reward_id uuid;
  _unlocked_ids uuid[];
  _final_offer public.offer_versions%rowtype;
  _remaining_unlocked integer := 0;
begin
  select b, s.id as session_id, s.staff_id, s.branch_id
  into _auth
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

  _business := _auth.b;

  select * into _entry
  from public.loyalty_ledger l
  where l.id = _ledger_id
    and l.business_id = _business.id
  for update;

  if not found then
    raise exception 'Action not found for undo';
  end if;

  if _entry.event_type not in ('stamp_add', 'reward_redeem') then
    raise exception 'This action cannot be undone';
  end if;

  if _entry.created_at < now() - interval '10 minutes' then
    raise exception 'Undo window (10 minutes) has expired';
  end if;

  if exists (
    select 1 from public.loyalty_ledger u
    where u.pass_instance_id = _entry.pass_instance_id
      and u.event_type = 'undo'
      and (u.metadata->>'target_ledger_id') = _entry.id::text
  ) then
    raise exception 'This action has already been undone';
  end if;

  select * into _pass
  from public.pass_instances p
  where p.id = _entry.pass_instance_id
    and p.business_id = _business.id
  for update;

  if not found then
    raise exception 'Pass not found';
  end if;

  _restored_stamps := coalesce((_entry.metadata->>'prev_stamps')::integer, _pass.stamps);
  _restored_offer_id := coalesce((_entry.metadata->>'prev_offer_version_id')::uuid, _pass.offer_version_id);

  if _entry.event_type = 'stamp_add' then
    -- Void any frozen rewards unlocked by that stamp_add
    if _entry.metadata ? 'unlocked_reward_ids' then
      select coalesce(array_agg(val::uuid), array[]::uuid[])
      into _unlocked_ids
      from jsonb_array_elements_text(_entry.metadata->'unlocked_reward_ids') as val;

      if array_length(_unlocked_ids, 1) is not null then
        update public.customer_rewards
        set status = 'voided'
        where id = any(_unlocked_ids)
          and pass_instance_id = _pass.id
          and status = 'unlocked';
      end if;
    end if;

    update public.pass_instances
    set stamps = greatest(0, _restored_stamps),
        offer_version_id = _restored_offer_id
    where id = _pass.id;

  elsif _entry.event_type = 'reward_redeem' then
    -- Restore redeemed frozen reward back to unlocked and revert version upgrade
    if nullif(_entry.metadata->>'reward_id', '') is not null then
      _reward_id := (_entry.metadata->>'reward_id')::uuid;
      update public.customer_rewards
      set status = 'unlocked',
          redeemed_at = null,
          redeemed_by_cashier_id = null
      where id = _reward_id
        and pass_instance_id = _pass.id;
    end if;

    update public.pass_instances
    set stamps = greatest(0, _restored_stamps),
        offer_version_id = _restored_offer_id
    where id = _pass.id;
  end if;

  insert into public.loyalty_ledger (
    business_id, pass_instance_id, offer_version_id, event_type, delta,
    actor_type, actor_cashier_id, metadata
  ) values (
    _business.id, _pass.id, _restored_offer_id, 'undo', -_entry.delta,
    'cashier', _auth.staff_id,
    jsonb_build_object(
      'target_ledger_id', _entry.id,
      'undone_event_type', _entry.event_type,
      'restored_stamps', _restored_stamps,
      'restored_offer_version_id', _restored_offer_id
    )
  );

  select * into _final_offer
  from public.offer_versions
  where id = _restored_offer_id;

  select count(*)::integer into _remaining_unlocked
  from public.customer_rewards cr
  where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

  return jsonb_build_object(
    'ok', true,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'stamps', greatest(0, _restored_stamps),
    'target_stamps', coalesce(_final_offer.target_stamps, _business.target_stamps, 8),
    'offer_version', coalesce(_final_offer.version, 1),
    'offer_title_en', coalesce(_final_offer.reward_title_en, _business.offer_en, ''),
    'offer_title_ar', _final_offer.reward_title_ar,
    'unlocked_rewards_count', _remaining_unlocked,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true)
  );
end;
$$;

revoke all on function public.cashier_undo_action(text, text, uuid) from public;
grant execute on function public.cashier_undo_action(text, text, uuid) to anon, authenticated, service_role;

-- ============================================================================
-- 13. CASHIER PASS OPTIONS RPC (MUTE GEO ALERTS / SWITCH TO LATEST OFFER)
-- ============================================================================

create or replace function public.cashier_update_pass_option(
  _slug text,
  _session_token text,
  _serial text,
  _option text,
  _value boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _auth record;
  _business public.businesses%rowtype;
  _pass public.pass_instances%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _next_geo boolean;
begin
  if _option not in ('allow_geo_alerts', 'switch_to_latest_offer') then
    raise exception 'Unsupported pass option';
  end if;

  select b, s.id as session_id, s.staff_id, s.branch_id
  into _auth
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

  _business := _auth.b;

  select * into _pass
  from public.pass_instances p
  where p.serial = trim(_serial)
    and p.business_id = _business.id
  for update;

  if not found then
    raise exception 'Pass does not belong to this business';
  end if;

  _current_offer := public.ensure_current_offer_version(_business.id);
  select * into _pass_offer
  from public.offer_versions
  where id = coalesce(_pass.offer_version_id, _current_offer.id);

  if _option = 'allow_geo_alerts' then
    _next_geo := coalesce(_value, not coalesce(_pass.allow_geo_alerts, true));
    update public.pass_instances
    set allow_geo_alerts = _next_geo
    where id = _pass.id;

    insert into public.loyalty_ledger (
      business_id, pass_instance_id, offer_version_id, event_type, delta,
      actor_type, actor_cashier_id, metadata
    ) values (
      _business.id, _pass.id, _pass_offer.id, 'pass_option_change', 0,
      'cashier', _auth.staff_id,
      jsonb_build_object('option', 'allow_geo_alerts', 'value', _next_geo)
    );

    return jsonb_build_object(
      'ok', true,
      'pass_serial', _pass.serial,
      'wallet_serial', _pass.wallet_serial,
      'allow_geo_alerts', _next_geo,
      'stamps', _pass.stamps,
      'target_stamps', _pass_offer.target_stamps,
      'offer_version', _pass_offer.version,
      'offer_title_en', _pass_offer.reward_title_en,
      'offer_title_ar', _pass_offer.reward_title_ar,
      'preferred_lang', coalesce(_pass.preferred_lang, 'en')
    );
  else
    -- switch_to_latest_offer: carry over current stamps onto latest is_current offer
    update public.pass_instances
    set offer_version_id = _current_offer.id
    where id = _pass.id;

    insert into public.loyalty_ledger (
      business_id, pass_instance_id, offer_version_id, event_type, delta,
      actor_type, actor_cashier_id, metadata
    ) values (
      _business.id, _pass.id, _current_offer.id, 'version_upgrade', 0,
      'cashier', _auth.staff_id,
      jsonb_build_object(
        'reason', 'cashier_manual_switch',
        'from_offer_version_id', _pass_offer.id,
        'to_offer_version_id', _current_offer.id,
        'carried_stamps', _pass.stamps
      )
    );

    return jsonb_build_object(
      'ok', true,
      'pass_serial', _pass.serial,
      'wallet_serial', _pass.wallet_serial,
      'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true),
      'stamps', _pass.stamps,
      'target_stamps', _current_offer.target_stamps,
      'offer_version', _current_offer.version,
      'offer_title_en', _current_offer.reward_title_en,
      'offer_title_ar', _current_offer.reward_title_ar,
      'preferred_lang', coalesce(_pass.preferred_lang, 'en')
    );
  end if;
end;
$$;

revoke all on function public.cashier_update_pass_option(text, text, text, text, boolean) from public;
grant execute on function public.cashier_update_pass_option(text, text, text, text, boolean) to anon, authenticated, service_role;

-- ============================================================================
-- 14. AUTHORIZED SINGLE-CUSTOMER PASS RECOVERY (OWNER OR CASHIER)
-- ============================================================================

create or replace function public.issue_pass_recovery_link(
  _business_id uuid default null,
  _pass_instance_id uuid default null,
  _slug text default null,
  _cashier_session text default null,
  _query text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _actor_type text;
  _actor_cashier_id uuid := null;
  _biz public.businesses%rowtype;
  _pass public.pass_instances%rowtype;
  _auth record;
  _clean_query text;
  _norm_phone text;
  _raw_token text;
  _token_hash bytea;
  _expires_at timestamptz := now() + interval '15 minutes';
begin
  -- Mode A: Authenticated Cashier Session
  if _cashier_session is not null and trim(_cashier_session) <> '' then
    select b, s.id as session_id, s.staff_id
    into _auth
    from public.cashier_sessions s
    join public.businesses b on b.id = s.business_id
    where s.token_hash = extensions.digest(trim(_cashier_session), 'sha256')
      and s.expires_at > now()
      and s.revoked_at is null
      and (_slug is null or b.slug = lower(trim(_slug)))
      and b.status = 'active'
    limit 1;

    if not found then
      raise exception 'Cashier session invalid or expired';
    end if;

    _biz := _auth.b;
    _actor_type := 'cashier';
    _actor_cashier_id := _auth.staff_id;
  else
    -- Mode B: Authenticated Owner
    if auth.uid() is null then
      raise exception 'Authentication required';
    end if;
    if _business_id is null then
      raise exception 'Business ID is required';
    end if;
    if not public.can_manage_business(auth.uid(), _business_id) then
      raise exception 'Access denied';
    end if;

    select * into _biz from public.businesses where id = _business_id;
    if not found then
      raise exception 'Business not found';
    end if;
    _actor_type := 'owner';
  end if;

  -- Locate specific pass_instance within this business ONLY
  if _pass_instance_id is not null then
    select * into _pass
    from public.pass_instances p
    where p.id = _pass_instance_id
      and p.business_id = _biz.id
    limit 1;
  elsif _query is not null and trim(_query) <> '' then
    _clean_query := trim(_query);
    select * into _pass
    from public.pass_instances p
    where p.business_id = _biz.id
      and (
        p.serial = _clean_query
        or lower(p.serial) = lower(_clean_query)
        or p.wallet_serial = _clean_query
      )
    order by p.created_at asc
    limit 1;

    if not found then
      _norm_phone := public.normalize_customer_phone(_clean_query);
      if _norm_phone is not null then
        select * into _pass
        from public.pass_instances p
        where p.business_id = _biz.id
          and (
            p.phone = _norm_phone
            or p.phone = _clean_query
            or public.normalize_customer_phone(p.phone) = _norm_phone
          )
        order by (p.wallet_serial is not null) desc, p.created_at asc
        limit 1;
      end if;
    end if;
  end if;

  if _pass.id is null then
    raise exception 'Customer pass not found for this business';
  end if;

  _raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  _token_hash := extensions.digest(_raw_token, 'sha256');

  insert into public.pass_recovery_tokens (
    business_id,
    pass_instance_id,
    token_hash,
    expires_at,
    issued_by_type,
    issued_by_cashier_id
  )
  values (
    _biz.id,
    _pass.id,
    _token_hash,
    _expires_at,
    _actor_type,
    _actor_cashier_id
  );

  insert into public.loyalty_ledger (
    business_id,
    pass_instance_id,
    offer_version_id,
    event_type,
    delta,
    actor_type,
    actor_cashier_id,
    metadata
  )
  values (
    _biz.id,
    _pass.id,
    _pass.offer_version_id,
    'pass_recovery_issued',
    0,
    _actor_type,
    _actor_cashier_id,
    jsonb_build_object('expires_at', _expires_at)
  );

  return jsonb_build_object(
    'token', _raw_token,
    'expires_at', _expires_at,
    'pass_instance_id', _pass.id,
    'pass_serial', _pass.serial,
    'customer_phone', _pass.phone,
    'stamps', _pass.stamps,
    'wallet_attached', (_pass.wallet_serial is not null),
    'business_slug', _biz.slug,
    'business_name_en', _biz.name_en,
    'business_name_ar', _biz.name_ar
  );
end;
$$;

revoke all on function public.issue_pass_recovery_link(uuid, uuid, text, text, text) from public;
grant execute on function public.issue_pass_recovery_link(uuid, uuid, text, text, text) to anon, authenticated, service_role;

-- Public redemption RPC for /recover/$token (validates 15-min token, returns ONLY that single pass)
create or replace function public.redeem_pass_recovery_token(_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _tok public.pass_recovery_tokens%rowtype;
  _pass public.pass_instances%rowtype;
  _biz public.businesses%rowtype;
  _offer public.offer_versions%rowtype;
  _unlocked_count integer := 0;
begin
  if _token is null or length(trim(_token)) < 32 then
    return jsonb_build_object('ok', false, 'error', 'Invalid recovery link');
  end if;

  select * into _tok
  from public.pass_recovery_tokens t
  where t.token_hash = extensions.digest(trim(_token), 'sha256')
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Recovery link not found');
  end if;

  if _tok.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'Recovery link has expired');
  end if;

  select * into _pass from public.pass_instances where id = _tok.pass_instance_id;
  select * into _biz from public.businesses where id = _tok.business_id;

  if _pass.id is null or _biz.id is null then
    return jsonb_build_object('ok', false, 'error', 'Pass not found');
  end if;

  -- Idempotent reads for the full 15-minute window (WhatsApp crawler preview + in-app browser handoff).
  -- Record first access timestamp for auditability without invalidating subsequent reads.
  update public.pass_recovery_tokens
  set used_at = coalesce(used_at, now())
  where id = _tok.id;

  if _pass.offer_version_id is not null then
    select * into _offer from public.offer_versions where id = _pass.offer_version_id;
  end if;
  if _offer.id is null then
    _offer := public.ensure_current_offer_version(_biz.id);
  end if;

  select count(*)::integer into _unlocked_count
  from public.customer_rewards cr
  where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

  return jsonb_build_object(
    'ok', true,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'stamps', _pass.stamps,
    'target_stamps', coalesce(_offer.target_stamps, _biz.target_stamps, 8),
    'offer_version', coalesce(_offer.version, 1),
    'offer_title_en', coalesce(_offer.reward_title_en, _biz.offer_en, ''),
    'offer_title_ar', _offer.reward_title_ar,
    'unlocked_rewards_count', _unlocked_count,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'business_slug', _biz.slug,
    'business_name_en', _biz.name_en,
    'business_name_ar', _biz.name_ar,
    'brand_color', _biz.brand_color,
    'accent_color', _biz.accent_color,
    'logo_url', _biz.logo_url,
    'expires_at', _tok.expires_at
  );
end;
$$;

revoke all on function public.redeem_pass_recovery_token(text) from public;
grant execute on function public.redeem_pass_recovery_token(text) to anon, authenticated, service_role;

-- Update get_public_business_by_slug to include design_version and current offer_version fields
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
  template_id text,
  design_version integer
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
    coalesce(ov.reward_title_ar, b.offer_ar, '') as offer_ar,
    coalesce(ov.reward_title_en, b.offer_en, '') as offer_en,
    coalesce(ov.target_stamps, b.target_stamps, 8) as stamps_required,
    coalesce(ov.target_stamps, b.target_stamps, 8) as target_stamps,
    coalesce(b.sar_per_point, 10) as sar_per_point,
    coalesce(b.points_per_reward, 100) as points_per_reward,
    b.template_id,
    coalesce(b.design_version, 1) as design_version
  from public.businesses b
  left join public.offer_versions ov
    on ov.business_id = b.id and ov.is_current = true
  where b.slug = lower(trim(_slug))
    and b.status = 'active'
  limit 1
$$;

revoke all on function public.get_public_business_by_slug(text) from public;
grant execute on function public.get_public_business_by_slug(text) to anon, authenticated, service_role;

commit;
