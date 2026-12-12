-- ============================================================================
-- StreamKit B1.2 read-only audit: public.spend_fan_points RPC state
-- ============================================================================
--
-- Purpose:
--   Compare the live catalog state of public.spend_fan_points with the
--   postconditions of supabase/migrations/20261124000000_secure_spend_fan_points.sql.
--
-- Safety:
--   * This script has not been executed.
--   * It contains only SELECT statements plus READ ONLY transaction control.
--   * It ends in ROLLBACK. It does not change privileges, functions, roles,
--     data, or PostgREST state.
--   * Run it only against an approved staging project after review.
--
-- How to read it:
--   * Sections 0-4 are raw observations. Section 5 is the PASS/INVESTIGATE
--     summary. INVESTIGATE means the live catalog did not match the expected
--     postcondition or a prerequisite object was missing.
--   * Function-body checks are catalog text checks, not proof of runtime
--     behavior. They cannot prove the migration was applied, that the target is
--     staging, or that the RPC succeeds under a live spend attempt.
-- ============================================================================
BEGIN TRANSACTION READ ONLY;
-- ----------------------------------------------------------------------------
-- 0. Preconditions and session context
-- ----------------------------------------------------------------------------
select to_regprocedure(
    'public.spend_fan_points(uuid, uuid, uuid, text, jsonb)'
  ) is not null as five_arg_function_present,
  to_regprocedure(
    'public.spend_fan_points(uuid, uuid, text, jsonb)'
  ) is not null as legacy_function_present,
  to_regrole('anon') is not null as anon_role_present,
  to_regrole('authenticated') is not null as authenticated_role_present,
  to_regrole('service_role') is not null as service_role_present,
  to_regrole('postgres') is not null as postgres_role_present;
select current_database() as database_name,
  current_user as effective_user,
  session_user as login_user,
  current_setting('role', true) as role_setting,
  current_schema() as current_schema,
  current_setting('server_version') as server_version;
-- ----------------------------------------------------------------------------
-- 1. Function inventory and exact five-arg contract
-- ----------------------------------------------------------------------------
select p.oid::regprocedure::text as function_identity,
  pg_get_function_identity_arguments(p.oid) as identity_arguments,
  pg_get_function_arguments(p.oid) as declared_arguments,
  pg_get_function_result(p.oid) as result_type,
  owner.rolname as owner,
  p.prosecdef as security_definer,
  coalesce(array_to_string(p.proconfig, ','), '') as config,
  position('DEFAULT' in upper(pg_get_function_arguments(p.oid))) = 0 as no_defaults
from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  left join pg_roles owner on owner.oid = p.proowner
where n.nspname = 'public'
  and p.proname = 'spend_fan_points'
order by pg_get_function_identity_arguments(p.oid);
-- ----------------------------------------------------------------------------
-- 2. Direct function ACLs
-- ----------------------------------------------------------------------------
-- Owner privileges shown here are raw ACL facts, not application-role grants.
with functions(label, oid) as (
  select 'five_arg',
    to_regprocedure('public.spend_fan_points(uuid, uuid, uuid, text, jsonb)')
  union all
  select 'legacy',
    to_regprocedure('public.spend_fan_points(uuid, uuid, text, jsonb)')
)
select f.label,
  case
    when a.grantee = 0 then 'PUBLIC'
    else coalesce(grantee.rolname::text, 'oid:' || a.grantee::text)
  end as grantee,
  case
    when a.grantor = 0 then 'PUBLIC'
    else coalesce(grantor.rolname::text, 'oid:' || a.grantor::text)
  end as grantor,
  a.privilege_type,
  a.is_grantable,
  p.proacl::text as raw_function_acl
from functions f
  join pg_proc p on p.oid = f.oid
  cross join lateral aclexplode(
    coalesce(p.proacl, acldefault('f', p.proowner))
  ) a
  left join pg_roles grantee on grantee.oid = a.grantee
  left join pg_roles grantor on grantor.oid = a.grantor
order by f.label,
  grantee,
  a.privilege_type;
-- ----------------------------------------------------------------------------
-- 3. Effective EXECUTE privileges
-- ----------------------------------------------------------------------------
with functions(label, oid) as (
  select 'five_arg',
    to_regprocedure('public.spend_fan_points(uuid, uuid, uuid, text, jsonb)')
  union all
  select 'legacy',
    to_regprocedure('public.spend_fan_points(uuid, uuid, text, jsonb)')
),
roles(role_name) as (
  values ('anon'),
    ('authenticated'),
    ('service_role')
)
select f.label,
  r.role_name,
  case
    when f.oid is null then null
    when to_regrole(r.role_name) is null then null
    else has_function_privilege(r.role_name, f.oid, 'EXECUTE')
  end as can_execute
