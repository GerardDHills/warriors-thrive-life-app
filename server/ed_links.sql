-- Live ER link storage. Paste into the Supabase SQL editor (works on any Postgres 14+ behind PostgREST).
-- The table holds only encrypted text. The key is in the patient's link and never reaches this server.

create table if not exists public.ed_links (
  id         text primary key check (id ~ '^[A-Za-z0-9_-]{22}$'),
  owner_hash bytea not null,
  body       text check (length(body) <= 65536),
  created_at timestamptz not null default now(),
  saved_at   timestamptz not null default now(),
  off_at     timestamptz
);
create table if not exists public.ed_link_opens (
  link_id   text not null references public.ed_links(id) on delete cascade,
  opened_at timestamptz not null default now()
);
create index if not exists ed_link_opens_link on public.ed_link_opens (link_id, opened_at desc);

-- No direct table access for anyone: every read and write goes through the functions below.
alter table public.ed_links enable row level security;
alter table public.ed_link_opens enable row level security;
revoke all on public.ed_links, public.ed_link_opens from public, anon, authenticated;

-- Create or update a link. Only the phone holding the secret token can change it.
create or replace function public.ed_link_save(p_id text, p_token text, p_body text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_saved timestamptz;
begin
  if p_token is null or length(p_token) < 43 or p_body is null then raise exception 'refused'; end if;
  insert into public.ed_links as l (id, owner_hash, body)
  values (p_id, sha256(convert_to(p_token, 'UTF8')), p_body)
  on conflict (id) do update set body = excluded.body, saved_at = now()
    where l.owner_hash = excluded.owner_hash and l.off_at is null
  returning l.saved_at into v_saved;
  if v_saved is null then raise exception 'refused'; end if;
  return json_build_object('saved_at', v_saved);
end $$;

-- Read a link. p_first is true once per page view, so background refreshes don't inflate the count.
create or replace function public.ed_link_read(p_id text, p_first boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare r public.ed_links;
begin
  select * into r from public.ed_links where id = p_id;
  if not found then return json_build_object('state', 'missing'); end if;
  if r.off_at is not null then return json_build_object('state', 'off'); end if;
  if p_first then insert into public.ed_link_opens (link_id) values (p_id); end if;
  return json_build_object('state', 'on', 'body', r.body, 'saved_at', r.saved_at);
end $$;

-- How many times the link was opened, for the patient.
create or replace function public.ed_link_status(p_id text, p_token text) returns json
language sql security definer set search_path = '' as $$
  select json_build_object('opens', count(o.opened_at), 'last_open', max(o.opened_at))
  from public.ed_links l left join public.ed_link_opens o on o.link_id = l.id
  where l.id = p_id and l.owner_hash = sha256(convert_to(p_token, 'UTF8'))
  group by l.id;
$$;

-- Turn a link off for good. The encrypted copy is erased; the id stays blocked so a lost card
-- can never be made to show something new.
create or replace function public.ed_link_off(p_id text, p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.ed_links set body = null, off_at = coalesce(off_at, now())
  where id = p_id and owner_hash = sha256(convert_to(p_token, 'UTF8'));
  return true;
end $$;

revoke all on function public.ed_link_save(text, text, text), public.ed_link_read(text, boolean),
  public.ed_link_status(text, text), public.ed_link_off(text, text) from public;
grant execute on function public.ed_link_save(text, text, text), public.ed_link_read(text, boolean),
  public.ed_link_status(text, text), public.ed_link_off(text, text) to anon;
