-- ============================================================================
-- PointPass — Foodus Partner API, Visit-Only Tracking & Security Hardening
-- 20261218000000_foodus_partner_api_and_hardening.sql
-- ============================================================================

begin;

-- ============================================================================
-- 1. TENANT & BRANCH EXTERNAL LINKS
-- ============================================================================

alter table public.businesses
  add column if not exists foodus_tenant_id text;

create unique index if not exists idx_businesses_foodus_tenant_id
  on public.businesses (foodus_tenant_id)
  where foodus_tenant_id is not null;

alter table public.branches
  add column if not exists foodus_branch_id text;

create unique index if not exists idx_branches_business_foodus_branch
  on public.branches (business_id, foodus_branch_id)
  where foodus_branch_id is not null;

-- ============================================================================
-- 2. WALLET SYNC RELIABILITY & PHONE INTEGRITY (AUDIT FIXES)
-- ============================================================================

alter table public.pass_instances
  add column if not exists wallet_sync_status text not null default 'synced',
  add column if not exists wallet_sync_error text,
  add column if not exists wallet_synced_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pass_instances_wallet_sync_status_check'
      and conrelid = 'public.pass_instances'::regclass
  ) then
    alter table public.pass_instances
      add constraint pass_instances_wallet_sync_status_check
      check (wallet_sync_status in ('synced', 'pending', 'failed'));
  end if;
end $$;

create index if not exists pass_instances_wallet_sync_failed_idx
  on public.pass_instances (business_id, wallet_sync_status)
  where wallet_serial is not null and wallet_sync_status <> 'synced';

-- Align SQL phone normalization with src/lib/wallet-tier.ts (Arabic-Indic & Eastern Arabic-Indic)
create or replace function public.normalize_customer_phone(_raw text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  _trans text;
  _cleaned text;
begin
  if _raw is null or trim(_raw) = '' then
    return null;
  end if;

  _trans := translate(
    trim(_raw),
    '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
    '01234567890123456789'
  );

  _cleaned := regexp_replace(_trans, '[^\+0-9]', '', 'g');

  if _cleaned is null or _cleaned = '' then
    return null;
  end if;

  if _cleaned ~ '^05[0-9]{8}$' then
    return '+9665' || substr(_cleaned, 3);
  end if;

  if _cleaned ~ '^5[0-9]{8}$' then
    return '+9665' || substr(_cleaned, 2);
  end if;

  if _cleaned ~ '^9665[0-9]{8}$' then
    return '+' || _cleaned;
  end if;

  if _cleaned ~ '^\+9665[0-9]{8}$' then
    return _cleaned;
  end if;

  if _cleaned ~ '^009665[0-9]{8}$' then
    return '+9665' || substr(_cleaned, 7);
  end if;

  if _cleaned ~ '^\+[1-9][0-9]{6,14}$' then
    return _cleaned;
  end if;

  if _cleaned ~ '^00[1-9][0-9]{6,14}$' then
    return '+' || substr(_cleaned, 3);
  end if;

  return null;
end;
$$;

-- Safe deduplication guard before creating partial unique index on (business_id, phone)
do $$
declare
  _cleared integer := 0;
begin
  with ranked as (
    select
      id,
      row_number() over (
        partition by business_id, phone
        order by (wallet_serial is not null) desc, created_at asc, id asc
      ) as rn
    from public.pass_instances
    where phone is not null
  )
  update public.pass_instances p
  set phone = null
  from ranked r
  where p.id = r.id
    and r.rn > 1;

  get diagnostics _cleared = row_count;
  if _cleared > 0 then
    raise notice 'Cleared duplicate pass_instances.phone on % secondary row(s) before creating unique index', _cleared;
  end if;
end $$;

create unique index if not exists pass_instances_business_phone_unique
  on public.pass_instances (business_id, phone)
  where phone is not null;

-- ============================================================================
-- 3. VISIT-ONLY TRACKING LAYER (NO PRE-CREATED PASSES)
-- ============================================================================

create table if not exists public.customer_profiles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  phone_e164 text not null,
  full_name text,
  visit_count integer not null default 0 check (visit_count >= 0),
  total_spend_halalas bigint not null default 0 check (total_spend_halalas >= 0),
  first_visit_at timestamptz,
  last_visit_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, phone_e164)
);

create index if not exists customer_profiles_business_last_visit_idx
  on public.customer_profiles (business_id, last_visit_at desc);

create table if not exists public.customer_visits (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  phone_e164 text not null,
  pass_serial text,
  external_order_id text,
  external_staff_id text,
  channel text not null check (channel in ('pos', 'web', 'qr', 'manual')),
  amount_halalas bigint not null default 0 check (amount_halalas >= 0),
  reward_awarded boolean not null default false,
  ledger_id uuid references public.loyalty_ledger(id) on delete set null,
  idempotency_key text,
  created_at timestamptz not null default now()
);

