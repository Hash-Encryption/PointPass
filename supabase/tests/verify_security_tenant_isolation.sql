-- ============================================================================
-- PointPass Security Regression Suite
-- supabase/tests/verify_security_tenant_isolation.sql
--
-- Non-destructive test suite wrapped in BEGIN ... ROLLBACK.
-- Uses aclexplode() for PUBLIC pseudo-role ACL checks, has_table_privilege()
-- for anon/authenticated, and SET LOCAL ROLE anon / authenticated for real
-- role-level execution tests.
-- ============================================================================

begin;

do $$
declare
  _owner_a uuid := gen_random_uuid();
  _owner_b uuid := gen_random_uuid();
  _biz_a uuid;
  _biz_b uuid;
  _biz_inactive uuid;
  _token_a text := repeat('a', 64);
  _token_b text := repeat('b', 64);
  _token_expired text := repeat('c', 64);
  _token_revoked text := repeat('d', 64);
  _serial_a text;
  _serial_a2 text;
  _serial_b text;
  _serial_anon text;
  _access_token_a text;
  _access_token_anon text;
  _cnt integer;
  _res record;
  _err text;
  _i integer;
begin
  -- 1. ACL inspection for PUBLIC pseudo-role (grantee = 0) & privilege checks for anon/authenticated
  assert not exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, '{}'::aclitem[])) a
    where (
      (n.nspname = 'public' and c.relname in (
        'businesses', 'pass_instances', 'pass_transactions', 'cashier_sessions',
        'branches', 'staff_members', 'staff_branch_assignments', 'user_roles',
        'public_claim_throttle', 'public_pass_refresh_throttle', 'cashier_lookup_throttle'
      ))
      or (n.nspname = 'private' and c.relname = 'security_secrets')
    )
      and a.grantee = 0
  ), 'PUBLIC pseudo-role (grantee = 0) must have zero privileges on protected tables';

  -- Verify anon has ZERO SELECT/INSERT/UPDATE/DELETE on all protected tables
  for _err in
    select unnest(array[
      'public.businesses', 'public.pass_instances', 'public.pass_transactions',
      'public.cashier_sessions', 'public.branches', 'public.staff_members',
      'public.staff_branch_assignments', 'public.staff_cashier_credentials',
      'public.user_roles',
      'public.public_claim_throttle', 'public.public_pass_refresh_throttle',
      'public.cashier_lookup_throttle', 'public.cashier_staff_pin_business_throttle',
      'private.security_secrets'
    ])
  loop
    assert not has_table_privilege('anon', _err, 'SELECT'), 'anon must NOT have SELECT on ' || _err;
    assert not has_table_privilege('anon', _err, 'INSERT'), 'anon must NOT have INSERT on ' || _err;
    assert not has_table_privilege('anon', _err, 'UPDATE'), 'anon must NOT have UPDATE on ' || _err;
    assert not has_table_privilege('anon', _err, 'DELETE'), 'anon must NOT have DELETE on ' || _err;
  end loop;

  -- Verify authenticated has zero privileges on throttle/secret/credential tables
  for _err in
    select unnest(array[
      'public.public_claim_throttle', 'public.public_pass_refresh_throttle',
      'public.cashier_lookup_throttle', 'public.cashier_staff_pin_business_throttle',
      'public.staff_cashier_credentials', 'private.security_secrets'
    ])
  loop
    assert not has_table_privilege('authenticated', _err, 'SELECT'), 'authenticated must NOT have SELECT on ' || _err;
    assert not has_table_privilege('authenticated', _err, 'INSERT'), 'authenticated must NOT have INSERT on ' || _err;
    assert not has_table_privilege('authenticated', _err, 'UPDATE'), 'authenticated must NOT have UPDATE on ' || _err;
    assert not has_table_privilege('authenticated', _err, 'DELETE'), 'authenticated must NOT have DELETE on ' || _err;
  end loop;

  -- Verify authenticated cannot directly mutate pass_instances, pass_transactions, or cashier_sessions
  for _err in
    select unnest(array['public.pass_instances', 'public.pass_transactions', 'public.cashier_sessions'])
  loop
    assert not has_table_privilege('authenticated', _err, 'INSERT'), 'authenticated must NOT have INSERT on ' || _err;
    assert not has_table_privilege('authenticated', _err, 'UPDATE'), 'authenticated must NOT have UPDATE on ' || _err;
    assert not has_table_privilege('authenticated', _err, 'DELETE'), 'authenticated must NOT have DELETE on ' || _err;
  end loop;

  -- Function execute privileges
  assert has_function_privilege('anon', 'public.get_public_business_by_slug(text)', 'EXECUTE'),
    'anon must have EXECUTE on get_public_business_by_slug(text)';
  assert has_function_privilege('anon', 'public.claim_public_pass(text, text)', 'EXECUTE'),
    'anon must have EXECUTE on claim_public_pass(text, text)';
  assert has_function_privilege('anon', 'public.get_public_pass_status(text, text, text)', 'EXECUTE'),
    'anon must have EXECUTE on get_public_pass_status(text, text, text)';
  assert not has_function_privilege('anon', 'public.grant_welcome_stamp(text)', 'EXECUTE'),
    'anon must NOT have EXECUTE on grant_welcome_stamp(text)';
  assert not has_function_privilege('authenticated', 'public.grant_welcome_stamp(text)', 'EXECUTE'),
    'authenticated must NOT have EXECUTE on grant_welcome_stamp(text)';
  assert not has_function_privilege('anon', 'public.cleanup_expired_throttles(interval, integer)', 'EXECUTE'),
    'anon must NOT have EXECUTE on cleanup_expired_throttles';
  assert not has_function_privilege('authenticated', 'public.cleanup_expired_throttles(interval, integer)', 'EXECUTE'),
    'authenticated must NOT have EXECUTE on cleanup_expired_throttles';

  -- 2. Isolated Test Fixtures
  insert into auth.users (id, email)
  values
    (_owner_a, 'sec-owner-a@example.test'),
    (_owner_b, 'sec-owner-b@example.test')
  on conflict (id) do nothing;

  insert into public.businesses (owner_id, slug, name_ar, name_en, program_type, target_stamps, status)
  values (_owner_a, 'sec-test-inactive', 'متجر معطل', 'Inactive Store', 'stamp', 5, 'inactive')
  returning id into _biz_inactive;

  insert into public.businesses (owner_id, slug, name_ar, name_en, program_type, target_stamps, status)
  values (_owner_a, 'sec-test-a', 'متجر أ', 'Test Store A', 'stamp', 5, 'active')
  returning id into _biz_a;

  insert into public.businesses (owner_id, slug, name_ar, name_en, program_type, target_stamps, status)
  values (_owner_b, 'sec-test-b', 'متجر ب', 'Test Store B', 'stamp', 5, 'active')
  returning id into _biz_b;

  insert into public.cashier_sessions (business_id, token_hash, expires_at)
  values
    (_biz_a, extensions.digest(_token_a, 'sha256'), now() + interval '30 minutes'),
    (_biz_b, extensions.digest(_token_b, 'sha256'), now() + interval '30 minutes'),
    (_biz_a, extensions.digest(_token_expired, 'sha256'), now() - interval '5 minutes');

  insert into public.cashier_sessions (business_id, token_hash, expires_at, revoked_at)
  values (_biz_a, extensions.digest(_token_revoked, 'sha256'), now() + interval '30 minutes', now());

  -- Seed passes for Owner A & Owner B
  select * into _res from public.claim_public_pass('sec-test-a', '0551112222');
  _serial_a := _res.pass_serial;
  _access_token_a := _res.pass_access_token;

  select * into _res from public.claim_public_pass('sec-test-a', '0559998888');
  _serial_a2 := _res.pass_serial;

  select * into _res from public.claim_public_pass('sec-test-b', '0553334444');
  _serial_b := _res.pass_serial;

  -- 3. ACTUAL ROLE EXECUTION: SET LOCAL ROLE anon
  execute 'set local role anon';

  -- Public business lookup (active vs inactive)
  select count(*) into _cnt from public.get_public_business_by_slug('sec-test-a');
  assert _cnt = 1, 'anon: active business should be returned by get_public_business_by_slug';
  select count(*) into _cnt from public.get_public_business_by_slug('sec-test-inactive');
  assert _cnt = 0, 'anon: inactive business must NOT be returned';

  -- New public enrollment without OTP
  select * into _res from public.claim_public_pass('sec-test-a', '0557778888');
  _serial_anon := _res.pass_serial;
  _access_token_anon := _res.pass_access_token;
  assert _serial_anon like 'PP-%' and _res.pass_stamps = 1 and _access_token_anon is not null,
    'anon: new customer enrollment without OTP must issue PP-* pass, 1 stamp, and access_token';

  -- Duplicate phone enrollment must NOT reveal existing pass details
  select * into _res from public.claim_public_pass('sec-test-a', '+966557778888');
  assert _res.is_resumed and _res.pass_serial is null and _res.pass_stamps is null
    and _res.pass_wallet_serial is null and _res.pass_access_token is null,
    'anon: duplicate phone must NOT expose existing pass details';

  -- Invalid tokens must NOT exhaust legitimate customer's 60-request refresh allowance
  for _i in 1..65 loop
    select count(*) into _cnt from public.get_public_pass_status('sec-test-a', _serial_anon, 'invalid-token-probe-' || _i::text);
    assert _cnt = 0, 'anon: invalid access_token must return 0 rows';
  end loop;
  select count(*) into _cnt from public.get_public_pass_status('sec-test-a', _serial_anon, null);
  assert _cnt = 0, 'anon: null access_token must return 0 rows';

  -- Legitimate customer refresh still succeeds after 65 invalid-token attempts
  select * into _res from public.get_public_pass_status('sec-test-a', _serial_anon, _access_token_anon);
  assert _res.pass_serial = _serial_anon and _res.stamps = 1,
    'anon: valid customer refresh must NOT be exhausted by invalid-token probes';

  -- Cashier lookup & actions under anon role (terminal session-gated)
  for _err in
    select unnest(array[null::text, '', 'invalid_token', _token_expired, _token_revoked, _token_b])
  loop
    begin
      perform * from public.cashier_lookup_pass('sec-test-a', _serial_a, _err);
      raise exception 'Expected cashier_lookup_pass to fail for invalid session';
    exception when others then
      assert sqlerrm like '%Cashier session invalid or expired%', 'Unexpected error: ' || sqlerrm;
    end;
  end loop;

  select * into _res from public.cashier_lookup_pass('sec-test-a', _serial_a, _token_a);
  assert _res.pass_serial = _serial_a, 'Valid cashier session must find Business A short pass number';

  select count(*) into _cnt from public.cashier_lookup_pass('sec-test-a', _serial_b, _token_a);
  assert _cnt = 0, 'Business A cashier must NOT find Business B pass';

  begin
    perform * from public.cashier_apply_action('sec-test-a', _token_expired, _serial_a, 'stamp', null, 1, 'idem-bad-sess');
    raise exception 'Expected cashier_apply_action with expired session to fail';
  exception when others then
    assert sqlerrm like '%Cashier session invalid or expired%';
  end;

  -- Mandatory idempotency, conflict detection, atomic multi-stamp, redemption
  for _err in select unnest(array[null::text, '']) loop
    begin
      perform * from public.cashier_apply_action('sec-test-a', _token_a, _serial_a, 'stamp', null, 1, _err);
      raise exception 'Expected missing idempotency key to fail';
    exception when others then
      assert sqlerrm like '%Idempotency key is required%';
    end;
  end loop;

  select * into _res from public.cashier_apply_action('sec-test-a', _token_a, _serial_a, 'stamp', null, 4, 'idem-key-1');
  assert _res.pass_stamps = 5, 'Atomic multi-stamp (+4 from 1) must yield 5 stamps';

  select * into _res from public.cashier_apply_action('sec-test-a', _token_a, _serial_a, 'stamp', null, 4, 'idem-key-1');
  assert _res.pass_stamps = 5, 'Idempotent retry must return original 5 stamps';

  begin
    perform * from public.cashier_apply_action('sec-test-a', _token_a, _serial_a, 'stamp', null, 2, 'idem-key-1');
    raise exception 'Expected idempotency conflict error';
  exception when others then
    assert sqlerrm like '%Idempotency key conflict%';
  end;

  begin
    perform * from public.cashier_apply_action('sec-test-a', _token_a, _serial_a2, 'stamp', null, 4, 'idem-key-1');
    raise exception 'Expected cross-pass idempotency conflict error';
  exception when others then
    assert sqlerrm like '%Idempotency key conflict%';
  end;

  select * into _res from public.cashier_apply_action('sec-test-a', _token_a, _serial_a, 'redeem', null, 1, 'idem-redeem-1');
  assert _res.pass_stamps = 0, 'Redeem must deduct target_stamps down to 0';

  -- Direct table access & grant_welcome_stamp rejected under anon
  begin
    perform count(*) from public.businesses;
    raise exception 'Expected anon SELECT on businesses to fail';
  exception when insufficient_privilege then end;

  begin
    perform count(*) from public.pass_instances;
    raise exception 'Expected anon SELECT on pass_instances to fail';
  exception when insufficient_privilege then end;

  begin
    perform public.grant_welcome_stamp(_serial_a);
    raise exception 'Expected anon grant_welcome_stamp to fail';
  exception when insufficient_privilege then end;

  execute 'reset role';

  -- 4. ACTUAL ROLE EXECUTION: SET LOCAL ROLE authenticated (Owner A)
  perform set_config('request.jwt.claims', json_build_object('sub', _owner_a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  select count(*) into _cnt from public.businesses where id = _biz_a;
  assert _cnt = 1, 'Authenticated Owner A must see Business A';
  select count(*) into _cnt from public.businesses where id = _biz_b;
  assert _cnt = 0, 'Authenticated Owner A must NOT see Business B';
  select count(*) into _cnt from public.pass_instances where business_id = _biz_b;
  assert _cnt = 0, 'Authenticated Owner A must NOT see Business B passes';

  begin
    perform public.grant_welcome_stamp(_serial_a);
    raise exception 'Expected authenticated grant_welcome_stamp to fail';
  exception when insufficient_privilege then end;

  begin
    insert into public.pass_instances (business_slug, business_id, phone, serial, program_type)
    values ('sec-test-a', _biz_a, '+966550000001', 'PP-99999', 'stamp');
    raise exception 'Expected authenticated direct INSERT on pass_instances to fail';
  exception when insufficient_privilege then end;

  execute 'reset role';

  -- 5. DB-backed throttle tests (reset fixtures first)
  delete from public.cashier_lookup_throttle
  where session_id in (select id from public.cashier_sessions where business_id = _biz_a);

  for _i in 1..120 loop
    perform * from public.cashier_lookup_pass('sec-test-a', _serial_a, _token_a);
  end loop;
  begin
    perform * from public.cashier_lookup_pass('sec-test-a', _serial_a, _token_a);
    raise exception 'Expected cashier_lookup_pass rate limit error on 121st request';
  exception when others then
    assert sqlerrm like '%Too many lookup requests%';
  end;

  delete from public.public_pass_refresh_throttle
  where target_hash in (
    select extensions.digest(p.id::text, 'sha256')
    from public.pass_instances p
    where p.business_id = _biz_a
  );

  for _i in 1..60 loop
    perform * from public.get_public_pass_status('sec-test-a', _serial_a, _access_token_a);
  end loop;
  begin
    perform * from public.get_public_pass_status('sec-test-a', _serial_a, _access_token_a);
    raise exception 'Expected get_public_pass_status rate limit error on 61st request';
  exception when others then
    assert sqlerrm like '%Too many refresh requests%';
  end;

  -- Phone-backed claim DB throttle (10 attempts/60s per phone) + HMAC privacy check
  assert not exists (
    select 1 from public.public_claim_throttle
    where scope_key like '%0551112222%' or scope_key like '%966551112222%'
  ), 'public_claim_throttle must NEVER store plaintext phone numbers';

  delete from public.public_claim_throttle
  where scope_key = 'biz:' || _biz_a::text
     or scope_key like 'phone_hmac:%';
  for _i in 1..10 loop
    perform * from public.claim_public_pass('sec-test-a', '0551112222');
  end loop;
  begin
    perform * from public.claim_public_pass('sec-test-a', '0551112222');
    raise exception 'Expected phone-backed claim_public_pass rate limit on 11th request';
  exception when others then
    assert sqlerrm like '%Too many claim requests%';
  end;

  -- 6. Bounded throttle cleanup removes expired rows and preserves active rows
  insert into public.public_claim_throttle (scope_key, window_started_at, request_count)
  values
    ('expired-test-key', now() - interval '20 minutes', 5),
    ('active-test-key', now(), 3);

  perform public.cleanup_expired_throttles(interval '10 minutes', 100);
  assert not exists (select 1 from public.public_claim_throttle where scope_key = 'expired-test-key'),
    'cleanup_expired_throttles must remove expired throttle rows';
  assert exists (select 1 from public.public_claim_throttle where scope_key = 'active-test-key'),
    'cleanup_expired_throttles must preserve active throttle rows';

  -- 7. Per-staff PIN unlock RPC (no anon table reads, attribution, ambiguity, cross-tenant isolation)
  declare
    _branch_a uuid;
    _branch_b uuid;
    _staff_1 uuid;
    _staff_2 uuid;
    _staff_3 uuid;
    _staff_b uuid;
    _unlock_row record;
  begin
    select id into _branch_a
    from public.branches
    where business_id = _biz_a and status = 'active'
    limit 1;

    if _branch_a is null then
      insert into public.branches (business_id, code, name_ar, name_en, status)
      values (_biz_a, 'br-a1', 'فرع أ', 'Branch A', 'active')
      returning id into _branch_a;
    end if;

    select id into _branch_b
    from public.branches
    where business_id = _biz_b and status = 'active'
    limit 1;

    if _branch_b is null then
      insert into public.branches (business_id, code, name_ar, name_en, status)
      values (_biz_b, 'br-b1', 'فرع ب', 'Branch B', 'active')
      returning id into _branch_b;
    end if;

    insert into public.staff_members (business_id, code, name_ar, name_en, role, status)
    values (_biz_a, 'stf-1', 'كاشير 1', 'Cashier One', 'cashier', 'active')
    returning id into _staff_1;

    insert into public.staff_members (business_id, code, name_ar, name_en, role, status)
    values (_biz_a, 'stf-2', 'كاشير 2', 'Cashier Two', 'cashier', 'active')
    returning id into _staff_2;

    insert into public.staff_members (business_id, code, name_ar, name_en, role, status)
    values (_biz_a, 'stf-3', 'كاشير 3', 'Cashier Three', 'cashier', 'active')
    returning id into _staff_3;

    insert into public.staff_members (business_id, code, name_ar, name_en, role, status)
    values (_biz_b, 'stf-b', 'كاشير ب', 'Cashier B', 'cashier', 'active')
    returning id into _staff_b;

    insert into public.staff_branch_assignments (business_id, staff_id, branch_id)
    values
      (_biz_a, _staff_1, _branch_a),
      (_biz_a, _staff_2, _branch_a),
      (_biz_a, _staff_3, _branch_a),
      (_biz_b, _staff_b, _branch_b);

    insert into public.staff_cashier_credentials (staff_id, business_id, pin_hash)
    values
      (_staff_1, _biz_a, extensions.crypt('2468', extensions.gen_salt('bf'))),
      (_staff_2, _biz_a, extensions.crypt('7788', extensions.gen_salt('bf'))),
      (_staff_3, _biz_a, extensions.crypt('7788', extensions.gen_salt('bf'))),
      (_staff_b, _biz_b, extensions.crypt('3579', extensions.gen_salt('bf')));

    execute 'set local role anon';

    -- Confirm anon still cannot read staff_members or staff_cashier_credentials directly
    begin
      perform 1 from public.staff_members;
      raise exception 'Expected anon SELECT on staff_members to fail';
    exception when insufficient_privilege then end;

    begin
      perform 1 from public.staff_cashier_credentials;
      raise exception 'Expected anon SELECT on staff_cashier_credentials to fail';
    exception when insufficient_privilege then end;

    -- Unique staff PIN succeeds with staff_id and branch_id attribution
    select * into _unlock_row
    from public.cashier_unlock_by_staff_pin('sec-test-a', '2468', null, 'TestPOS');
    assert _unlock_row.staff_id = _staff_1, 'Unique staff PIN must attribute staff_id';
    assert _unlock_row.branch_id = _branch_a, 'Unique staff PIN must attribute branch_id';
    assert _unlock_row.cashier_session is not null, 'Unique staff PIN must issue cashier_session';

    -- Ambiguous shared PIN without cashier name is rejected without leaking staff records
    begin
      perform * from public.cashier_unlock_by_staff_pin('sec-test-a', '7788', null, 'TestPOS');
      raise exception 'Expected ambiguous shared PIN without name to raise an error';
    exception when others then
      assert sqlerrm like '%Multiple cashiers share this PIN%';
    end;

    -- Shared PIN disambiguated by cashier name succeeds with exact attribution
    select * into _unlock_row
    from public.cashier_unlock_by_staff_pin('sec-test-a', '7788', 'Cashier Two', 'TestPOS');
    assert _unlock_row.staff_id = _staff_2, 'Disambiguated shared PIN must attribute Cashier Two';

    -- Invalid PIN returns 0 rows (allowing fallback to global business PIN)
    select count(*) into _cnt
    from public.cashier_unlock_by_staff_pin('sec-test-a', '9999', null, 'TestPOS');
    assert _cnt = 0, 'Invalid staff PIN must return 0 rows';

    -- Cross-tenant isolation: Business B staff PIN against Business A slug returns 0 rows
    select count(*) into _cnt
    from public.cashier_unlock_by_staff_pin('sec-test-a', '3579', null, 'TestPOS');
    assert _cnt = 0, 'Business B staff PIN must NOT unlock Business A';

    -- Business-level brute-force throttle (15 failed attempts / 300s even with _cashier_name := null)
    execute 'reset role';
    delete from public.cashier_staff_pin_business_throttle where business_id = _biz_a;
    execute 'set local role anon';

    for _i in 1..15 loop
      perform * from public.cashier_unlock_by_staff_pin('sec-test-a', '9999', null, 'TestPOS');
    end loop;

    begin
      perform * from public.cashier_unlock_by_staff_pin('sec-test-a', '2468', null, 'TestPOS');
      raise exception 'Expected business-level staff PIN throttle after 15 failed attempts';
    exception when others then
      assert sqlerrm like '%Too many failed cashier PIN attempts%';
    end;

    execute 'reset role';
  end;
end $$;

rollback;
