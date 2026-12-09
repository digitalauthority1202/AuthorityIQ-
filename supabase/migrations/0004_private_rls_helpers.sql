-- Keep SECURITY DEFINER helpers outside the exposed Data API schema.
-- Policies call these functions internally; authenticated users cannot reach
-- them through /rest/v1/rpc because the private schema is not exposed.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

create or replace function private.is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members as m
    where m.organization_id = p_org_id
      and m.user_id = (select auth.uid())
  );
$$;

create or replace function private.workspace_org_id(p_workspace_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.organization_id
  from public.workspaces as w
  where w.id = p_workspace_id;
$$;

create or replace function private.can_write_workspace(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspaces as w
    join public.organization_members as m
      on m.organization_id = w.organization_id
    where w.id = p_workspace_id
      and m.user_id = (select auth.uid())
      and m.role in ('owner', 'admin', 'member')
  );
$$;

revoke all on function private.is_org_member(uuid) from public, anon;
revoke all on function private.workspace_org_id(uuid) from public, anon;
revoke all on function private.can_write_workspace(uuid) from public, anon;
grant execute on function private.is_org_member(uuid) to authenticated, service_role;
grant execute on function private.workspace_org_id(uuid) to authenticated, service_role;
grant execute on function private.can_write_workspace(uuid) to authenticated, service_role;

-- Organization and workspace authorization policies.
alter policy org_member_select on public.organizations
  using (private.is_org_member(id));

alter policy org_member_select on public.organization_members
  using (user_id = (select auth.uid()) or private.is_org_member(organization_id));

alter policy workspace_member_all on public.workspaces
  using (private.is_org_member(organization_id))
  with check (private.is_org_member(organization_id));

alter policy brand_member_all on public.brands
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy competitor_member_all on public.competitors
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy prompt_set_member_all on public.prompt_sets
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy prompt_member_all on public.prompts
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy provider_member_all on public.ai_providers
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy run_member_all on public.prompt_runs
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy response_member_all on public.ai_responses
  using (private.is_org_member(private.workspace_org_id(
    (select r.workspace_id from public.prompt_runs as r where r.id = ai_responses.prompt_run_id)
  )))
  with check (private.is_org_member(private.workspace_org_id(
    (select r.workspace_id from public.prompt_runs as r where r.id = ai_responses.prompt_run_id)
  )));

alter policy opportunity_member_all on public.opportunities
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy score_member_all on public.authority_scores
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy report_member_all on public.reports
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy entity_member_all on public.entities
  using (private.is_org_member(private.workspace_org_id(workspace_id)))
  with check (private.is_org_member(private.workspace_org_id(workspace_id)));

alter policy audit_member_select on public.audit_events
  using (private.is_org_member(organization_id));

-- Prospecting policies from migration 0003.
alter policy prospects_member_access on public.prospects
  using (private.can_write_workspace(workspace_id))
  with check (private.can_write_workspace(workspace_id));

alter policy prospect_sources_member_access on public.prospect_sources
  using (exists (
    select 1 from public.prospects as p
    where p.id = prospect_sources.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ))
  with check (exists (
    select 1 from public.prospects as p
    where p.id = prospect_sources.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ));

alter policy prospect_signals_member_access on public.prospect_signals
  using (exists (
    select 1 from public.prospects as p
    where p.id = prospect_signals.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ))
  with check (exists (
    select 1 from public.prospects as p
    where p.id = prospect_signals.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ));

alter policy prospect_audits_member_access on public.prospect_audits
  using (exists (
    select 1 from public.prospects as p
    where p.id = prospect_audits.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ))
  with check (exists (
    select 1 from public.prospects as p
    where p.id = prospect_audits.prospect_id
      and private.can_write_workspace(p.workspace_id)
  ));

-- Remove the old public RPC surface after every policy has been moved.
drop function if exists public.is_org_member(uuid);
drop function if exists public.workspace_org_id(uuid);
drop function if exists public.can_write_workspace(uuid);
