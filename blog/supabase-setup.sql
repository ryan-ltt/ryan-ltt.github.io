-- Blog comments + thumbs up/down.
-- Run once in the Supabase SQL editor (project nzqistdhfkxvfjpkkhfl).

-- ---------- comments ----------
create table if not exists public.blog_comments (
    id          bigint generated always as identity primary key,
    post_slug   text        not null check (char_length(post_slug) between 1 and 100),
    name        text        not null check (char_length(btrim(name)) between 1 and 50),
    body        text        not null check (char_length(btrim(body)) between 1 and 2000),
    created_at  timestamptz not null default now()
);
create index if not exists blog_comments_post_idx on public.blog_comments (post_slug, created_at);

alter table public.blog_comments enable row level security;

drop policy if exists "anyone can read comments" on public.blog_comments;
create policy "anyone can read comments" on public.blog_comments
    for select to anon, authenticated using (true);

drop policy if exists "anyone can add comments" on public.blog_comments;
create policy "anyone can add comments" on public.blog_comments
    for insert to anon, authenticated with check (true);

-- No update/delete policies: visitors can't edit or remove comments.
-- Moderate from the Supabase dashboard (table editor) instead.

revoke all on public.blog_comments from anon, authenticated;
grant select (id, post_slug, name, body, created_at) on public.blog_comments to anon, authenticated;
grant insert (post_slug, name, body) on public.blog_comments to anon, authenticated;

-- ---------- votes ----------
-- One row per (post, browser). voter_id is a random UUID kept in localStorage.
create table if not exists public.blog_votes (
    post_slug   text        not null check (char_length(post_slug) between 1 and 100),
    voter_id    uuid        not null,
    vote        smallint    not null check (vote in (-1, 1)),
    updated_at  timestamptz not null default now(),
    primary key (post_slug, voter_id)
);

alter table public.blog_votes enable row level security;
-- No policies and no grants: the table is only reachable through the functions below,
-- so visitors can't read other people's voter IDs or write arbitrary rows.
revoke all on public.blog_votes from anon, authenticated;

create or replace function public.blog_vote_counts(p_slug text, p_voter uuid default null)
returns table (up bigint, down bigint, mine smallint)
language sql stable security definer set search_path = public as $$
    select
        count(*) filter (where vote = 1),
        count(*) filter (where vote = -1),
        (select vote from blog_votes where post_slug = p_slug and voter_id = p_voter)
    from blog_votes where post_slug = p_slug;
$$;

-- p_vote: 1 = up, -1 = down, 0 = clear my vote
create or replace function public.blog_cast_vote(p_slug text, p_voter uuid, p_vote smallint)
returns table (up bigint, down bigint, mine smallint)
language plpgsql security definer set search_path = public as $$
begin
    if p_vote = 0 then
        delete from blog_votes where post_slug = p_slug and voter_id = p_voter;
    elsif p_vote in (-1, 1) then
        insert into blog_votes (post_slug, voter_id, vote) values (p_slug, p_voter, p_vote)
        on conflict (post_slug, voter_id) do update set vote = excluded.vote, updated_at = now();
    else
        raise exception 'invalid vote';
    end if;
    return query select * from blog_vote_counts(p_slug, p_voter);
end;
$$;

revoke all on function public.blog_vote_counts(text, uuid) from public;
revoke all on function public.blog_cast_vote(text, uuid, smallint) from public;
grant execute on function public.blog_vote_counts(text, uuid) to anon, authenticated;
grant execute on function public.blog_cast_vote(text, uuid, smallint) to anon, authenticated;
