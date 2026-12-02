-- Digital Authority Labs: Paperclip/OpenAI runtime inbox.
-- Additive application-level queue; does not duplicate Paperclip's own data.

create table if not exists public.dal_agent_runs (
  id uuid primary key default gen_random_uuid(),
  paperclip_run_id text not null unique,
  paperclip_agent_id text not null,
  paperclip_task_id text,
  wake_reason text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  output_text text,
  error_code text,
  error_message text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists dal_agent_runs_queue_idx
  on public.dal_agent_runs (status, created_at)
  where status in ('queued', 'failed');

create index if not exists dal_agent_runs_agent_idx
  on public.dal_agent_runs (paperclip_agent_id, created_at desc);

alter table public.dal_agent_runs enable row level security;

-- No anon/authenticated policies are intentionally created.
-- Trusted server-side service-role code and secured automation credentials only.
