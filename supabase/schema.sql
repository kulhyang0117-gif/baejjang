-- ============================================================
--  BAEJJANG — Supabase Schema
--  데이터 보관: 최대 7일 (pg_cron 자동 삭제 + 앱 레벨 삭제)
-- ============================================================

-- 세션 (날짜별 1개)
create table if not exists sessions (
  id         uuid default gen_random_uuid() primary key,
  date       date not null unique,
  created_at timestamptz default now()
);

-- 참여자
create table if not exists players (
  id           uuid default gen_random_uuid() primary key,
  session_id   uuid references sessions(id) on delete cascade not null,
  name         text not null,
  gender       text not null check (gender in ('male','female')),
  skill        text not null default 'B' check (skill in ('A','B','C')),
  games_played integer not null default 0,
  arrived      boolean not null default false,
  photo        text,
  sort_order   integer not null default 0,
  created_at   timestamptz default now()
);

-- 매칭 히스토리
create table if not exists match_history (
  id         uuid default gen_random_uuid() primary key,
  session_id uuid references sessions(id) on delete cascade not null,
  player_ids text[] not null,
  game_type  text not null,
  round_num  integer not null,
  created_at timestamptz default now()
);

-- 인덱스
create index if not exists idx_players_session on players(session_id);
create index if not exists idx_history_session on match_history(session_id);
create index if not exists idx_sessions_date   on sessions(date);
create index if not exists idx_sessions_created on sessions(created_at);

-- RLS 활성화
alter table sessions     enable row level security;
alter table players      enable row level security;
alter table match_history enable row level security;

-- 전체 허용 정책 (추후 인증 추가 시 수정)
create policy "public_all" on sessions      for all using (true) with check (true);
create policy "public_all" on players       for all using (true) with check (true);
create policy "public_all" on match_history for all using (true) with check (true);

-- ============================================================
--  7일 자동 삭제 (pg_cron) — Supabase 대시보드에서 활성화 필요
--  Database > Extensions > pg_cron 활성화 후 실행
-- ============================================================
-- create extension if not exists pg_cron;
--
-- select cron.schedule(
--   'baejjang-weekly-cleanup',
--   '0 0 * * *',
--   $$delete from sessions where created_at < now() - interval '7 days'$$
-- );
--
-- 위 주석을 해제하고 Supabase SQL Editor에서 실행하면
-- 매일 자정 7일 이전 데이터가 자동 삭제됩니다.
-- sessions 삭제 시 players, match_history는 cascade 삭제됩니다.
