begin;
create table public.bd_tenants (
 subscription text primary key, customer text not null, email text not null,
 address text unique not null, plan text not null check (plan in ('pro','partner','pause')),
 active boolean not null, event_at bigint not null default 0, paid bigint not null default 0,
 flagged bigint not null default 0, version bigint not null default 0,
 ledger jsonb not null default '[]', credits jsonb not null default '[]'
);
create table public.bd_events(id text primary key, subscription text not null, created_at timestamptz default now());
create table public.bd_links(digest text primary key, subscription text references bd_tenants, expires timestamptz not null, used boolean default false);
create table public.bd_quota(fingerprint text primary key, pages integer not null check (pages between 1 and 4));
create table public.bd_alerts(id text primary key, subscription text references bd_tenants, body text, sent boolean default false, created_at timestamptz default now());

create function public.bd_reserve(fp text, n integer, network text default null) returns boolean language plpgsql set search_path=public as $$
begin
 if n<1 or n>4 then return false; end if;
 insert into bd_quota values(fp,n) on conflict(fingerprint) do update set pages=bd_quota.pages+n where bd_quota.pages+n<=4;
 if not found then return false; end if;
 if network is not null then
   insert into bd_quota values(network,n) on conflict(fingerprint) do update set pages=bd_quota.pages+n where bd_quota.pages+n<=4;
   if not found then raise exception 'quota' using errcode='P0001'; end if;
 end if;
 return true;
exception when raise_exception then return false;
end $$;

create function public.bd_event(eid text, sub text, cust text, recipient text, inbox text, tier text, enabled boolean, ts bigint, payment bigint)
returns jsonb language plpgsql set search_path=public as $$
declare t bd_tenants;
begin
 insert into bd_events(id,subscription) values(eid,sub) on conflict do nothing;
 if found then
 insert into bd_tenants(subscription,customer,email,address,plan,active,event_at,paid)
 values(sub,cust,recipient,inbox,tier,enabled,ts,payment)
 on conflict(subscription) do update set
 paid=bd_tenants.paid+payment,
 active=case when ts>bd_tenants.event_at or (ts=bd_tenants.event_at and not enabled) then enabled else bd_tenants.active end,
 plan=case when ts>=bd_tenants.event_at then tier else bd_tenants.plan end,
 event_at=greatest(ts,bd_tenants.event_at);
 end if;
 select * into strict t from bd_tenants where subscription=sub;
 return to_jsonb(t)-'ledger'-'credits';
end $$;

create function public.bd_redeem(code text) returns text language sql set search_path=public as $$
 update bd_links set used=true where digest=code and expires>now() and not used returning subscription;
$$;
create function public.bd_commit(sub text, expected bigint, delivery text, documents jsonb, unspent jsonb, delta bigint, notice text)
returns boolean language plpgsql set search_path=public as $$
begin
 update bd_tenants set ledger=documents, credits=unspent, flagged=flagged+delta,version=version+1
 where subscription=sub and version=expected and active and plan<>'pause';
 if not found then return false; end if;
 insert into bd_alerts(id,subscription,body) values(delivery,sub,notice);
 return true;
end $$;

do $$
declare t text;
begin
 foreach t in array array['bd_tenants','bd_events','bd_links','bd_quota','bd_alerts'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on table public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on table public.%I to service_role',t);
 end loop;
 foreach t in array array['bd_reserve','bd_event','bd_redeem','bd_commit'] loop
 execute format('revoke execute on function public.%I from public,anon,authenticated',t);
 execute format('grant execute on function public.%I to service_role',t);
 end loop;
end $$;
commit;
