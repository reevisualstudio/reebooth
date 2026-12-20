-- Jalankan di Supabase > SQL Editor > New query > Run

create extension if not exists pgcrypto;

create table if not exists settings (
  key text primary key,
  value text
);

create table if not exists tokens (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  label text,
  max_uses int not null default 1,        -- jumlah pelanggan yang boleh pakai token ini
  used_count int not null default 0,
  duration_minutes int not null default 10, -- durasi sesi
  price int not null default 0,            -- harga per pelanggan (Rp)
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists frames (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  image_url text not null,
  storage_path text not null,
  w int not null,
  h int not null,
  cols int not null default 1,
  rows int not null default 1,
  pad_top numeric not null default 5,
  pad_side numeric not null default 5,
  pad_bottom numeric not null default 5,
  gap numeric not null default 2,
  shots int not null default 6,            -- jumlah jepretan yang diambil pelanggan
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  token_id uuid references tokens(id) on delete set null,
  token_code text,
  token_label text,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  finished_at timestamptz,
  status text not null default 'active',   -- active | done | expired
  step text default 'frame',
  frame_name text,
  price int not null default 0,
  drive_folder_id text,
  drive_folder_url text,
  files_uploaded int not null default 0,
  last_seen timestamptz default now()
);

create index if not exists sessions_started_idx on sessions(started_at desc);
create index if not exists sessions_status_idx on sessions(status);

-- Keamanan: semua tabel dikunci. Hanya server (service key) yang boleh akses.
alter table settings enable row level security;
alter table tokens   enable row level security;
alter table frames   enable row level security;
alter table sessions enable row level security;

-- Bucket publik kecil untuk gambar frame (hanya frame, BUKAN foto pelanggan)
insert into storage.buckets (id, name, public)
values ('frames', 'frames', true)
on conflict (id) do nothing;
