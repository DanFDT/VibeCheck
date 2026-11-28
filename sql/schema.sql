-- VibeCheck database schema
--
-- Paste this whole file into the Supabase SQL editor and run it once.
-- Safe to run again: every statement is guarded.
--
-- Supabase manages the auth.users table itself. Everything below hangs off
-- that: profiles holds the display name, posts holds the feed.


-- ---------------------------------------------------------------------
-- profiles: one row per user, created automatically on sign up
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
    id           uuid primary key references auth.users (id) on delete cascade,
    display_name text not null,
    created_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles are readable by everyone" on public.profiles;
create policy "profiles are readable by everyone"
    on public.profiles for select
    using (true);

drop policy if exists "a user can update their own profile" on public.profiles;
create policy "a user can update their own profile"
    on public.profiles for update
    using (auth.uid() = id);


-- Create the profile row the moment a user signs up, so the app never has
-- to deal with a signed-in user that has no display name. The name comes
-- from the sign up form, which passes it through as user metadata.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
    insert into public.profiles (id, display_name)
    values (
        new.id,
        coalesce(
            nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
            split_part(new.email, '@', 1)
        )
    )
    on conflict (id) do nothing;
    return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();


-- ---------------------------------------------------------------------
-- posts: one photo + song + caption
-- ---------------------------------------------------------------------
-- user_id points at profiles, not auth.users. profiles.id is itself the
-- auth user id, so this is the same person either way, but the direct
-- foreign key is what lets the Data API return a post together with its
-- author's display name in one request instead of one lookup per post.
create table if not exists public.posts (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references public.profiles (id) on delete cascade,
    photos     jsonb not null,  -- an array of { url }, one photo per post for now
    caption    text not null default '',
    mood       text not null,
    mood_score real,
    song       jsonb not null,
    created_at timestamptz not null default now()
);

-- The feed is always "newest first", and the profile page is "newest first
-- for one user". These two indexes cover both.
create index if not exists posts_created_at_idx on public.posts (created_at desc);
create index if not exists posts_user_created_idx on public.posts (user_id, created_at desc);

alter table public.posts enable row level security;

drop policy if exists "posts are readable by everyone" on public.posts;
create policy "posts are readable by everyone"
    on public.posts for select
    using (true);

-- The user_id check is what stops someone posting as another user, even
-- though the anon key is public and sits in the client JavaScript.
drop policy if exists "a user can create their own posts" on public.posts;
create policy "a user can create their own posts"
    on public.posts for insert
    with check (auth.uid() = user_id);

drop policy if exists "a user can delete their own posts" on public.posts;
create policy "a user can delete their own posts"
    on public.posts for delete
    using (auth.uid() = user_id);


-- ---------------------------------------------------------------------
-- storage: the photos bucket, public to read
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('photos', 'photos', true)
on conflict (id) do update set public = true;

drop policy if exists "photos are readable by everyone" on storage.objects;
create policy "photos are readable by everyone"
    on storage.objects for select
    using (bucket_id = 'photos');

-- Every upload goes to <user id>/<file name>, and this policy makes the
-- first folder have to match the uploader, so one user cannot write into
-- another user's folder or overwrite their photo.
drop policy if exists "a user can upload to their own folder" on storage.objects;
create policy "a user can upload to their own folder"
    on storage.objects for insert
    with check (
        bucket_id = 'photos'
        and auth.uid()::text = (storage.foldername(name))[1]
    );

drop policy if exists "a user can delete their own photos" on storage.objects;
create policy "a user can delete their own photos"
    on storage.objects for delete
    using (
        bucket_id = 'photos'
        and auth.uid()::text = (storage.foldername(name))[1]
    );


-- ---------------------------------------------------------------------
-- Re-point posts.user_id at profiles if this schema was first run with
-- the foreign key against auth.users. Without this the Data API cannot
-- embed the author, and the feed fails with "Could not find a
-- relationship between 'posts' and 'profiles'".
-- ---------------------------------------------------------------------
do $$
begin
    alter table public.posts drop constraint if exists posts_user_id_fkey;
    alter table public.posts
        add constraint posts_user_id_fkey
        foreign key (user_id) references public.profiles (id) on delete cascade;
end
$$;

-- Tell the Data API to re-read the schema straight away.
notify pgrst, 'reload schema';
