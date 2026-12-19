-- Spatial UDP Tracker — Supabase Cloud Sync Schema
-- Run this in your Supabase SQL Editor (or via the Supabase Antigravity plugin)

create table if not exists public.sites (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  origin_lat double precision not null,
  origin_lon double precision not null,
  origin_alt double precision not null default 0,
  floor_height_m double precision not null default 3.6,
  floors integer not null default 4,
  model_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.telemetry_sessions (
  id uuid primary key default gen_random_uuid(),
  site_id uuid references public.sites(id) on delete set null,
  title text not null,
  unreal_target text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table if not exists public.track_points (
  id bigint generated always as identity primary key,
  session_id uuid references public.telemetry_sessions(id) on delete cascade,
  target_id text not null,
  callsign text not null,
  lat double precision not null,
  lon double precision not null,
  alt double precision not null default 0,
  rel_alt double precision not null default 0,
  x_m double precision not null default 0,
  y_m double precision not null default 0,
  z_m double precision not null default 0,
  floor integer not null default 1,
  heading double precision not null default 0,
  speed double precision not null default 0,
  source text not null default 'udp',
  recorded_at timestamptz not null default now()
);

create index if not exists idx_track_points_session_time
  on public.track_points (session_id, recorded_at desc);

create index if not exists idx_track_points_target
  on public.track_points (target_id, recorded_at desc);

-- Enable Row Level Security (update policies for production auth)
alter table public.sites enable row level security;
alter table public.telemetry_sessions enable row level security;
alter table public.track_points enable row level security;

-- Development policies (open for authenticated or anon testing — tighten before production!)
create policy "Allow read/write sites" on public.sites
  for all using (true) with check (true);

create policy "Allow read/write sessions" on public.telemetry_sessions
  for all using (true) with check (true);

create policy "Allow read/write track_points" on public.track_points
  for all using (true) with check (true);

-- Enable Supabase Realtime on track_points for cloud-synced multi-viewer sessions
alter publication supabase_realtime add table public.track_points;

-- ============================================================================
-- GPS Profiles & Owner-Only Photo/Video Media Storage
-- ============================================================================

create table if not exists public.gps_profiles (
  target_id text primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  callsign text not null,
  bio text not null default '',
  avatar_url text,
  last_lat double precision,
  last_lon double precision,
  last_alt double precision,
  last_floor integer,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_gps_profiles_owner
  on public.gps_profiles (owner_user_id);

grant select on public.gps_profiles to anon, authenticated;
grant insert, update, delete on public.gps_profiles to authenticated;

alter table public.gps_profiles enable row level security;

create policy "Anyone can view GPS profiles"
  on public.gps_profiles for select to anon, authenticated using (true);

create policy "Owners can create their own GPS profile"
  on public.gps_profiles for insert to authenticated
  with check ((select auth.uid()) = owner_user_id);

create policy "Owners can update their own GPS profile"
  on public.gps_profiles for update to authenticated
  using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);

create policy "Owners can delete their own GPS profile"
  on public.gps_profiles for delete to authenticated
  using ((select auth.uid()) = owner_user_id);

create table if not exists public.profile_media (
  id uuid primary key default gen_random_uuid(),
  target_id text not null references public.gps_profiles(target_id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  media_type text not null check (media_type in ('photo', 'video')),
  storage_path text not null,
  public_url text not null,
  caption text not null default '',
  mime_type text,
  file_size_bytes bigint,
  captured_lat double precision,
  captured_lon double precision,
  captured_alt double precision,
  captured_floor integer,
  created_at timestamptz not null default now()
);

create index if not exists idx_profile_media_target_time
  on public.profile_media (target_id, created_at desc);

create index if not exists idx_profile_media_owner
  on public.profile_media (owner_user_id);

grant select on public.profile_media to anon, authenticated;
grant insert, update, delete on public.profile_media to authenticated;

alter table public.profile_media enable row level security;

create policy "Anyone can view GPS profile media"
  on public.profile_media for select to anon, authenticated using (true);

create policy "Profile owners can upload media to their own GPS profile"
  on public.profile_media for insert to authenticated
  with check (
    (select auth.uid()) = owner_user_id
    and exists (
      select 1 from public.gps_profiles p
      where p.target_id = profile_media.target_id
        and p.owner_user_id = (select auth.uid())
    )
  );

create policy "Profile owners can update their own media"
  on public.profile_media for update to authenticated
  using ((select auth.uid()) = owner_user_id)
  with check ((select auth.uid()) = owner_user_id);

create policy "Profile owners can delete their own media"
  on public.profile_media for delete to authenticated
  using ((select auth.uid()) = owner_user_id);

alter publication supabase_realtime add table public.gps_profiles;
alter publication supabase_realtime add table public.profile_media;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-media',
  'profile-media',
  true,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
    'video/mp4',
    'video/quicktime',
    'video/webm'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Public can view profile media files"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'profile-media');

create policy "Owners can upload to their own profile media folder"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Owners can update their own profile media files"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Owners can delete their own profile media files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'profile-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
