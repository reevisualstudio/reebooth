-- Jalankan di Supabase > SQL Editor > New query > Run
create extension if not exists pgcrypto;

-- 1. Pengaturan aplikasi & penyimpanan
create table if not exists settings (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);

-- 1b. Tema & harga per orang (dikelola dari Admin > Token & Harga)
create table if not exists themes (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  price_per_person int not null default 15000 check (price_per_person >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 2. Pengguna Admin & Operator
create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  password_hash text not null,
  role text not null default 'operator' check (role in ('owner', 'operator')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 3. Token pelanggan (1x pakai)
create table if not exists tokens (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  label text,
  tema text not null default 'Classic',
  people_count int not null default 1 check (people_count > 0),
  extra_minutes int not null default 0 check (extra_minutes >= 0),
  base_price int not null default 15000 check (base_price >= 0),
  extra_person_price int not null default 15000 check (extra_person_price >= 0),
  extra_time_price int not null default 5000 check (extra_time_price >= 0),
  price int not null default 15000 check (price >= 0),
  max_uses int not null default 1 check (max_uses > 0),
  used_count int not null default 0 check (used_count >= 0),
  duration_minutes int not null default 10 check (duration_minutes > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 4. Frame 4R (6 kotak kosong: 3 kiri, 3 kanan; max 10 jepretan)
create table if not exists frames (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  tema text not null default 'Classic',
  price int not null default 15000 check (price >= 0),
  image_url text not null,
  storage_path text not null,
  w int not null default 1200 check (w > 0),
  h int not null default 1800 check (h > 0),
  cols int not null default 2 check (cols > 0),
  rows int not null default 3 check (rows > 0),
  pad_top numeric not null default 6,
  pad_side numeric not null default 5,
  pad_bottom numeric not null default 8,
  gap numeric not null default 3,
  shots int not null default 10 check (shots > 0),
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

-- 5. Sesi pelanggan & live monitor
create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  token_id uuid references tokens(id) on delete set null,
  token_code text,
  token_label text,
  customer_name text,
  customer_whatsapp text,
  frame_id uuid references frames(id) on delete set null,
  frame_name text,
  tema text,
  started_at timestamptz not null default now(),
  photo_started_at timestamptz,
  ends_at timestamptz not null,
  finished_at timestamptz,
  status text not null default 'active' check (status in ('active', 'done', 'expired')),
  step text default 'customer_info',
  price int not null default 0,
  drive_folder_id text,
  drive_folder_url text,
  files_uploaded int not null default 0,
  last_seen timestamptz default now()
);

-- 6. Pengeluaran operasional bulanan
create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  item_name text not null,
  unit text not null default 'pcs',
  price int not null default 0 check (price >= 0),
  note text,
  expense_date date not null default current_date,
  created_by text,
  created_at timestamptz not null default now()
);

create index if not exists sessions_started_idx on sessions(started_at desc);
create index if not exists sessions_status_idx on sessions(status);
create index if not exists frames_active_sort_idx on frames(active, sort);
create index if not exists expenses_date_idx on expenses(expense_date desc);

-- Migrasi aman jika sebelumnya sudah pernah menjalankan supabase.sql versi lama
alter table settings add column if not exists updated_at timestamptz not null default now();
alter table tokens add column if not exists tema text not null default 'Classic';
alter table tokens add column if not exists people_count int not null default 1;
alter table tokens add column if not exists extra_minutes int not null default 0;
alter table tokens add column if not exists base_price int not null default 15000;
alter table tokens add column if not exists extra_person_price int not null default 15000;
alter table tokens add column if not exists extra_time_price int not null default 5000;
alter table tokens add column if not exists extra_prints int not null default 0;
alter table tokens add column if not exists extra_print_price int not null default 10000;
alter table sessions add column if not exists people_count int not null default 1;
alter table sessions add column if not exists extra_minutes int not null default 0;
alter table sessions add column if not exists extra_prints int not null default 0;
alter table frames add column if not exists tema text not null default 'Classic';
alter table frames add column if not exists price int not null default 15000;
alter table sessions add column if not exists customer_name text;
alter table sessions add column if not exists customer_whatsapp text;
alter table sessions add column if not exists frame_id uuid references frames(id) on delete set null;
alter table sessions add column if not exists tema text;
alter table sessions add column if not exists photo_started_at timestamptz;

-- Keamanan RLS: hanya server (service_role key) yang boleh akses
alter table settings  enable row level security;
alter table app_users enable row level security;
alter table tokens    enable row level security;
alter table frames    enable row level security;
alter table sessions  enable row level security;
alter table expenses  enable row level security;
alter table themes    enable row level security;

-- Bucket publik untuk frame & wallpaper (BUKAN foto pelanggan)
insert into storage.buckets (id, name, public)
values ('frames', 'frames', true)
on conflict (id) do nothing;

-- Seed pengaturan awal
insert into settings (key, value) values
  ('studio_name', 'REEBOOTH'),
  ('countdown_seconds', '3'),
  ('drive_root_folder_id', ''),
  ('drive_root_folder_url', ''),
  ('wallpaper_url', ''),
  ('addon_time_price', '10000'),   -- tambah waktu 5 menit
  ('addon_print_price', '10000'),  -- tambah cetak frame per lembar
  ('last_keepalive', now()::text)
on conflict (key) do nothing;

-- Tema awal (ubah / tambah lewat panel Admin)
insert into themes (name, price_per_person) values ('Classic', 15000)
on conflict (name) do nothing;

-- RPC atomik untuk validasi & pemakaian token 1x pakai
create or replace function redeem_token(p_code text)
returns table (
  ok boolean,
  error_msg text,
  token_row jsonb
)
language plpgsql
security definer
as $$
declare
  v_tok tokens%rowtype;
begin
  select * into v_tok from tokens where upper(code) = upper(p_code) for update;
  if not found then
    return query select false, 'Token tidak ditemukan', null::jsonb;
    return;
  end if;

  if not v_tok.active or v_tok.used_count >= v_tok.max_uses then
    return query select false, 'Token hangus', null::jsonb;
    return;
  end if;

  update tokens
  set used_count = used_count + 1
  where id = v_tok.id
  returning * into v_tok;

  return query select true, null::text, to_jsonb(v_tok);
end;
$$;

-- RPC atomik untuk menambah jumlah file terupload
create or replace function increment_session_files(p_session_id uuid)
returns int
language sql
security definer
as $$
  update sessions
  set files_uploaded = files_uploaded + 1,
      last_seen = now()
  where id = p_session_id
  returning files_uploaded;
$$;

-- RPC cek penggunaan storage Supabase (Free Plan = 1 GB = 1073741824 bytes)
create or replace function get_storage_usage()
returns jsonb
language sql
security definer
as $$
  select jsonb_build_object(
    'used_bytes', coalesce(sum((metadata->>'size')::bigint), 0),
    'file_count', count(*),
    'quota_bytes', 1073741824
  )
  from storage.objects;
$$;