create unique index if not exists customer_visits_business_idempotency_uidx
  on public.customer_visits (business_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists customer_visits_business_phone_created_idx
  on public.customer_visits (business_id, phone_e164, created_at desc);

alter table public.customer_profiles enable row level security;
revoke all on public.customer_profiles from public, anon, authenticated;
grant select on public.customer_profiles to authenticated;
grant all on public.customer_profiles to service_role;

drop policy if exists "merchant reads own customer profiles" on public.customer_profiles;
create policy "merchant reads own customer profiles"
on public.customer_profiles for select to authenticated
using (public.can_access_business(auth.uid(), business_id));

alter table public.customer_visits enable row level security;
revoke all on public.customer_visits from public, anon, authenticated;
grant select on public.customer_visits to authenticated;
grant all on public.customer_visits to service_role;

drop policy if exists "merchant reads own customer visits" on public.customer_visits;
create policy "merchant reads own customer visits"
on public.customer_visits for select to authenticated
using (public.can_access_business(auth.uid(), business_id));

-- ============================================================================
-- 4. SERVICE-ROLE PARTNER RPCs (STRICTLY service_role ONLY)
-- ============================================================================

-- 4.1 Link / Provision Tenant & Upsert Branches
create or replace function public.partner_link_tenant(
  _foodus_tenant_id text,
  _slug text,
  _name_en text,
  _name_ar text default null,
  _status text default 'active',
  _branches jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _clean_tenant text := nullif(trim(coalesce(_foodus_tenant_id, '')), '');
  _clean_slug text := lower(regexp_replace(trim(coalesce(_slug, '')), '[^a-z0-9-]+', '-', 'g'));
  _clean_name_en text := nullif(trim(coalesce(_name_en, '')), '');
  _clean_name_ar text := nullif(trim(coalesce(_name_ar, '')), '');
  _clean_status text := case when lower(trim(coalesce(_status, 'active'))) = 'inactive' then 'inactive' else 'active' end;
  _biz public.businesses%rowtype;
  _current_offer public.offer_versions%rowtype;
  _br jsonb;
  _br_ext_id text;
  _br_code text;
  _br_name_en text;
  _br_name_ar text;
  _br_status text;
  _synced_branches jsonb := '[]'::jsonb;
  _br_row public.branches%rowtype;
begin
  if _clean_tenant is null then
    raise exception 'foodus_tenant_id is required';
  end if;

  _clean_slug := trim(both '-' from _clean_slug);
  if _clean_slug = '' then
    _clean_slug := 'foodus-' || substr(md5(_clean_tenant), 1, 8);
  end if;

  if _clean_name_en is null and _clean_name_ar is null then
    raise exception 'At least one restaurant name (EN or AR) is required';
  end if;
  _clean_name_en := coalesce(_clean_name_en, _clean_name_ar);
  _clean_name_ar := coalesce(_clean_name_ar, _clean_name_en);

  -- Try existing link by foodus_tenant_id first
  select * into _biz
  from public.businesses
  where foodus_tenant_id = _clean_tenant
  limit 1;

  if not found then
    -- Try linking an existing unlinked business with matching slug
    select * into _biz
    from public.businesses
    where slug = _clean_slug
      and foodus_tenant_id is null
    limit 1;

    if found then
      update public.businesses
      set foodus_tenant_id = _clean_tenant,
          name_en = _clean_name_en,
          name_ar = _clean_name_ar,
          status = _clean_status
      where id = _biz.id
      returning * into _biz;
    else
      -- Ensure slug uniqueness if another unrelated tenant owns _clean_slug
      if exists (select 1 from public.businesses where slug = _clean_slug) then
        _clean_slug := _clean_slug || '-' || substr(md5(_clean_tenant), 1, 6);
      end if;

      insert into public.businesses (
        foodus_tenant_id,
        slug,
        name_en,
        name_ar,
        program_type,
        offer_en,
        offer_ar,
        target_stamps,
        status
      )
      values (
        _clean_tenant,
        _clean_slug,
        _clean_name_en,
        _clean_name_ar,
        'stamp',
        'Free Reward',
        'مكافأة مجانية',
        8,
        _clean_status
      )
      returning * into _biz;
    end if;
  else
    update public.businesses
    set name_en = _clean_name_en,
        name_ar = _clean_name_ar,
        status = _clean_status
    where id = _biz.id
    returning * into _biz;
  end if;

  _current_offer := public.ensure_current_offer_version(_biz.id);

  if _branches is not null and jsonb_typeof(_branches) = 'array' then
    for _br in select * from jsonb_array_elements(_branches) loop
      _br_ext_id := nullif(trim(coalesce(_br->>'foodus_branch_id', '')), '');
      if _br_ext_id is null then
        continue;
      end if;

      _br_code := lower(regexp_replace(trim(coalesce(_br->>'code', _br_ext_id)), '[^a-z0-9]+', '-', 'g'));
      _br_code := trim(both '-' from _br_code);
      if _br_code = '' or not (_br_code ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$') then
        _br_code := 'branch-' || substr(md5(_br_ext_id), 1, 8);
      end if;

      _br_name_en := coalesce(nullif(trim(coalesce(_br->>'name_en', '')), ''), nullif(trim(coalesce(_br->>'name_ar', '')), ''), 'Main Branch');
      _br_name_ar := coalesce(nullif(trim(coalesce(_br->>'name_ar', '')), ''), _br_name_en);
      if length(_br_name_en) < 2 then _br_name_en := _br_name_en || ' Branch'; end if;
      if length(_br_name_ar) < 2 then _br_name_ar := 'فرع ' || _br_name_ar; end if;
      _br_name_en := left(_br_name_en, 120);
      _br_name_ar := left(_br_name_ar, 120);
      _br_status := case when lower(trim(coalesce(_br->>'status', 'active'))) = 'inactive' then 'inactive' else 'active' end;

      select * into _br_row
      from public.branches
      where business_id = _biz.id
        and foodus_branch_id = _br_ext_id
      limit 1;

      if found then
        update public.branches
        set name_en = _br_name_en,
            name_ar = _br_name_ar,
            address_en = coalesce(_br->>'address_en', address_en),
            address_ar = coalesce(_br->>'address_ar', address_ar),
            phone = coalesce(_br->>'phone', phone),
            status = _br_status,
            updated_at = now()
        where id = _br_row.id
        returning * into _br_row;
      else
        if exists (select 1 from public.branches where business_id = _biz.id and lower(code) = lower(_br_code)) then
          _br_code := _br_code || '-' || substr(md5(_br_ext_id), 1, 6);
        end if;

        insert into public.branches (
          business_id,
          foodus_branch_id,
          code,
          name_en,
          name_ar,
          address_en,
          address_ar,
          phone,
          status
        )
        values (
          _biz.id,
          _br_ext_id,
          _br_code,
          _br_name_en,
          _br_name_ar,
          _br->>'address_en',
          _br->>'address_ar',
          _br->>'phone',
          _br_status
        )
        returning * into _br_row;
      end if;

      _synced_branches := _synced_branches || jsonb_build_array(
        jsonb_build_object(
          'id', _br_row.id,
          'foodus_branch_id', _br_row.foodus_branch_id,
          'code', _br_row.code,
          'name_en', _br_row.name_en,
          'name_ar', _br_row.name_ar,
          'status', _br_row.status
        )
      );
    end loop;
  end if;

  return jsonb_build_object(
    'business_id', _biz.id,
    'foodus_tenant_id', _biz.foodus_tenant_id,
    'slug', _biz.slug,
    'name_en', _biz.name_en,
    'name_ar', _biz.name_ar,
    'status', _biz.status,
    'program_type', _biz.program_type,
    'current_offer_version', _current_offer.version,
    'branches', _synced_branches
  );
end;
$$;

revoke all on function public.partner_link_tenant(text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.partner_link_tenant(text, text, text, text, text, jsonb) to service_role;

-- 4.2 Lookup Customer (Visit Profile + Pass Lifecycle State; NEVER creates a pass)
create or replace function public.partner_lookup_customer(
  _foodus_tenant_id text,
  _query text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _clean_query text := trim(coalesce(_query, ''));
  _digits_only text;
  _pp_candidate text;
  _norm_phone text;
  _norm_digits text;
  _pass public.pass_instances%rowtype;
  _profile public.customer_profiles%rowtype;
  _unlocked_count integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
  _undo_ledger_id uuid := null;
  _undo_event_type text := null;
  _undo_created_at timestamptz := null;
  _has_card boolean := false;
  _balance integer := 0;
  _target integer := 8;
  _can_redeem boolean := false;
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
  limit 1;

  if not found then
    raise exception 'Linked PointPass tenant not found';
  end if;

  select * into _current_offer
  from public.offer_versions
  where business_id = _biz.id
    and is_current = true
  limit 1;

  if _clean_query = '' then
    return jsonb_build_object(
      'found', false,
      'has_card', false,
      'wallet_attached', false,
      'program_type', _biz.program_type,
      'supported_programs', jsonb_build_array('stamp')
    );
  end if;

  _digits_only := regexp_replace(
    translate(_clean_query, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[^0-9]',
    '',
    'g'
  );
  _pp_candidate := case
    when _digits_only ~ '^[0-9]{5,6}$' then 'PP-' || _digits_only
    else null
  end;

  -- 1. Try pass serial / wallet_serial match
  select * into _pass
  from public.pass_instances p
  where p.business_id = _biz.id
    and (
      p.serial = _clean_query
      or lower(p.serial) = lower(_clean_query)
      or (_pp_candidate is not null and lower(p.serial) = lower(_pp_candidate))
      or p.wallet_serial = _clean_query
    )
  order by (p.wallet_serial is not null) desc, p.created_at asc
  limit 1;

  -- 2. Try phone match
  _norm_phone := public.normalize_customer_phone(_clean_query);
  if _pass.id is null and _norm_phone is not null then
    _norm_digits := regexp_replace(_norm_phone, '[^0-9]', '', 'g');
    select * into _pass
    from public.pass_instances p
    where p.business_id = _biz.id
      and p.phone is not null
      and (
        p.phone = _norm_phone
        or p.phone = _clean_query
        or public.normalize_customer_phone(p.phone) = _norm_phone
        or (
          length(_norm_digits) >= 9
          and length(regexp_replace(p.phone, '[^0-9]', '', 'g')) >= 9
          and right(regexp_replace(p.phone, '[^0-9]', '', 'g'), 9) = right(_norm_digits, 9)
        )
      )
    order by (p.wallet_serial is not null) desc, p.created_at asc
    limit 1;
  end if;

  -- Resolve phone from pass if query was a serial
  if _norm_phone is null and _pass.phone is not null then
    _norm_phone := coalesce(public.normalize_customer_phone(_pass.phone), _pass.phone);
  end if;

  if _norm_phone is not null then
    select * into _profile
    from public.customer_profiles cp
    where cp.business_id = _biz.id
      and cp.phone_e164 = _norm_phone
    limit 1;
  end if;

  if _pass.id is null and _profile.id is null then
    return jsonb_build_object(
      'found', false,
      'phone_e164', _norm_phone,
      'has_card', false,
      'wallet_attached', false,
      'visit_count', 0,
      'total_spend_halalas', 0,
      'program_type', _biz.program_type,
      'supported_programs', jsonb_build_array('stamp'),
      'balance', 0,
      'target', coalesce(_current_offer.target_stamps, _biz.target_stamps, 8),
      'can_redeem', false,
      'is_legacy_offer', false,
      'unlocked_rewards_count', 0,
      'unlocked_rewards', '[]'::jsonb,
      'last_undoable_ledger_id', null
    );
  end if;

  if _pass.id is not null then
    _has_card := (_pass.wallet_serial is not null);
    if _pass.offer_version_id is not null then
      select * into _pass_offer from public.offer_versions where id = _pass.offer_version_id;
    end if;
    if _pass_offer.id is null then
      _pass_offer := _current_offer;
    end if;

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

    select l.id, l.event_type, l.created_at
    into _undo_ledger_id, _undo_event_type, _undo_created_at
    from public.loyalty_ledger l
    where l.pass_instance_id = _pass.id
      and l.business_id = _biz.id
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

    if _pass.program_type = 'points' then
      _balance := coalesce(_pass.points, 0);
      _target := coalesce(_biz.points_per_reward, 100);
      _can_redeem := _has_card and (_balance >= _target);
    else
      _balance := coalesce(_pass.stamps, 0);
      _target := coalesce(_pass_offer.target_stamps, _biz.target_stamps, 8);
      _can_redeem := _has_card and (_unlocked_count > 0 or _balance >= _target);
    end if;
  else
    _pass_offer := _current_offer;
    _target := coalesce(_current_offer.target_stamps, _biz.target_stamps, 8);
  end if;

  return jsonb_build_object(
    'found', true,
    'business_id', _biz.id,
    'slug', _biz.slug,
    'phone_e164', coalesce(_profile.phone_e164, _norm_phone),
    'full_name', _profile.full_name,
    'visit_count', coalesce(_profile.visit_count, 0),
    'total_spend_halalas', coalesce(_profile.total_spend_halalas, 0),
    'first_visit_at', _profile.first_visit_at,
    'last_visit_at', coalesce(_profile.last_visit_at, _pass.last_visit_at),
    'has_card', _has_card,
    'wallet_attached', _has_card,
    'pass_instance_id', _pass.id,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'wallet_sync_status', _pass.wallet_sync_status,
    'program_type', coalesce(_pass.program_type, _biz.program_type),
    'supported_programs', jsonb_build_array('stamp'),
    'balance', _balance,
    'target', _target,
    'can_redeem', _can_redeem,
    'offer_version_id', _pass_offer.id,
    'offer_version', coalesce(_pass_offer.version, 1),
    'is_legacy_offer', (_pass.id is not null and _current_offer.id is not null and _pass_offer.id is distinct from _current_offer.id),
    'offer_title_en', coalesce(_pass_offer.reward_title_en, _biz.offer_en, ''),
    'offer_title_ar', coalesce(_pass_offer.reward_title_ar, _biz.offer_ar),
    'current_offer_version', coalesce(_current_offer.version, 1),
    'current_offer_target_stamps', coalesce(_current_offer.target_stamps, _biz.target_stamps, 8),
    'current_offer_title_en', coalesce(_current_offer.reward_title_en, _biz.offer_en, ''),
    'current_offer_title_ar', coalesce(_current_offer.reward_title_ar, _biz.offer_ar),
    'unlocked_rewards_count', _unlocked_count,
    'unlocked_rewards', _unlocked_json,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true),
    'last_undoable_ledger_id', _undo_ledger_id,
    'last_undoable_event_type', _undo_event_type,
    'last_undoable_at', _undo_created_at
  );
end;
$$;

revoke all on function public.partner_lookup_customer(text, text) from public, anon, authenticated;
grant execute on function public.partner_lookup_customer(text, text) to service_role;

-- 4.3 Record Visit (Always log visit; award reward ONLY if pass has wallet_serial IS NOT NULL; NEVER pre-create pass)
create or replace function public.partner_record_visit(
  _foodus_tenant_id text,
  _foodus_branch_id text default null,
  _external_staff_id text default null,
  _lookup_or_phone text default null,
  _external_order_id text default null,
  _amount_halalas bigint default 0,
  _channel text default 'pos',
  _idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _branch_id uuid := null;
  _clean_lookup text := trim(coalesce(_lookup_or_phone, ''));
  _clean_idem text := nullif(trim(coalesce(_idempotency_key, '')), '');
  _clean_channel text := lower(trim(coalesce(_channel, 'pos')));
  _safe_amount bigint := greatest(0, coalesce(_amount_halalas, 0));
  _digits_only text;
  _pp_candidate text;
  _norm_phone text;
  _norm_digits text;
  _existing_visit public.customer_visits%rowtype;
  _pass public.pass_instances%rowtype;
  _profile public.customer_profiles%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _final_offer public.offer_versions%rowtype;
  _next_offer_id uuid;
  _next_stamps integer := 0;
  _next_points integer := 0;
  _overflow integer := 0;
  _earned_points integer := 0;
  _unlocked_ids uuid[] := array[]::uuid[];
  _new_reward_id uuid;
  _upgraded boolean := false;
  _main_ledger_id uuid := null;
  _reward_awarded boolean := false;
  _remaining_unlocked integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
  _visit_id uuid;
  _has_card boolean := false;
  _balance integer := 0;
  _target integer := 8;
  _can_redeem boolean := false;
begin
  if _clean_channel not in ('pos', 'web', 'qr', 'manual') then
    raise exception 'Invalid channel';
  end if;

  if _clean_lookup = '' then
    raise exception 'Customer phone or pass serial is required';
  end if;

  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
    and status = 'active'
  limit 1;

  if not found then
    raise exception 'Linked active PointPass tenant not found';
  end if;

  if _foodus_branch_id is not null and trim(_foodus_branch_id) <> '' then
    select id into _branch_id
    from public.branches
    where business_id = _biz.id
      and foodus_branch_id = trim(_foodus_branch_id)
    limit 1;
  end if;

  if _clean_idem is not null then
    perform pg_advisory_xact_lock(
      pg_catalog.hashtext('partner_visit:' || _biz.id::text || ':' || _clean_idem)
    );

    select * into _existing_visit
    from public.customer_visits
    where business_id = _biz.id
      and idempotency_key = _clean_idem
    limit 1;

    if found then
      -- Return idempotent snapshot
      select * into _profile
      from public.customer_profiles
      where business_id = _biz.id
        and phone_e164 = _existing_visit.phone_e164
      limit 1;

      if _existing_visit.pass_serial is not null then
        select * into _pass
        from public.pass_instances
        where business_id = _biz.id
          and serial = _existing_visit.pass_serial
        limit 1;
      end if;

      _current_offer := public.ensure_current_offer_version(_biz.id);
      if _pass.id is not null and _pass.offer_version_id is not null then
        select * into _final_offer from public.offer_versions where id = _pass.offer_version_id;
      end if;
      if _final_offer.id is null then
        _final_offer := _current_offer;
      end if;

      if _pass.id is not null then
        _has_card := (_pass.wallet_serial is not null);
        select
          count(*)::integer,
          coalesce(jsonb_agg(jsonb_build_object(
            'id', cr.id,
            'offer_version_id', cr.offer_version_id,
            'reward_title_snapshot_en', cr.reward_title_snapshot_en,
            'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
            'unlocked_at', cr.unlocked_at,
            'offer_version', ov.version
          ) order by cr.unlocked_at asc), '[]'::jsonb)
        into _remaining_unlocked, _unlocked_json
        from public.customer_rewards cr
        left join public.offer_versions ov on ov.id = cr.offer_version_id
        where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

        _balance := case when _pass.program_type = 'points' then coalesce(_pass.points, 0) else coalesce(_pass.stamps, 0) end;
        _target := case when _pass.program_type = 'points' then coalesce(_biz.points_per_reward, 100) else coalesce(_final_offer.target_stamps, _biz.target_stamps, 8) end;
        _can_redeem := _has_card and (_remaining_unlocked > 0 or _balance >= _target);
      else
        _target := coalesce(_final_offer.target_stamps, _biz.target_stamps, 8);
      end if;

      return jsonb_build_object(
        'idempotent_replay', true,
        'visit_id', _existing_visit.id,
        'business_id', _biz.id,
        'slug', _biz.slug,
        'phone_e164', _existing_visit.phone_e164,
        'visit_count', coalesce(_profile.visit_count, 0),
        'total_spend_halalas', coalesce(_profile.total_spend_halalas, 0),
        'has_card', _has_card,
        'wallet_attached', _has_card,
        'reward_awarded', _existing_visit.reward_awarded,
        'pass_serial', _pass.serial,
        'wallet_serial', _pass.wallet_serial,
        'program_type', coalesce(_pass.program_type, _biz.program_type),
        'supported_programs', jsonb_build_array('stamp'),
        'balance', _balance,
        'target', _target,
        'can_redeem', _can_redeem,
        'offer_version', coalesce(_final_offer.version, 1),
        'is_legacy_offer', (_pass.id is not null and _final_offer.id is distinct from _current_offer.id),
        'offer_title_en', coalesce(_final_offer.reward_title_en, _biz.offer_en, ''),
        'offer_title_ar', coalesce(_final_offer.reward_title_ar, _biz.offer_ar),
        'unlocked_rewards_count', _remaining_unlocked,
        'unlocked_rewards', _unlocked_json,
        'ledger_id', _existing_visit.ledger_id,
        'last_undoable_ledger_id', _existing_visit.ledger_id,
        'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
        'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true),
        'upgraded_to_latest', false
      );
    end if;
  end if;

  _current_offer := public.ensure_current_offer_version(_biz.id);

  -- Resolve existing pass (NEVER create one!)
  _digits_only := regexp_replace(
    translate(_clean_lookup, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[^0-9]',
    '',
    'g'
  );
  _pp_candidate := case
    when _digits_only ~ '^[0-9]{5,6}$' then 'PP-' || _digits_only
    else null
  end;

  select * into _pass
  from public.pass_instances p
  where p.business_id = _biz.id
    and (
      p.serial = _clean_lookup
      or lower(p.serial) = lower(_clean_lookup)
      or (_pp_candidate is not null and lower(p.serial) = lower(_pp_candidate))
      or p.wallet_serial = _clean_lookup
    )
  order by (p.wallet_serial is not null) desc, p.created_at asc
  limit 1
  for update;

  _norm_phone := public.normalize_customer_phone(_clean_lookup);
  if _pass.id is null and _norm_phone is not null then
    _norm_digits := regexp_replace(_norm_phone, '[^0-9]', '', 'g');
    select * into _pass
    from public.pass_instances p
    where p.business_id = _biz.id
      and p.phone is not null
      and (
        p.phone = _norm_phone
        or p.phone = _clean_lookup
        or public.normalize_customer_phone(p.phone) = _norm_phone
        or (
          length(_norm_digits) >= 9
          and length(regexp_replace(p.phone, '[^0-9]', '', 'g')) >= 9
          and right(regexp_replace(p.phone, '[^0-9]', '', 'g'), 9) = right(_norm_digits, 9)
        )
      )
    order by (p.wallet_serial is not null) desc, p.created_at asc
    limit 1
    for update;
  end if;

  if _norm_phone is null and _pass.phone is not null then
    _norm_phone := coalesce(public.normalize_customer_phone(_pass.phone), _pass.phone);
  end if;

  if _norm_phone is null and _pass.id is null then
    raise exception 'Could not resolve a valid phone number or existing loyalty pass';
  end if;

  -- 1. Always upsert customer_profiles when a phone is known
  if _norm_phone is not null then
    insert into public.customer_profiles (
      business_id,
      phone_e164,
      visit_count,
      total_spend_halalas,
      first_visit_at,
      last_visit_at,
      updated_at
    )
    values (
      _biz.id,
      _norm_phone,
      1,
      _safe_amount,
      now(),
      now(),
      now()
    )
    on conflict (business_id, phone_e164) do update
    set visit_count = public.customer_profiles.visit_count + 1,
        total_spend_halalas = public.customer_profiles.total_spend_halalas + excluded.total_spend_halalas,
        first_visit_at = coalesce(public.customer_profiles.first_visit_at, now()),
        last_visit_at = now(),
        updated_at = now()
    returning * into _profile;
  end if;

  -- 2. Award reward ONLY if customer holds a downloaded/issued pass (wallet_serial IS NOT NULL)
  if _pass.id is not null and _pass.wallet_serial is not null then
    _has_card := true;
    if _pass.offer_version_id is not null then
      select * into _pass_offer from public.offer_versions where id = _pass.offer_version_id;
    end if;
    if _pass_offer.id is null then
      _pass_offer := _current_offer;
    end if;

    _next_offer_id := _pass_offer.id;
    _next_stamps := _pass.stamps;
    _next_points := _pass.points;

    if _pass.program_type = 'points' then
      if _biz.sar_per_point is not null and _biz.sar_per_point > 0 and _safe_amount > 0 then
        _earned_points := floor((_safe_amount::numeric / 100.0) / _biz.sar_per_point)::integer;
      end if;
      if _earned_points > 0 then
        _next_points := _pass.points + _earned_points;
        _reward_awarded := true;

        insert into public.loyalty_ledger (
          business_id, pass_instance_id, offer_version_id, event_type, delta,
          actor_type, metadata
        ) values (
          _biz.id, _pass.id, _pass_offer.id, 'points_add', _earned_points,
          'cashier',
          jsonb_build_object(
            'source', 'foodus_partner',
            'channel', _clean_channel,
            'external_order_id', _external_order_id,
            'external_staff_id', _external_staff_id,
            'amount_halalas', _safe_amount
          )
        )
        returning id into _main_ledger_id;
      end if;
    else
      -- Stamp accrual using exact Dec 16 lifecycle rules (frozen rewards + overflow upgrade)
      _next_stamps := _pass.stamps + 1;
      _reward_awarded := true;

      if _next_stamps >= _pass_offer.target_stamps then
        insert into public.customer_rewards (
          business_id, pass_instance_id, offer_version_id,
          reward_title_snapshot_en, reward_title_snapshot_ar, status
        ) values (
          _biz.id, _pass.id, _pass_offer.id,
          _pass_offer.reward_title_en, _pass_offer.reward_title_ar, 'unlocked'
        )
        returning id into _new_reward_id;
        _unlocked_ids := array_append(_unlocked_ids, _new_reward_id);

        insert into public.loyalty_ledger (
          business_id, pass_instance_id, offer_version_id, event_type, delta,
          actor_type, metadata
        ) values (
          _biz.id, _pass.id, _pass_offer.id, 'reward_unlock', 0,
          'cashier',
          jsonb_build_object(
            'reward_id', _new_reward_id,
            'offer_version', _pass_offer.version,
            'source', 'foodus_partner',
            'external_staff_id', _external_staff_id
          )
        );

        _overflow := _next_stamps - _pass_offer.target_stamps;
        if _overflow > 0 then
          while _overflow >= _current_offer.target_stamps loop
            insert into public.customer_rewards (
              business_id, pass_instance_id, offer_version_id,
              reward_title_snapshot_en, reward_title_snapshot_ar, status
            ) values (
              _biz.id, _pass.id, _current_offer.id,
              _current_offer.reward_title_en, _current_offer.reward_title_ar, 'unlocked'
            )
            returning id into _new_reward_id;
            _unlocked_ids := array_append(_unlocked_ids, _new_reward_id);

            insert into public.loyalty_ledger (
              business_id, pass_instance_id, offer_version_id, event_type, delta,
              actor_type, metadata
            ) values (
              _biz.id, _pass.id, _current_offer.id, 'reward_unlock', 0,
              'cashier',
              jsonb_build_object(
                'reward_id', _new_reward_id,
                'offer_version', _current_offer.version,
                'source', 'foodus_partner',
                'external_staff_id', _external_staff_id
              )
            );
            _overflow := _overflow - _current_offer.target_stamps;
          end loop;

          _next_stamps := _overflow;
          if _pass_offer.id <> _current_offer.id then
            _next_offer_id := _current_offer.id;
            _upgraded := true;
            insert into public.loyalty_ledger (
              business_id, pass_instance_id, offer_version_id, event_type, delta,
              actor_type, metadata
            ) values (
              _biz.id, _pass.id, _current_offer.id, 'version_upgrade', 0,
              'cashier',
              jsonb_build_object(
                'reason', 'overflow_new_cycle',
                'from_offer_version_id', _pass_offer.id,
                'to_offer_version_id', _current_offer.id,
                'source', 'foodus_partner',
                'external_staff_id', _external_staff_id
              )
            );
          end if;
        else
          _next_stamps := _pass_offer.target_stamps;
        end if;
      end if;

      insert into public.loyalty_ledger (
        business_id, pass_instance_id, offer_version_id, event_type, delta,
        actor_type, metadata
      ) values (
        _biz.id, _pass.id, _next_offer_id, 'stamp_add', 1,
        'cashier',
        jsonb_build_object(
          'prev_stamps', _pass.stamps,
          'next_stamps', _next_stamps,
          'prev_offer_version_id', _pass_offer.id,
          'next_offer_version_id', _next_offer_id,
          'unlocked_reward_ids', to_jsonb(_unlocked_ids),
          'source', 'foodus_partner',
          'channel', _clean_channel,
          'external_order_id', _external_order_id,
          'external_staff_id', _external_staff_id
        )
      )
      returning id into _main_ledger_id;
    end if;

    if _reward_awarded then
      update public.pass_instances
      set stamps = _next_stamps,
          points = _next_points,
          offer_version_id = _next_offer_id,
          last_visit_at = now()
      where id = _pass.id;

      insert into public.pass_transactions (
        pass_serial, business_id, action, amount_sar, program_type,
        stamp_delta, points_delta, morph_applied, stamps_after,
        points_after, morphed_after, branch_id, cashier_device_name, idempotency_key
      ) values (
        _pass.serial,
        _biz.id,
        case when _pass.program_type = 'points' then 'points' else 'stamp' end,
        case when _pass.program_type = 'points' then (_safe_amount::numeric / 100.0) else null end,
        _pass.program_type,
        case when _pass.program_type = 'points' then 0 else 1 end,
        case when _pass.program_type = 'points' then _earned_points else 0 end,
        false,
        _next_stamps,
        _next_points,
        _pass.morphed,
        _branch_id,
        'foodus:' || _clean_channel,
        _clean_idem
      );
    end if;

    select * into _final_offer from public.offer_versions where id = _next_offer_id;
    select
      count(*)::integer,
      coalesce(jsonb_agg(jsonb_build_object(
        'id', cr.id,
        'offer_version_id', cr.offer_version_id,
        'reward_title_snapshot_en', cr.reward_title_snapshot_en,
        'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
        'unlocked_at', cr.unlocked_at,
        'offer_version', ov.version
      ) order by cr.unlocked_at asc), '[]'::jsonb)
    into _remaining_unlocked, _unlocked_json
    from public.customer_rewards cr
    left join public.offer_versions ov on ov.id = cr.offer_version_id
    where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

    _balance := case when _pass.program_type = 'points' then _next_points else _next_stamps end;
    _target := case when _pass.program_type = 'points' then coalesce(_biz.points_per_reward, 100) else coalesce(_final_offer.target_stamps, _biz.target_stamps, 8) end;
    _can_redeem := _remaining_unlocked > 0 or _balance >= _target;
  else
    _final_offer := _current_offer;
    _target := coalesce(_current_offer.target_stamps, _biz.target_stamps, 8);
  end if;

  -- 3. Always insert customer_visits row when phone is resolved
  if _norm_phone is not null then
    insert into public.customer_visits (
      business_id,
      branch_id,
      phone_e164,
      pass_serial,
      external_order_id,
      external_staff_id,
      channel,
      amount_halalas,
      reward_awarded,
      ledger_id,
      idempotency_key
    ) values (
      _biz.id,
      _branch_id,
      _norm_phone,
      case when _has_card then _pass.serial else null end,
      _external_order_id,
      _external_staff_id,
      _clean_channel,
      _safe_amount,
      _reward_awarded,
      _main_ledger_id,
      _clean_idem
    )
    returning id into _visit_id;
  end if;

  return jsonb_build_object(
    'idempotent_replay', false,
    'visit_id', _visit_id,
    'business_id', _biz.id,
    'slug', _biz.slug,
    'phone_e164', _norm_phone,
    'visit_count', coalesce(_profile.visit_count, 0),
    'total_spend_halalas', coalesce(_profile.total_spend_halalas, 0),
    'has_card', _has_card,
    'wallet_attached', _has_card,
    'reward_awarded', _reward_awarded,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'program_type', coalesce(_pass.program_type, _biz.program_type),
    'supported_programs', jsonb_build_array('stamp'),
    'balance', _balance,
    'target', _target,
    'can_redeem', _can_redeem,
    'offer_version', coalesce(_final_offer.version, 1),
    'is_legacy_offer', (_pass.id is not null and _final_offer.id is distinct from _current_offer.id),
    'offer_title_en', coalesce(_final_offer.reward_title_en, _biz.offer_en, ''),
    'offer_title_ar', coalesce(_final_offer.reward_title_ar, _biz.offer_ar),
    'unlocked_rewards_count', _remaining_unlocked,
    'unlocked_rewards', _unlocked_json,
    'ledger_id', _main_ledger_id,
    'last_undoable_ledger_id', _main_ledger_id,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true),
    'upgraded_to_latest', _upgraded
  );
end;
$$;

revoke all on function public.partner_record_visit(text, text, text, text, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.partner_record_visit(text, text, text, text, text, bigint, text, text) to service_role;

-- 4.4 Redeem Reward (Frozen Rewards + Auto-Upgrade to Latest Offer Version)
create or replace function public.partner_redeem_reward(
  _foodus_tenant_id text,
  _foodus_branch_id text default null,
  _external_staff_id text default null,
  _pass_serial text default null,
  _reward_id uuid default null,
  _idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _branch_id uuid := null;
  _clean_idem text := nullif(trim(coalesce(_idempotency_key, '')), '');
  _pass public.pass_instances%rowtype;
  _existing_tx public.pass_transactions%rowtype;
  _current_offer public.offer_versions%rowtype;
  _pass_offer public.offer_versions%rowtype;
  _final_offer public.offer_versions%rowtype;
  _redeem_reward public.customer_rewards%rowtype;
  _stamp_delta integer := 0;
  _points_delta integer := 0;
  _next_stamps integer := 0;
  _next_points integer := 0;
  _next_offer_id uuid;
  _remaining_unlocked integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
  _upgraded boolean := false;
  _main_ledger_id uuid := null;
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
    and status = 'active'
  limit 1;

  if not found then
    raise exception 'Linked active PointPass tenant not found';
  end if;

  if _foodus_branch_id is not null and trim(_foodus_branch_id) <> '' then
    select id into _branch_id
    from public.branches
    where business_id = _biz.id
      and foodus_branch_id = trim(_foodus_branch_id)
    limit 1;
  end if;

  if _clean_idem is not null then
    perform pg_advisory_xact_lock(
      pg_catalog.hashtext('partner_redeem:' || _biz.id::text || ':' || _clean_idem)
    );
  end if;

  select * into _pass
  from public.pass_instances p
  where p.business_id = _biz.id
    and lower(p.serial) = lower(trim(coalesce(_pass_serial, '')))
  for update;

  if not found then
    raise exception 'Pass does not belong to this business';
  end if;

  if _pass.wallet_serial is null then
    raise exception 'Customer must download their wallet pass before redeeming rewards';
  end if;

  _current_offer := public.ensure_current_offer_version(_biz.id);
  if _pass.offer_version_id is not null then
    select * into _pass_offer from public.offer_versions where id = _pass.offer_version_id;
  end if;
  if _pass_offer.id is null then
    _pass_offer := _current_offer;
  end if;

  if _clean_idem is not null then
    select * into _existing_tx
    from public.pass_transactions t
    where t.business_id = _biz.id
      and t.idempotency_key = _clean_idem
    limit 1;

    if found then
      select
        count(*)::integer,
        coalesce(jsonb_agg(jsonb_build_object(
          'id', cr.id,
          'offer_version_id', cr.offer_version_id,
          'reward_title_snapshot_en', cr.reward_title_snapshot_en,
          'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
          'unlocked_at', cr.unlocked_at,
          'offer_version', ov.version
        ) order by cr.unlocked_at asc), '[]'::jsonb)
      into _remaining_unlocked, _unlocked_json
      from public.customer_rewards cr
      left join public.offer_versions ov on ov.id = cr.offer_version_id
      where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

      return jsonb_build_object(
        'idempotent_replay', true,
        'business_id', _biz.id,
        'slug', _biz.slug,
        'pass_serial', _pass.serial,
        'wallet_serial', _pass.wallet_serial,
        'program_type', _pass.program_type,
        'supported_programs', jsonb_build_array('stamp'),
        'balance', case when _pass.program_type = 'points' then _pass.points else _pass.stamps end,
        'target', case when _pass.program_type = 'points' then coalesce(_biz.points_per_reward, 100) else coalesce(_pass_offer.target_stamps, _biz.target_stamps, 8) end,
        'can_redeem', (_remaining_unlocked > 0),
        'offer_version', _pass_offer.version,
        'is_legacy_offer', (_pass_offer.id is distinct from _current_offer.id),
        'offer_title_en', coalesce(_pass_offer.reward_title_en, _biz.offer_en, ''),
        'offer_title_ar', coalesce(_pass_offer.reward_title_ar, _biz.offer_ar),
        'unlocked_rewards_count', _remaining_unlocked,
        'unlocked_rewards', _unlocked_json,
        'ledger_id', null,
        'last_undoable_ledger_id', null,
        'upgraded_to_latest', false,
        'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
        'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true)
      );
    end if;
  end if;

  _next_offer_id := _pass_offer.id;
  _next_stamps := _pass.stamps;
  _next_points := _pass.points;

  if _pass.program_type = 'points' then
    if coalesce(_biz.points_per_reward, 0) <= 0 then
      raise exception 'Business points reward threshold is invalid';
    end if;
    if _pass.points < _biz.points_per_reward then
      raise exception 'Insufficient points for reward redemption';
    end if;
    _points_delta := -_biz.points_per_reward;
    _next_points := _pass.points + _points_delta;

    insert into public.loyalty_ledger (
      business_id, pass_instance_id, offer_version_id, event_type, delta,
      actor_type, metadata
    ) values (
      _biz.id, _pass.id, _pass_offer.id, 'reward_redeem', _points_delta,
      'cashier',
      jsonb_build_object(
        'source', 'foodus_partner',
        'external_staff_id', _external_staff_id
      )
    )
    returning id into _main_ledger_id;
  else
    if _reward_id is not null then
      select cr.* into _redeem_reward
      from public.customer_rewards cr
      where cr.id = _reward_id
        and cr.pass_instance_id = _pass.id
        and cr.status = 'unlocked'
      for update;
    else
      select cr.* into _redeem_reward
      from public.customer_rewards cr
      where cr.pass_instance_id = _pass.id
        and cr.status = 'unlocked'
      order by cr.unlocked_at asc
      limit 1
      for update;
    end if;

    if found then
      update public.customer_rewards
      set status = 'redeemed',
          redeemed_at = now()
      where id = _redeem_reward.id;

      if _pass.stamps >= _pass_offer.target_stamps then
        _stamp_delta := -_pass_offer.target_stamps;
        _next_stamps := greatest(0, _pass.stamps - _pass_offer.target_stamps);
      else
        _stamp_delta := 0;
        _next_stamps := _pass.stamps;
      end if;
    elsif _reward_id is null and _pass.stamps >= _pass_offer.target_stamps then
      _stamp_delta := -_pass_offer.target_stamps;
      _next_stamps := _pass.stamps - _pass_offer.target_stamps;
    else
      raise exception 'Insufficient stamps or no unlocked reward available for redemption';
    end if;

    select count(*)::integer into _remaining_unlocked
    from public.customer_rewards cr
    where cr.pass_instance_id = _pass.id
      and cr.status = 'unlocked';

    if _remaining_unlocked = 0 and _pass_offer.id <> _current_offer.id then
      _next_offer_id := _current_offer.id;
      _upgraded := true;
      insert into public.loyalty_ledger (
        business_id, pass_instance_id, offer_version_id, event_type, delta,
        actor_type, metadata
      ) values (
        _biz.id, _pass.id, _current_offer.id, 'version_upgrade', 0,
        'cashier',
        jsonb_build_object(
          'reason', 'post_redemption_upgrade',
          'from_offer_version_id', _pass_offer.id,
          'to_offer_version_id', _current_offer.id,
          'source', 'foodus_partner',
          'external_staff_id', _external_staff_id
        )
      );
    end if;

    insert into public.loyalty_ledger (
      business_id, pass_instance_id, offer_version_id, event_type, delta,
      actor_type, metadata
    ) values (
      _biz.id, _pass.id, _next_offer_id, 'reward_redeem', _stamp_delta,
      'cashier',
      jsonb_build_object(
        'reward_id', _redeem_reward.id,
        'prev_stamps', _pass.stamps,
        'next_stamps', _next_stamps,
        'prev_offer_version_id', _pass_offer.id,
        'next_offer_version_id', _next_offer_id,
        'upgraded', _upgraded,
        'source', 'foodus_partner',
        'external_staff_id', _external_staff_id
      )
    )
    returning id into _main_ledger_id;
  end if;

  update public.pass_instances
  set stamps = _next_stamps,
      points = _next_points,
      offer_version_id = _next_offer_id,
      last_visit_at = now()
  where id = _pass.id;

  insert into public.pass_transactions (
    pass_serial, business_id, action, program_type,
    stamp_delta, points_delta, morph_applied, stamps_after,
    points_after, morphed_after, branch_id, cashier_device_name, idempotency_key
  ) values (
    _pass.serial, _biz.id, 'redeem', _pass.program_type,
    _stamp_delta, _points_delta, false, _next_stamps,
    _next_points, _pass.morphed, _branch_id, 'foodus:partner', _clean_idem
  );

  select * into _final_offer from public.offer_versions where id = _next_offer_id;

  select
    count(*)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', cr.id,
      'offer_version_id', cr.offer_version_id,
      'reward_title_snapshot_en', cr.reward_title_snapshot_en,
      'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
      'unlocked_at', cr.unlocked_at,
      'offer_version', ov.version
    ) order by cr.unlocked_at asc), '[]'::jsonb)
  into _remaining_unlocked, _unlocked_json
  from public.customer_rewards cr
  left join public.offer_versions ov on ov.id = cr.offer_version_id
  where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

  return jsonb_build_object(
    'idempotent_replay', false,
    'business_id', _biz.id,
    'slug', _biz.slug,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'program_type', _pass.program_type,
    'supported_programs', jsonb_build_array('stamp'),
    'balance', case when _pass.program_type = 'points' then _next_points else _next_stamps end,
    'target', case when _pass.program_type = 'points' then coalesce(_biz.points_per_reward, 100) else coalesce(_final_offer.target_stamps, _biz.target_stamps, 8) end,
    'can_redeem', (_remaining_unlocked > 0 or (_pass.program_type = 'points' and _next_points >= coalesce(_biz.points_per_reward, 100)) or (_pass.program_type <> 'points' and _next_stamps >= coalesce(_final_offer.target_stamps, _biz.target_stamps, 8))),
    'offer_version', coalesce(_final_offer.version, 1),
    'is_legacy_offer', (_final_offer.id is distinct from _current_offer.id),
    'offer_title_en', coalesce(_final_offer.reward_title_en, _biz.offer_en, ''),
    'offer_title_ar', coalesce(_final_offer.reward_title_ar, _biz.offer_ar),
    'unlocked_rewards_count', _remaining_unlocked,
    'unlocked_rewards', _unlocked_json,
    'ledger_id', _main_ledger_id,
    'last_undoable_ledger_id', _main_ledger_id,
    'upgraded_to_latest', _upgraded,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true)
  );
end;
$$;

revoke all on function public.partner_redeem_reward(text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.partner_redeem_reward(text, text, text, text, uuid, text) to service_role;

-- 4.5 10-Minute Undo Action (Identical to cashier_undo_action)
create or replace function public.partner_undo_action(
  _foodus_tenant_id text,
  _external_staff_id text default null,
  _ledger_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _entry public.loyalty_ledger%rowtype;
  _pass public.pass_instances%rowtype;
  _restored_stamps integer;
  _restored_offer_id uuid;
  _reward_id uuid;
  _unlocked_ids uuid[];
  _final_offer public.offer_versions%rowtype;
  _current_offer public.offer_versions%rowtype;
  _remaining_unlocked integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
    and status = 'active'
  limit 1;

  if not found then
    raise exception 'Linked active PointPass tenant not found';
  end if;

  select * into _entry
  from public.loyalty_ledger l
  where l.id = _ledger_id
    and l.business_id = _biz.id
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
    and p.business_id = _biz.id
  for update;

  if not found then
    raise exception 'Pass not found';
  end if;

  _restored_stamps := coalesce((_entry.metadata->>'prev_stamps')::integer, _pass.stamps);
  _restored_offer_id := coalesce((_entry.metadata->>'prev_offer_version_id')::uuid, _pass.offer_version_id);

  if _entry.event_type = 'stamp_add' then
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
    actor_type, metadata
  ) values (
    _biz.id, _pass.id, _restored_offer_id, 'undo', -_entry.delta,
    'cashier',
    jsonb_build_object(
      'target_ledger_id', _entry.id,
      'undone_event_type', _entry.event_type,
      'restored_stamps', _restored_stamps,
      'restored_offer_version_id', _restored_offer_id,
      'source', 'foodus_partner',
      'external_staff_id', _external_staff_id
    )
  );

  _current_offer := public.ensure_current_offer_version(_biz.id);
  select * into _final_offer from public.offer_versions where id = _restored_offer_id;
  if _final_offer.id is null then
    _final_offer := _current_offer;
  end if;

  select
    count(*)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', cr.id,
      'offer_version_id', cr.offer_version_id,
      'reward_title_snapshot_en', cr.reward_title_snapshot_en,
      'reward_title_snapshot_ar', cr.reward_title_snapshot_ar,
      'unlocked_at', cr.unlocked_at,
      'offer_version', ov.version
    ) order by cr.unlocked_at asc), '[]'::jsonb)
  into _remaining_unlocked, _unlocked_json
  from public.customer_rewards cr
  left join public.offer_versions ov on ov.id = cr.offer_version_id
  where cr.pass_instance_id = _pass.id and cr.status = 'unlocked';

  return jsonb_build_object(
    'ok', true,
    'business_id', _biz.id,
    'slug', _biz.slug,
    'pass_serial', _pass.serial,
    'wallet_serial', _pass.wallet_serial,
    'program_type', _pass.program_type,
    'supported_programs', jsonb_build_array('stamp'),
    'balance', greatest(0, _restored_stamps),
    'target', coalesce(_final_offer.target_stamps, _biz.target_stamps, 8),
    'can_redeem', (_remaining_unlocked > 0 or greatest(0, _restored_stamps) >= coalesce(_final_offer.target_stamps, _biz.target_stamps, 8)),
    'offer_version', coalesce(_final_offer.version, 1),
    'is_legacy_offer', (_final_offer.id is distinct from _current_offer.id),
    'offer_title_en', coalesce(_final_offer.reward_title_en, _biz.offer_en, ''),
    'offer_title_ar', coalesce(_final_offer.reward_title_ar, _biz.offer_ar),
    'unlocked_rewards_count', _remaining_unlocked,
    'unlocked_rewards', _unlocked_json,
    'last_undoable_ledger_id', null,
    'preferred_lang', coalesce(_pass.preferred_lang, 'en'),
    'allow_geo_alerts', coalesce(_pass.allow_geo_alerts, true)
  );
end;
$$;

revoke all on function public.partner_undo_action(text, text, uuid) from public, anon, authenticated;
grant execute on function public.partner_undo_action(text, text, uuid) to service_role;

-- 4.6 Batch Customer Summary by Phones
create or replace function public.partner_list_customers(
  _foodus_tenant_id text,
  _phones text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _current_offer public.offer_versions%rowtype;
  _norm_phones text[];
  _result jsonb := '[]'::jsonb;
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
  limit 1;

  if not found then
    raise exception 'Linked PointPass tenant not found';
  end if;

  select * into _current_offer
  from public.offer_versions
  where business_id = _biz.id
    and is_current = true
  limit 1;

  select coalesce(array_agg(distinct np), array[]::text[])
  into _norm_phones
  from (
    select public.normalize_customer_phone(raw_p) as np
    from unnest(coalesce(_phones, array[]::text[])) as raw_p
  ) s
  where np is not null;

  if array_length(_norm_phones, 1) is null then
    return '[]'::jsonb;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'phone_e164', q.phone_e164,
        'visit_count', coalesce(cp.visit_count, 0),
        'last_visit_at', coalesce(cp.last_visit_at, p.last_visit_at),
        'has_card', (p.wallet_serial is not null),
        'pass_serial', p.serial,
        'program_type', coalesce(p.program_type, _biz.program_type),
        'balance', case when p.program_type = 'points' then coalesce(p.points, 0) else coalesce(p.stamps, 0) end,
        'target', case
          when p.program_type = 'points' then coalesce(_biz.points_per_reward, 100)
          else coalesce(ov.target_stamps, _current_offer.target_stamps, _biz.target_stamps, 8)
        end,
        'unlocked_rewards_count', coalesce(ur.cnt, 0)
      )
    ),
    '[]'::jsonb
  )
  into _result
  from unnest(_norm_phones) as q(phone_e164)
  left join public.customer_profiles cp
    on cp.business_id = _biz.id
   and cp.phone_e164 = q.phone_e164
  left join public.pass_instances p
    on p.business_id = _biz.id
   and p.phone = q.phone_e164
  left join public.offer_versions ov
    on ov.id = p.offer_version_id
  left join lateral (
    select count(*)::integer as cnt
    from public.customer_rewards cr
    where cr.pass_instance_id = p.id
      and cr.status = 'unlocked'
  ) ur on true;

  return _result;
