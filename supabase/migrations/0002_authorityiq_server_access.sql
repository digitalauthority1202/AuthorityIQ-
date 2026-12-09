-- AuthorityIQ server-side access boundaries and workspace write helper.
-- Application API routes use the server-only service_role after validating Supabase Auth
-- and workspace membership. Browser clients must not query application tables directly.

create or replace function public.can_write_workspace(p_workspace_id uuid)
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

-- Security-definer helpers are callable only by authenticated users and the
-- trusted server role, not by the public/anonymous role.
revoke all on function public.is_org_member(uuid) from public, anon;
revoke all on function public.workspace_org_id(uuid) from public, anon;
revoke all on function public.can_write_workspace(uuid) from public, anon;

grant execute on function public.is_org_member(uuid) to authenticated, service_role;
grant execute on function public.workspace_org_id(uuid) to authenticated, service_role;
grant execute on function public.can_write_workspace(uuid) to authenticated, service_role;

-- The browser app uses Auth for sign-in but makes application-data requests
-- through authenticated server routes. Keep table access server-side for now.
revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

grant usage on schema public to authenticated, service_role;
grant all privileges on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Prevent future application objects created by postgres from being exposed
-- automatically to anonymous or authenticated Data API roles.
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;

alter default privileges for role postgres in schema public
  grant all on tables to service_role;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;
