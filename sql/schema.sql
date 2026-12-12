-- VibeCheck database schema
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

-- Create the profile row the moment a user signs up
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

-- The feed is always "newest first", and the profile page is "newest first for one user"
create index if not exists posts_created_at_idx on public.posts (created_at desc);
create index if not exists posts_user_created_idx on public.posts (user_id, created_at desc);

alter table public.posts enable row level security;

drop policy if exists "posts are readable by everyone" on public.posts;
create policy "posts are readable by everyone"
    on public.posts for select
    using (true);

-- The user_id check is what stops someone posting as another user
drop policy if exists "a user can create their own posts" on public.posts;
create policy "a user can create their own posts"
    on public.posts for insert
    with check (auth.uid() = user_id);

drop policy if exists "a user can delete their own posts" on public.posts;
create policy "a user can delete their own posts"
    on public.posts for delete
    using (auth.uid() = user_id);

-- storage: the photos bucket, public to read
insert into storage.buckets (id, name, public)
values ('photos', 'photos', true)
on conflict (id) do update set public = true;

drop policy if exists "photos are readable by everyone" on storage.objects;
create policy "photos are readable by everyone"
    on storage.objects for select
    using (bucket_id = 'photos');

-- Every upload goes to <user id>/<file name>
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

do $$
begin
    alter table public.posts drop constraint if exists posts_user_id_fkey;
    alter table public.posts
        add constraint posts_user_id_fkey
        foreign key (user_id) references public.profiles (id) on delete cascade;
end
$$;

-- Tell the Data API to re-read the schema straight away
notify pgrst, 'reload schema';

-- Multiple photos per post
alter table public.posts
    add column if not exists photos jsonb not null default '[]'::jsonb;

-- Fold any existing single photo into the array, once
do $$
begin
    if exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'posts' and column_name = 'photo_url'
    ) then
        execute 'update public.posts
                    set photos = jsonb_build_array(photo_url)
                  where jsonb_array_length(photos) = 0
                    and photo_url is not null';
    end if;
end
$$;

alter table public.posts drop column if exists photo_url;

-- A post must have at least one picture
alter table public.posts drop constraint if exists posts_photos_count;
alter table public.posts
    add constraint posts_photos_count
    check (jsonb_array_length(photos) between 1 and 10);

notify pgrst, 'reload schema';

-- Any number of posts a day
drop trigger if exists posts_one_per_day on public.posts;
drop function if exists public.one_post_per_day();

-- The profile calendar asks for one user's posts between two dates; the (user_id
alter table public.profiles
    add column if not exists avatar_url text;

notify pgrst, 'reload schema';

-- Likes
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

-- Usernames and bios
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

-- Give every existing profile a username, oldest account first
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

-- Sign up now passes a username as well as a display name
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

-- Follows
create table if not exists public.follows (
    follower_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
    followee_id uuid not null references public.profiles (id) on delete cascade,
    created_at  timestamptz not null default now(),
    primary key (follower_id, followee_id),
    constraint follows_not_self check (follower_id <> followee_id)
);

-- "Who follows me" reads by followee; the primary key covers the other way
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

-- A mood of your own: the words someone typed ("cozy", "gym day")
alter table public.posts add column if not exists mood_label text;

alter table public.posts drop constraint if exists posts_mood_label_length;
alter table public.posts add constraint posts_mood_label_length
    check (mood_label is null or char_length(mood_label) between 1 and 24);

notify pgrst, 'reload schema';

-- Comments: short replies under a post, oldest first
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

-- Replies
alter table public.comments
    add column if not exists parent_id uuid references public.comments (id) on delete cascade;

create index if not exists comments_parent_idx on public.comments (parent_id);

-- Editing a profile: a display name has to say something, and not too much
alter table public.profiles drop constraint if exists profiles_display_name_length;
alter table public.profiles add constraint profiles_display_name_length
    check (char_length(btrim(display_name)) between 1 and 40) not valid;

notify pgrst, 'reload schema';