end;
$$;

revoke all on function public.partner_list_customers(text, text[]) from public, anon, authenticated;
grant execute on function public.partner_list_customers(text, text[]) to service_role;

-- 4.7 Service-Role Wrappers for Program Lifecycle Summary, Offer Publish, and Recovery Link
create or replace function public.partner_get_offer_lifecycle_summary(_foodus_tenant_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _current public.offer_versions%rowtype;
  _zero_stamp_count integer := 0;
  _mid_cycle_count integer := 0;
  _unlocked_rewards_count integer := 0;
  _legacy_holders_count integer := 0;
  _legacy_breakdown jsonb := '[]'::jsonb;
  _total_profiles integer := 0;
  _total_active_cards integer := 0;
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
  limit 1;

  if not found then
    raise exception 'Linked PointPass tenant not found';
  end if;

  select * into _current
  from public.offer_versions
  where business_id = _biz.id and is_current = true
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
    )::integer,
    count(*) filter (where p.wallet_serial is not null)::integer
  into _zero_stamp_count, _mid_cycle_count, _legacy_holders_count, _total_active_cards
  from public.pass_instances p
  where p.business_id = _biz.id;

  select count(*)::integer into _unlocked_rewards_count
  from public.customer_rewards cr
  where cr.business_id = _biz.id and cr.status = 'unlocked';

  select count(*)::integer into _total_profiles
  from public.customer_profiles cp
  where cp.business_id = _biz.id;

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
        ov.id, ov.version, ov.target_stamps, ov.reward_title_en, ov.reward_title_ar,
        count(p.id)::integer as holder_count
      from public.offer_versions ov
      join public.pass_instances p
        on p.offer_version_id = ov.id and p.business_id = _biz.id
      where ov.business_id = _biz.id and ov.id <> _current.id
      group by ov.id, ov.version, ov.target_stamps, ov.reward_title_en, ov.reward_title_ar
      having count(p.id) > 0
    ) sub;
  end if;

  return jsonb_build_object(
    'design_version', coalesce(_biz.design_version, 1),
    'current_offer', case when _current.id is not null then jsonb_build_object(
      'id', _current.id,
      'version', _current.version,
      'mode', _current.mode,
      'target_stamps', _current.target_stamps,
      'reward_title_en', _current.reward_title_en,
      'reward_title_ar', _current.reward_title_ar,
      'created_at', _current.created_at
    ) else null end,
    'zero_stamp_count', coalesce(_zero_stamp_count, 0),
    'mid_cycle_count', coalesce(_mid_cycle_count, 0),
    'unlocked_rewards_count', coalesce(_unlocked_rewards_count, 0),
    'legacy_holders_count', coalesce(_legacy_holders_count, 0),
    'legacy_breakdown', _legacy_breakdown,
    'total_profiles', coalesce(_total_profiles, 0),
    'total_active_cards', coalesce(_total_active_cards, 0)
  );
