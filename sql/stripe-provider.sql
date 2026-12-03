-- Lets public.subscriptions store Stripe rows (provider = 'stripe').
--
-- If the table has a CHECK constraint limiting provider to 'iyzico'/'paddle',
-- this replaces it with one that also allows 'stripe'. If there is no such
-- constraint, it only adds the new one. Safe to run more than once.
--
-- Run once in Supabase > SQL Editor.

do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public'
      and rel.relname = 'subscriptions'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%provider%'
  loop
    execute format('alter table public.subscriptions drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.subscriptions
  add constraint subscriptions_provider_check
  check (provider in ('iyzico', 'paddle', 'stripe'));
