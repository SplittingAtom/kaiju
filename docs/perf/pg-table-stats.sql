-- Read-only Postgres statistics for the performance baseline (KOBE-1049). Run as a superuser
-- on the primary: psql -d <database> < docs/perf/pg-table-stats.sql. Counters are cumulative
-- since the last stats reset (pg_stat_database.stats_reset; null = since initdb or restart).
\pset pager off
select name, setting from pg_settings where name in ('shared_preload_libraries','log_min_duration_statement','track_io_timing','shared_buffers','work_mem','max_connections','track_functions','compute_query_id','log_lock_waits');
select stats_reset, xact_commit, xact_rollback, blks_read, blks_hit, round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) hit_pct, tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted, temp_files, pg_size_pretty(temp_bytes) temp, deadlocks from pg_stat_database where datname = current_database();
select relname, seq_scan, seq_tup_read, idx_scan, n_live_tup, round(seq_tup_read::numeric/nullif(seq_scan,0)) avg_rows_per_seq, pg_size_pretty(pg_total_relation_size(relid)) size from pg_stat_user_tables order by seq_tup_read desc limit 25;
select relname, n_tup_ins, n_tup_upd, n_tup_hot_upd, n_tup_del, n_dead_tup, last_autovacuum from pg_stat_user_tables order by (n_tup_ins+n_tup_upd+n_tup_del) desc limit 15;
select schemaname||'.'||relname tbl, indexrelname, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) size from pg_stat_user_indexes where idx_scan=0 order by pg_relation_size(indexrelid) desc limit 20;
select relname, pg_size_pretty(pg_total_relation_size(relid)) total from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 12;
select now() - pg_postmaster_start_time() uptime;
