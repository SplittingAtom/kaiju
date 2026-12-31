-- Hottest statements from pg_stat_statements (KOBE-1083). Read-only. How to switch it on, who may
-- read it and how to read the output: docs/perf/pg-stat-statements.md. Run as a superuser on the
-- primary: psql -X -d <database> < docs/perf/pg-stat-statements.sql. Times are milliseconds,
-- cumulative since stats_reset (first query).
\pset pager off
-- 1. The window, and evictions: dealloc growing means the least-used statements were dropped.
select i.stats_reset, now() - i.stats_reset as window, i.dealloc, (select count(*) from pg_stat_statements) as entries, current_setting('pg_stat_statements.max') as max, current_setting('pg_stat_statements.track') as track, current_setting('pg_stat_statements.track_utility') as track_utility from pg_stat_statements_info i;
-- 2. By total execution time: the baseline's "top statement shapes", exact instead of sampled.
select round((100 * s.total_exec_time / nullif(sum(s.total_exec_time) over (), 0))::numeric, 1) as pct, r.rolname as role, s.calls, round(s.total_exec_time::numeric) as total_ms, round(s.mean_exec_time::numeric, 3) as mean_ms, round(s.max_exec_time::numeric, 1) as max_ms, s.rows, regexp_replace(left(s.query, 200), '\s+', ' ', 'g') as query from pg_stat_statements s left join pg_roles r on r.oid = s.userid where s.dbid = (select oid from pg_database where datname = current_database()) order by s.total_exec_time desc limit 25;
-- 3. By calls: sweeps and per-transaction overhead (withTeam's set_config and nested-scope check).
select s.calls, round((s.calls / nullif(extract(epoch from now() - i.stats_reset), 0))::numeric, 2) as per_s, round(s.mean_exec_time::numeric, 3) as mean_ms, round((s.rows::numeric / nullif(s.calls, 0)), 2) as rows_per_call, regexp_replace(left(s.query, 200), '\s+', ' ', 'g') as query from pg_stat_statements s cross join pg_stat_statements_info i where s.dbid = (select oid from pg_database where datname = current_database()) order by s.calls desc limit 25;
-- 4. By mean time, ignoring one-offs: candidates for an index or a rewrite.
select round(s.mean_exec_time::numeric, 2) as mean_ms, round(s.stddev_exec_time::numeric, 2) as stddev_ms, round(s.max_exec_time::numeric, 1) as max_ms, s.calls, regexp_replace(left(s.query, 200), '\s+', ' ', 'g') as query from pg_stat_statements s where s.calls >= 20 and s.dbid = (select oid from pg_database where datname = current_database()) order by s.mean_exec_time desc limit 25;
-- 5. By blocks read from outside shared_buffers, and temporary files (work_mem too small).
select s.shared_blks_read, round(s.shared_blk_read_time::numeric, 1) as read_ms, round(100.0 * s.shared_blks_hit / nullif(s.shared_blks_hit + s.shared_blks_read, 0), 2) as hit_pct, s.temp_blks_written, s.calls, regexp_replace(left(s.query, 200), '\s+', ' ', 'g') as query from pg_stat_statements s where s.shared_blks_read + s.temp_blks_written > 0 and s.dbid = (select oid from pg_database where datname = current_database()) order by s.shared_blks_read + s.temp_blks_written desc limit 15;
-- 6. By WAL written: what the standbys and the WAL archive carry.
select pg_size_pretty(s.wal_bytes) as wal, s.wal_records, s.wal_fpi, s.calls, regexp_replace(left(s.query, 200), '\s+', ' ', 'g') as query from pg_stat_statements s where s.wal_bytes > 0 and s.dbid = (select oid from pg_database where datname = current_database()) order by s.wal_bytes desc limit 15;
