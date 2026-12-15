-- Banco exclusivo do Retiro de Carnaval 2027.
create extension if not exists pgcrypto;
create table if not exists public.lodging_options (
  id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null,
  description text not null default '', icon text not null default '⌂',
  billing_model text not null check (billing_model in ('per_person','per_unit','family_unit')),
  unit_price numeric(10,2) not null default 0 check (unit_price >= 0),
  extra_person_price numeric(10,2) not null default 0 check (extra_person_price >= 0),
  billing_description text not null default '', capacity integer,
  active boolean not null default true, sort_order integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.registrations (
  id uuid primary key default gen_random_uuid(), responsible_name text not null, whatsapp text not null, email text not null,
  lodging_option_id uuid not null references public.lodging_options(id),
  quantity integer not null default 1 check (quantity between 1 and 20),
  extra_people integer not null default 0 check (extra_people between 0 and 19),
  total_amount numeric(10,2) not null check (total_amount > 0),
  payment_status text not null default 'pending' check (payment_status in ('pending','approved','rejected','cancelled','refunded')),
  mercadopago_preference_id text, mercadopago_payment_id text, paid_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.payment_events (
  id uuid primary key default gen_random_uuid(), registration_id uuid references public.registrations(id),
  provider text not null default 'mercadopago', provider_event_id text, event_type text,
  payload jsonb not null default '{}'::jsonb, received_at timestamptz not null default now()
);
create index if not exists registrations_status_idx on public.registrations(payment_status);
create index if not exists registrations_created_idx on public.registrations(created_at desc);
create index if not exists payment_events_registration_idx on public.payment_events(registration_id);
create index if not exists registrations_lodging_option_idx on public.registrations(lodging_option_id);
alter table public.lodging_options enable row level security;
alter table public.registrations enable row level security;
alter table public.payment_events enable row level security;
-- Não criar políticas públicas. O Worker usa chave secreta apenas no servidor.
-- Preços e lotações permanecem sem definição até serem informados.
insert into public.lodging_options(slug,name,description,icon,billing_model,unit_price,extra_person_price,billing_description,capacity,sort_order) values
('barracas','Barracas','Espaço para montagem de barraca. Valor por pessoa.','⛺','per_person',0,0,'Preço por pessoa; valor a definir.',null,1),
('alojamento-feminino','Alojamento Feminino','Alojamento coletivo feminino. Valor por pessoa.','✿','per_person',0,0,'Preço por pessoa; valor a definir.',null,2),
('alojamento-masculino','Alojamento Masculino','Alojamento coletivo masculino. Valor por pessoa.','⌂','per_person',0,0,'Preço por pessoa; valor a definir.',null,3),
('alojamento-familiar','Alojamento Familiar','Valor base por acomodação, com cobrança adicional por pessoa extra.','♡','family_unit',0,0,'Valor da acomodação + valor por pessoa adicional; valores a definir.',null,4)
on conflict(slug) do nothing;