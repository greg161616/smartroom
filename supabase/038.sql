-- Add verified APK metadata while keeping existing release history intact.
begin;

alter table public.app_releases
  add column version_name text,
  add column version_code integer,
  add column runtime_version text,
  add column apk_path text,
  add column apk_size bigint,
  add column sha256 text,
  add column min_sdk_version integer,
  add column is_mandatory boolean not null default false,
  add column is_published boolean not null default false,
  add column created_at timestamptz not null default now();

update public.app_releases
set version_name = app_version,
    version_code = build_number,
    runtime_version = app_version,
    apk_path = storage_path,
    created_at = coalesce(published_at, created_at, now()),
    is_published = false;

alter table public.app_releases
  alter column version_name set not null,
  alter column version_code set not null,
  alter column runtime_version set not null,
  alter column apk_path set not null;

alter table public.app_releases
  add constraint app_releases_version_code_positive check (version_code > 0),
  add constraint app_releases_min_sdk_positive check (min_sdk_version is null or min_sdk_version > 0),
  add constraint app_releases_apk_size_positive check (apk_size is null or apk_size > 0),
  add constraint app_releases_sha256_format check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  add constraint app_releases_verified_before_publish check (
    not is_published
    or (
      apk_size is not null
      and sha256 is not null
      and min_sdk_version is not null
      and published_at is not null
    )
  );

revoke insert, update, delete on public.app_releases from anon, authenticated;
grant select, insert, update on public.app_releases to service_role;

create unique index app_releases_version_code_unique
  on public.app_releases (platform, channel, version_code);

drop policy app_releases_read_production on public.app_releases;
create policy app_releases_read_published_production on public.app_releases
  for select to authenticated
  using (platform = 'android' and channel = 'production' and is_published);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'app_releases'
    ) then
    alter publication supabase_realtime add table public.app_releases;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