end;
$$;

revoke all on function public.partner_get_offer_lifecycle_summary(text) from public, anon, authenticated;
grant execute on function public.partner_get_offer_lifecycle_summary(text) to service_role;

create or replace function public.partner_publish_offer_version(
  _foodus_tenant_id text,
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
  _biz public.businesses%rowtype;
  _prev public.offer_versions%rowtype;
  _next public.offer_versions%rowtype;
  _clean_en text := nullif(trim(coalesce(_reward_title_en, '')), '');
  _clean_ar text := nullif(trim(coalesce(_reward_title_ar, '')), '');
  _migrated_ids uuid[];
  _migrated_count integer := 0;
  _legacy_protected integer := 0;
begin
  if _target_stamps is null or _target_stamps < 1 or _target_stamps > 30 then
    raise exception 'Target stamps must be between 1 and 30';
  end if;

  if _clean_en is null and _clean_ar is null then
    raise exception 'At least one reward title (English or Arabic) is required';
  end if;

  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
  for update;

  if not found then
    raise exception 'Linked PointPass tenant not found';
  end if;

  _prev := public.ensure_current_offer_version(_biz.id);

  update public.offer_versions
  set is_current = false
  where business_id = _biz.id and is_current = true;

  insert into public.offer_versions (
    business_id, version, mode, target_stamps, reward_title_en, reward_title_ar, is_current
  ) values (
    _biz.id, coalesce(_prev.version, 0) + 1, 'stamp', _target_stamps, _clean_en, _clean_ar, true
  )
  returning * into _next;

  update public.businesses
  set target_stamps = _target_stamps,
      offer_en = coalesce(_clean_en, _clean_ar, ''),
      offer_ar = coalesce(_clean_ar, _clean_en, '')
  where id = _biz.id;

  with migrated as (
    update public.pass_instances p
    set offer_version_id = _next.id
    where p.business_id = _biz.id
      and coalesce(p.stamps, 0) = 0
      and p.offer_version_id is distinct from _next.id
      and not exists (
        select 1 from public.customer_rewards cr
        where cr.pass_instance_id = p.id and cr.status = 'unlocked'
      )
    returning p.id
  )
  select coalesce(array_agg(id), array[]::uuid[]), count(*)::integer
  into _migrated_ids, _migrated_count
  from migrated;

  if _migrated_count > 0 then
    insert into public.loyalty_ledger (
      business_id, pass_instance_id, offer_version_id, event_type, delta, actor_type, metadata
    )
    select
      _biz.id, mid, _next.id, 'version_upgrade', 0, 'owner',
      jsonb_build_object(
        'reason', 'zero_stamp_auto_migration',
        'from_version', _prev.version,
        'to_version', _next.version,
        'source', 'foodus_partner'
      )
    from unnest(_migrated_ids) as mid;
  end if;

  select count(*)::integer into _legacy_protected
  from public.pass_instances p
  where p.business_id = _biz.id
    and p.offer_version_id is distinct from _next.id;

  return jsonb_build_object(
    'business_id', _biz.id,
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

revoke all on function public.partner_publish_offer_version(text, integer, text, text) from public, anon, authenticated;
grant execute on function public.partner_publish_offer_version(text, integer, text, text) to service_role;

create or replace function public.partner_issue_recovery_link(
  _foodus_tenant_id text,
  _query text,
  _external_staff_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _biz public.businesses%rowtype;
  _pass public.pass_instances%rowtype;
  _clean_query text := trim(coalesce(_query, ''));
  _norm_phone text;
  _raw_token text;
  _token_hash bytea;
  _expires_at timestamptz := now() + interval '15 minutes';
begin
  select * into _biz
  from public.businesses
  where foodus_tenant_id = trim(coalesce(_foodus_tenant_id, ''))
    and status = 'active'
  limit 1;

  if not found then
    raise exception 'Linked active PointPass tenant not found';
  end if;

  select * into _pass
  from public.pass_instances p
  where p.business_id = _biz.id
    and (
      p.serial = _clean_query
      or lower(p.serial) = lower(_clean_query)
      or p.wallet_serial = _clean_query
    )
  order by (p.wallet_serial is not null) desc, p.created_at asc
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

  if _pass.id is null then
    raise exception 'Customer pass not found for this business';
  end if;

  _raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  _token_hash := extensions.digest(_raw_token, 'sha256');

  insert into public.pass_recovery_tokens (
    business_id, pass_instance_id, token_hash, expires_at, issued_by_type
  ) values (
    _biz.id, _pass.id, _token_hash, _expires_at, 'cashier'
  );

  insert into public.loyalty_ledger (
    business_id, pass_instance_id, offer_version_id, event_type, delta, actor_type, metadata
  ) values (
    _biz.id, _pass.id, _pass.offer_version_id, 'pass_recovery_issued', 0, 'cashier',
    jsonb_build_object(
      'expires_at', _expires_at,
      'source', 'foodus_partner',
      'external_staff_id', _external_staff_id
    )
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

revoke all on function public.partner_issue_recovery_link(text, text, text) from public, anon, authenticated;
grant execute on function public.partner_issue_recovery_link(text, text, text) to service_role;

commit;
