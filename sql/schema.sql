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
    photos     jsonb not null default '[]'::jsonb,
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


-- ---------------------------------------------------------------------
-- Multiple photos per post.
--
-- photos is an ordered JSON array of public storage URLs. The old single
-- photo_url column is folded into it and dropped, so a post is one row
-- whether it carries one picture or five.
-- ---------------------------------------------------------------------
alter table public.posts
    add column if not exists photos jsonb not null default '[]'::jsonb;

-- Fold any existing single photo into the array, once.
update public.posts
   set photos = jsonb_build_array(photo_url)
 where jsonb_array_length(photos) = 0
   and photo_url is not null;

alter table public.posts drop column if exists photo_url;

-- A post must have at least one picture, and the cap stops one post
-- filling the storage bucket.
alter table public.posts drop constraint if exists posts_photos_count;
alter table public.posts
    add constraint posts_photos_count
    check (jsonb_array_length(photos) between 1 and 10);

notify pgrst, 'reload schema';


-- ---------------------------------------------------------------------
-- Any number of posts a day.
--
-- An earlier version allowed one post per person per day, enforced by a
-- trigger. Posting is open again, and a day on the profile calendar holds
-- every post from that day. These two lines remove the old rule from a
-- database that already has it, and do nothing on one that never did.
-- ---------------------------------------------------------------------
drop trigger if exists posts_one_per_day on public.posts;
drop function if exists public.one_post_per_day();

-- The profile calendar asks for one user's posts between two dates; the
-- (user_id, created_at desc) index above already covers that range.


-- ---------------------------------------------------------------------
-- Profile pictures.
--
-- The picture itself goes in the photos bucket, inside the user's own
-- folder, which the storage policies above already allow. This column
-- only remembers where it is. The update policy on profiles already
-- limits a user to their own row.
-- ---------------------------------------------------------------------
alter table public.profiles
    add column if not exists avatar_url text;

notify pgrst, 'reload schema';


-- ---------------------------------------------------------------------
-- Likes.
--
-- One row per person per liked post. The primary key is the pair, so a
-- second like of the same post is refused by the database itself, and
-- unliking is deleting that one row. Counts are not stored anywhere: the
-- page fetches the rows for the posts on screen and counts them, which is
-- plenty at this size and can never drift out of step.
--
-- Anyone can read likes, the same as posts. Only the person signed in can
-- add or remove their own; user_id fills itself in from the session.
-- ---------------------------------------------------------------------
create table if not exists public.likes (
    post_id    uuid not null references public.posts (id) on delete cascade,
    user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (post_id, user_id)
);

alter table public.likes enable row level security;

drop policy if exists "likes are readable by everyone" on public.likes;
create policy "likes are readable by everyone"
    on public.likes for select
    using (true);

drop policy if exists "you can like as yourself" on public.likes;
create policy "you can like as yourself"
    on public.likes for insert to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "you can remove your own like" on public.likes;
create policy "you can remove your own like"
    on public.likes for delete to authenticated
    using (auth.uid() = user_id);

notify pgrst, 'reload schema';


-- ---------------------------------------------------------------------
-- Usernames and bios.
--
-- display_name is what people see and does not have to be unique: two
-- people can both be "Dan". username is the unique @handle that search
-- and links use. Lowercase letters, digits and underscores, 3 to 20
-- characters, so it is safe in a URL and cannot be confused by case.
--
-- free_username() turns any text into a username nobody has yet, by
-- cleaning it up and adding a number if it is taken. Existing profiles
-- get one made from their display name; new ones get the name chosen at
-- sign up, or the same fallback.
-- ---------------------------------------------------------------------
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists bio text not null default '';

create or replace function public.free_username(wanted text, for_id uuid)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
    base      text;
    candidate text;
    n         int := 1;
begin
    base := left(regexp_replace(lower(coalesce(wanted, '')), '[^a-z0-9_]+', '', 'g'), 20);
    if length(base) < 3 then
        base := 'user' || left(replace(for_id::text, '-', ''), 6);
    end if;
    candidate := base;
    while exists (select 1 from public.profiles where username = candidate and id <> for_id) loop
        n := n + 1;
        candidate := left(base, 20 - length(n::text)) || n::text;
    end loop;
    return candidate;
end;
$$;

-- Give every existing profile a username, oldest account first.
do $$
declare
    r record;
begin
    for r in select id, display_name from public.profiles where username is null order by created_at loop
        update public.profiles
           set username = public.free_username(r.display_name, r.id)
         where id = r.id;
    end loop;
end
$$;

alter table public.profiles alter column username set not null;
create unique index if not exists profiles_username_key on public.profiles (username);

alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles
    add constraint profiles_username_format
    check (username ~ '^[a-z0-9_]{3,20}$');

alter table public.profiles drop constraint if exists profiles_bio_length;
alter table public.profiles
    add constraint profiles_bio_length
    check (char_length(bio) <= 150);

-- Sign up now passes a username as well as a display name.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
    name text := coalesce(
        nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
        split_part(new.email, '@', 1)
    );
begin
    insert into public.profiles (id, display_name, username)
    values (
        new.id,
        name,
        public.free_username(coalesce(new.raw_user_meta_data ->> 'username', name), new.id)
    )
    on conflict (id) do nothing;
    return new;
end;
$$;


-- ---------------------------------------------------------------------
-- Follows.
--
-- One row per "A follows B". One way, no approval, like Instagram: the
-- primary key is the pair, so following twice is refused by the database,
-- and unfollowing is deleting that row. Nobody can follow themselves.
--
-- Anyone can read who follows whom (follower counts are public). Only
-- the person signed in can add or remove their own follows; follower_id
-- fills itself in from the session.
-- ---------------------------------------------------------------------
create table if not exists public.follows (
    follower_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
    followee_id uuid not null references public.profiles (id) on delete cascade,
    created_at  timestamptz not null default now(),
    primary key (follower_id, followee_id),
    constraint follows_not_self check (follower_id <> followee_id)
);

-- "Who follows me" reads by followee; the primary key covers the other way.
create index if not exists follows_followee_idx on public.follows (followee_id);

alter table public.follows enable row level security;

drop policy if exists "follows are readable by everyone" on public.follows;
create policy "follows are readable by everyone"
    on public.follows for select
    using (true);

drop policy if exists "you can follow as yourself" on public.follows;
create policy "you can follow as yourself"
    on public.follows for insert to authenticated
    with check (auth.uid() = follower_id);

drop policy if exists "you can unfollow as yourself" on public.follows;
create policy "you can unfollow as yourself"
    on public.follows for delete to authenticated
    using (auth.uid() = follower_id);

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- A mood of your own: the words someone typed ("cozy", "gym day"). The
-- post still keeps one of the seven moods in `mood`, for its colour, its
-- songs and today's vibe; this is only what the post shows. Optional.
-- ---------------------------------------------------------------------
alter table public.posts add column if not exists mood_label text;

alter table public.posts drop constraint if exists posts_mood_label_length;
alter table public.posts add constraint posts_mood_label_length
    check (mood_label is null or char_length(mood_label) between 1 and 24);

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- Comments: short replies under a post, oldest first.
--
-- Anyone can read them, the same as posts. You can only write as
-- yourself (user_id fills itself in from the session). A comment can be
-- deleted by whoever wrote it, and by the owner of the post it is on, so
-- you can keep your own posts clean. Deleting a post takes its comments
-- with it.
-- ---------------------------------------------------------------------
create table if not exists public.comments (
    id         uuid primary key default gen_random_uuid(),
    post_id    uuid not null references public.posts (id) on delete cascade,
    user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
    body       text not null,
    created_at timestamptz not null default now(),
    constraint comments_body_length check (char_length(btrim(body)) between 1 and 300)
);

create index if not exists comments_post_idx on public.comments (post_id, created_at);

alter table public.comments enable row level security;

drop policy if exists "comments are readable by everyone" on public.comments;
create policy "comments are readable by everyone"
    on public.comments for select
    using (true);

drop policy if exists "you can comment as yourself" on public.comments;
create policy "you can comment as yourself"
    on public.comments for insert to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "you can delete your comments and comments on your posts" on public.comments;
create policy "you can delete your comments and comments on your posts"
    on public.comments for delete to authenticated
    using (
        auth.uid() = user_id
        or auth.uid() = (select p.user_id from public.posts p where p.id = post_id)
    );

-- Replies. A reply is a comment with a parent: the comment it answers.
-- Threads are one level deep, the way most apps show them: replying to
-- a reply joins the same thread (the app points parent_id at the top
-- comment). Deleting a comment takes its replies with it.
alter table public.comments
    add column if not exists parent_id uuid references public.comments (id) on delete cascade;

create index if not exists comments_parent_idx on public.comments (parent_id);

-- Editing a profile: a display name has to say something, and not too
-- much. "not valid" checks new and changed rows only, so an older name
-- that breaks the rule does not stop this script.
alter table public.profiles drop constraint if exists profiles_display_name_length;
alter table public.profiles add constraint profiles_display_name_length
    check (char_length(btrim(display_name)) between 1 and 40) not valid;

notify pgrst, 'reload schema';