from functions f
  cross join roles r
order by f.label,
  r.role_name;
-- ----------------------------------------------------------------------------
-- 4. Function definition text checks
-- ----------------------------------------------------------------------------
with functions(label, oid) as (
  select 'five_arg',
    to_regprocedure('public.spend_fan_points(uuid, uuid, uuid, text, jsonb)')
  union all
  select 'legacy',
    to_regprocedure('public.spend_fan_points(uuid, uuid, text, jsonb)')
),
definitions as (
  select f.label,
    regexp_replace(
      lower(pg_get_functiondef(p.oid)),
      '[[:space:]]+',
      ' ',
      'g'
    ) as def,
    lower(pg_get_function_arguments(p.oid)) as args
  from functions f
    join pg_proc p on p.oid = f.oid
)
select label,
  def is not null as function_present,
  def ~ 'status in \( *''pending''(::[a-z ]+)? *, *''fulfilled''(::[a-z ]+)? *\)'
    as cooldown_status_filter_correct,
  def like '%if v_cooldown_blocked then%' as cooldown_blocked_check_present,
  def not like '%if not v_cooldown_ok%' as inverted_cooldown_check_absent,
  def like '%v_redeem.cooldown_seconds%'
    and def like '%'' seconds''%' as cooldown_interval_present,
  -- Function-definition text check only; no claim rows or runtime behavior are inspected.
  (
    length(def) - length(replace(def, '''24 hours''', ''))
  ) = 2 * length('''24 hours''') as two_24_hour_windows_present_in_definition,
  def not like '%public.profiles%' as no_profile_liveness_check_added,
  def like '%''claim_id''%' and def like '%''redeem_id''%' and def like '%''title''%'
    and def like '%''type''%' and def like '%''cost''%' and def like '%''config''%'
    and def like '%''input_text''%' and def like '%''input_data''%'
    and def like '%''status''%' and def like '%''new_balance''%' as result_keys_present,
  args like '%p_input_text text default%'
    and args like '%p_input_data jsonb default%' as legacy_defaults_present
