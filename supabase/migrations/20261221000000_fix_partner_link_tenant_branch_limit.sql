-- ============================================================================
-- PointPass — Fix Foodus partner_link_tenant Branch Limit & Default Branch Adoption
-- 20261221000000_fix_partner_link_tenant_branch_limit.sql
--
-- Fixes:
-- 1. Grants Foodus-linked businesses (foodus_tenant_id IS NOT NULL) multi-location
--    allowance in business_location_entitlement() so 1-branch and multi-branch
--    Foodus restaurants never fail trg_enforce_branch_location_limit.
-- 2. Updates partner_link_tenant() to adopt an existing unlinked auto-seeded
--    default branch (foodus_branch_id IS NULL, preferring code = 'main') for the
--    first synced Foodus branch instead of inserting a duplicate branch row.
-- ============================================================================

begin;

-- 1. Allow Foodus-linked tenants full multi-branch capacity under trg_enforce_branch_location_limit
create or replace function public.business_location_entitlement(_business_id uuid)
returns table (
  plan text,
  max_locations integer,
  multi_location boolean,
  location_comparison boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    case
      when b.foodus_tenant_id is not null
        or b.plan in ('multi_location', 'growth', 'enterprise') then 'multi_location'
      else 'single_location'
    end as plan,
    case
      when b.foodus_tenant_id is not null then 100
      when b.plan in ('multi_location', 'growth', 'enterprise') then 10
      else 1
    end as max_locations,
    case
      when b.foodus_tenant_id is not null
        or b.plan in ('multi_location', 'growth', 'enterprise') then true
      else false
    end as multi_location,
    case
      when b.foodus_tenant_id is not null
        or b.plan in ('multi_location', 'growth', 'enterprise') then true
      else false
    end as location_comparison
  from public.businesses b
  where b.id = _business_id;
$$;

grant execute on function public.business_location_entitlement(uuid) to authenticated, service_role;

-- 2. Update partner_link_tenant to adopt unlinked auto-seeded default branch & ensure plan allowance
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
  _active_branch_count integer := 0;
  _target_plan text := 'single_location';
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

  if _branches is not null and jsonb_typeof(_branches) = 'array' then
    select count(*)::integer into _active_branch_count
    from jsonb_array_elements(_branches) as elem
    where nullif(trim(coalesce(elem->>'foodus_branch_id', '')), '') is not null
      and lower(trim(coalesce(elem->>'status', 'active'))) <> 'inactive';
  end if;

  if _active_branch_count > 1 then
    _target_plan := 'multi_location';
  end if;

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
          status = _clean_status,
          plan = case
            when _active_branch_count > 1 and plan not in ('multi_location', 'growth', 'enterprise')
              then 'multi_location'
            else plan
          end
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
        plan,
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
        _target_plan,
        _clean_status
      )
      returning * into _biz;
    end if;
  else
    update public.businesses
    set name_en = _clean_name_en,
        name_ar = _clean_name_ar,
        status = _clean_status,
        plan = case
          when _active_branch_count > 1 and plan not in ('multi_location', 'growth', 'enterprise')
            then 'multi_location'
          else plan
        end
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

      -- 1. Match already-linked branch by foodus_branch_id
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
        -- 2. Adopt existing unlinked auto-seeded default branch (preferring code = 'main')
        select * into _br_row
        from public.branches
        where business_id = _biz.id
          and foodus_branch_id is null
        order by (lower(code) = 'main') desc, created_at asc
        limit 1;

        if found then
          update public.branches
          set foodus_branch_id = _br_ext_id,
              name_en = _br_name_en,
              name_ar = _br_name_ar,
              address_en = coalesce(_br->>'address_en', address_en),
              address_ar = coalesce(_br->>'address_ar', address_ar),
              phone = coalesce(_br->>'phone', phone),
              status = _br_status,
              updated_at = now()
          where id = _br_row.id
          returning * into _br_row;
        else
          -- 3. Insert additional Foodus branch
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

commit;
