-- ============================================================================
-- PointPass — Forward-Only Fix for cashier_lookup_pass
-- 20261216010000_fix_cashier_lookup_pass.sql
--
-- Fixes:
-- 1. Replaces unassigned `record` variable `_undo_row` (which threw PostgreSQL
--    error 55000 "record \"_undo_row\" is not assigned yet" whenever a pass had
--    no undoable loyalty_ledger entry in the last 10 minutes) with typed scalar
--    variables initialized to NULL.
-- 2. Broadens strictly business-scoped lookup matching for raw 5/6-digit serials
--    (e.g. 48291 -> PP-48291) and all Saudi/E.164 phone formats (05XXXXXXXX,
--    5XXXXXXXX, 9665XXXXXXXX, +9665XXXXXXXX).
-- ============================================================================

begin;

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
  _digits_only text;
  _pp_candidate text;
  _norm_phone text;
  _norm_digits text;
  _pass public.pass_instances%rowtype;
  _redeemed integer := 0;
  _total_stamps_issued integer := 0;
  _unlocked_count integer := 0;
  _unlocked_json jsonb := '[]'::jsonb;
  _undo_ledger_id uuid := null;
  _undo_event_type text := null;
  _undo_created_at timestamptz := null;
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

  _digits_only := regexp_replace(_clean_query, '[^0-9]', '', 'g');
  _pp_candidate := case
    when _digits_only ~ '^[0-9]{5,6}$' then 'PP-' || _digits_only
    else null
  end;

  -- 1. Serial / wallet_serial match (supports PP-XXXXX, raw 5-6 digit codes, or wallet_serial)
  select * into _pass
  from public.pass_instances p
  where p.business_id = _business.id
    and (
      p.serial = _clean_query
      or lower(p.serial) = lower(_clean_query)
      or (_pp_candidate is not null and lower(p.serial) = lower(_pp_candidate))
      or p.wallet_serial = _clean_query
    )
  order by p.created_at asc
  limit 1;

  -- 2. Phone match within this business only (handles 05..., 5..., 9665..., +9665...)
  if not found then
    _norm_phone := public.normalize_customer_phone(_clean_query);
    if _norm_phone is not null then
      _norm_digits := regexp_replace(_norm_phone, '[^0-9]', '', 'g');
      select * into _pass
      from public.pass_instances p
      where p.business_id = _business.id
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

  -- Typed scalar variables safely remain NULL when no undoable entry exists
  select l.id, l.event_type, l.created_at
  into _undo_ledger_id, _undo_event_type, _undo_created_at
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
    coalesce(_pass_offer.reward_title_en, _pass_offer.reward_title_ar, _business.offer_en, ''),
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
    _undo_ledger_id,
    _undo_event_type,
    _undo_created_at;
end;
$$;

revoke all on function public.cashier_lookup_pass(text, text, text) from public;
grant execute on function public.cashier_lookup_pass(text, text, text) to anon, authenticated, service_role;

commit;