from definitions
order by label;
-- ----------------------------------------------------------------------------
-- 5. PASS/INVESTIGATE summary
-- ----------------------------------------------------------------------------
with target_oid as (
  select to_regprocedure(
      'public.spend_fan_points(uuid, uuid, uuid, text, jsonb)'
    ) as oid
),
legacy_oid as (
  select to_regprocedure(
      'public.spend_fan_points(uuid, uuid, text, jsonb)'
    ) as oid
),
target as (
  select p.*,
    owner.rolname as owner_name,
    regexp_replace(
      lower(pg_get_functiondef(p.oid)),
      '[[:space:]]+',
      ' ',
      'g'
    ) as def
  from pg_proc p
    join target_oid t on p.oid = t.oid
    left join pg_roles owner on owner.oid = p.proowner
),
legacy as (
  select p.*,
    regexp_replace(
      lower(pg_get_functiondef(p.oid)),
      '[[:space:]]+',
      ' ',
      'g'
    ) as def
  from pg_proc p
    join legacy_oid l on p.oid = l.oid
),
application_roles(role_name) as (
  values ('anon'),
    ('authenticated'),
    ('service_role')
),
direct_grants(function_label, role_name, has_execute) as (
  select src.function_label,
    r.role_name,
    exists (
      select 1
      from pg_proc p
        cross join lateral aclexplode(
          coalesce(p.proacl, acldefault('f', p.proowner))
        ) a
        left join pg_roles grantee on grantee.oid = a.grantee
      where p.oid = src.oid
        and grantee.rolname = r.role_name
        and a.privilege_type = 'EXECUTE'
    ) as has_execute
  from (
    select 'five_arg' as function_label, oid from target_oid
    union all
    select 'legacy' as function_label, oid from legacy_oid
  ) src
    cross join application_roles r
  where src.oid is not null
),
checks(check_name, observed, expected) as (
  select 'five_arg_function_exists',
    (select count(*)::text from target),
    '1'
  union all
  select 'legacy_function_exists',
    (select count(*)::text from legacy),
    '1'
  union all
  select 'no_unexpected_overloads',
    (
      select count(*)::text
      from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'spend_fan_points'
    ),
    '2'
  union all
  select 'five_arg_identity_arguments',
    coalesce(
      (select pg_get_function_identity_arguments(oid) from target),
      'missing'
    ),
    'uuid, uuid, uuid, text, jsonb'
  union all
  select 'five_arg_argument_names_and_types',
    coalesce((select pg_get_function_arguments(oid) from target), 'missing'),
    'p_creator_id uuid, p_redeem_id uuid, p_subscriber_id uuid, p_input_text text, p_input_data jsonb'
  union all
  select 'five_arg_returns_jsonb',
    coalesce((select pg_get_function_result(oid) from target), 'missing'),
    'jsonb'
  union all
  select 'five_arg_owner_is_postgres',
    coalesce((select owner_name from target), 'missing'),
    'postgres'
  union all
  select 'five_arg_is_security_definer',
    coalesce((select prosecdef::text from target), 'missing'),
    'true'
  union all
  select 'five_arg_has_empty_search_path',
    coalesce(
      (
        select (
          select case
            when count(*) = 0 then null
            else count(*) = 1
              and bool_and(
                replace(
                  replace(btrim(split_part(config.setting, '=', 2)), '"', ''),
                  '''',
                  ''
                ) = ''
              )
          end
          from target t
            cross join lateral unnest(
              coalesce(t.proconfig, '{}'::text[])
            ) as config(setting)
          where split_part(config.setting, '=', 1) = 'search_path'
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'five_arg_has_no_defaults',
    coalesce(
      (
        select (
          position('DEFAULT' in upper(pg_get_function_arguments(oid))) = 0
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'five_arg_service_role_can_execute',
    coalesce(
      (
        select case
          when to_regrole('service_role') is null then 'missing'
          else has_function_privilege('service_role', oid, 'EXECUTE')::text
        end
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'five_arg_anon_cannot_execute',
    coalesce(
      (
        select case
          when to_regrole('anon') is null then 'missing'
          else has_function_privilege('anon', oid, 'EXECUTE')::text
        end
        from target
      ),
      'missing'
    ),
    'false'
  union all
  select 'five_arg_authenticated_cannot_execute',
    coalesce(
      (
        select case
          when to_regrole('authenticated') is null then 'missing'
          else has_function_privilege('authenticated', oid, 'EXECUTE')::text
        end
        from target
      ),
      'missing'
    ),
    'false'
  union all
  select 'five_arg_service_role_has_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'five_arg'
          and role_name = 'service_role'
      ),
      'missing'
    ),
    'true'
  union all
  select 'five_arg_anon_has_no_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'five_arg'
          and role_name = 'anon'
      ),
      'missing'
    ),
    'false'
  union all
  select 'five_arg_authenticated_has_no_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'five_arg'
          and role_name = 'authenticated'
      ),
      'missing'
    ),
    'false'
  union all
  select 'five_arg_public_has_no_direct_execute',
    coalesce(
      (
        select case
          when exists (
            select 1
            from target t
              cross join lateral aclexplode(
                coalesce(t.proacl, acldefault('f', t.proowner))
              ) a
            where a.grantee = 0
              and a.privilege_type = 'EXECUTE'
          ) then 'false'
          else 'true'
        end
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'legacy_public_has_no_direct_execute',
    coalesce(
      (
        select case
          when exists (
            select 1
            from legacy l
              cross join lateral aclexplode(
                coalesce(l.proacl, acldefault('f', l.proowner))
              ) a
            where a.grantee = 0
              and a.privilege_type = 'EXECUTE'
          ) then 'false'
          else 'true'
        end
        from legacy
      ),
      'missing'
    ),
    'true'
  union all
  select 'legacy_service_role_cannot_execute',
    coalesce(
      (
        select case
          when to_regrole('service_role') is null then 'missing'
          else has_function_privilege('service_role', oid, 'EXECUTE')::text
        end
        from legacy
      ),
      'missing'
    ),
    'false'
  union all
  select 'legacy_anon_cannot_execute',
    coalesce(
      (
        select case
          when to_regrole('anon') is null then 'missing'
          else has_function_privilege('anon', oid, 'EXECUTE')::text
        end
        from legacy
      ),
      'missing'
    ),
    'false'
  union all
  select 'legacy_authenticated_cannot_execute',
    coalesce(
      (
        select case
          when to_regrole('authenticated') is null then 'missing'
          else has_function_privilege('authenticated', oid, 'EXECUTE')::text
        end
        from legacy
      ),
      'missing'
    ),
    'false'
  union all
  select 'legacy_service_role_has_no_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'legacy'
          and role_name = 'service_role'
      ),
      'missing'
    ),
    'false'
  union all
  select 'legacy_anon_has_no_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'legacy'
          and role_name = 'anon'
      ),
      'missing'
    ),
    'false'
  union all
  select 'legacy_authenticated_has_no_direct_execute',
    coalesce(
      (
        select has_execute::text
        from direct_grants
        where function_label = 'legacy'
          and role_name = 'authenticated'
      ),
      'missing'
    ),
    'false'
  union all
  select 'cooldown_counts_only_pending_and_fulfilled',
    coalesce(
      (
        select (
          def ~ 'status in \( *''pending''(::[a-z ]+)? *, *''fulfilled''(::[a-z ]+)? *\)'
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'cooldown_uses_blocked_flag',
    coalesce(
      (
        select (def like '%if v_cooldown_blocked then%')::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'inverted_cooldown_check_absent',
    coalesce(
      (
        select (def not like '%if not v_cooldown_ok%')::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'cooldown_interval_preserved',
    coalesce(
      (
        select (
          def like '%v_redeem.cooldown_seconds%'
          and def like '%'' seconds''%'
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  -- Function-definition text check only; no claim rows or runtime behavior are inspected.
  select 'two_24_hour_windows_present_in_function_definition',
    coalesce(
      (
        select (
          (
            length(def) - length(replace(def, '''24 hours''', ''))
          ) = 2 * length('''24 hours''')
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'no_profile_liveness_check_added',
    coalesce((select (def not like '%public.profiles%')::text from target), 'missing'),
    'true'
  union all
  select 'b1_1_error_strings_present',
    coalesce(
      (
        select (
          def like '%redeem not found%'
          and def like '%redeem not active%'
          and def like '%unauthorized creator for redeem%'
          and def like '%subscriber points account does not belong to creator%'
          and def like '%insufficient points%'
          and def like '%on cooldown%'
          and def like '%stream limit reached%'
          and def like '%user stream limit reached%'
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'unmapped_new_error_strings_absent',
    coalesce(
      (
        select (
          not (
            def like '%cannot spend on your own stream%'
            or def like '%inactive redeem%'
            or def like '%creator id mismatch%'
            or def like '%stream is offline%'
            or def like '%not enough points%'
            or def like '%redeem requires text input%'
            or def like '%redeem requires a choice%'
            or def like '%redeem requires a number%'
          )
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'scalar_result_keys_present',
    coalesce(
      (
        select (
          def like '%''claim_id''%'
          and def like '%''redeem_id''%'
          and def like '%''title''%'
          and def like '%''type''%'
          and def like '%''cost''%'
          and def like '%''config''%'
          and def like '%''input_text''%'
          and def like '%''input_data''%'
          and def like '%''status''%'
          and def like '%''new_balance''%'
        )::text
        from target
      ),
      'missing'
    ),
    'true'
  union all
  select 'legacy_defaults_still_present',
    coalesce(
      (
        select (
          lower(pg_get_function_arguments(oid)) like '%p_input_text text default%'
          and lower(pg_get_function_arguments(oid)) like '%p_input_data jsonb default%'
        )::text
        from legacy
      ),
      'missing'
    ),
    'true'
)
select check_name,
  observed,
  expected,
  case
    when observed is not distinct from expected then 'PASS'
    else 'INVESTIGATE'
  end as result
from checks
order by check_name;
-- ----------------------------------------------------------------------------
-- 6. Limitations
-- ----------------------------------------------------------------------------
--   * PASS means the live catalog text and ACLs matched the expected
--     postconditions. It does not execute the RPC or prove application behavior.
--   * INVESTIGATE is the only failure signal here. Resolve missing roles,
--     missing functions, signature drift, privilege drift, or body-text drift
--     before treating the migration as verified live.
--   * This script cannot determine which Supabase project it is connected to,
--     whether the reviewed migration was applied, or whether real spend attempts
--     would succeed. Those require separate owner-controlled review.
--   * Direct-grant checks inspect only PUBLIC, anon, authenticated, and
--     service_role grantees. Owner privileges held by postgres are not counted
--     as application-role grants; effective-privilege checks are reported
--     separately.
--   * The 24-hour window checks are function-definition text checks only; they
--     do not inspect claim rows or verify runtime spend behavior.
-- ============================================================================
ROLLBACK;
