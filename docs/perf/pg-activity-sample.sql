-- Sampling profile of active statements (KOBE-1049), for installs without pg_stat_statements.
-- psql -AtF '|' -d <database> < docs/perf/pg-activity-sample.sql > samples.txt  (6000 samples, ~2 min)
-- Each row is one backend seen active in one 20 ms sample: rows per statement shape x 20 ms
-- approximates its busy time. Group with:
--   cut -d'|' -f2,4 samples.txt | sed -E "s/'[^']*'/?/g; s/\\b[0-9]+\\b/N/g" | sort | uniq -c | sort -rn
select clock_timestamp()::text, application_name, coalesce(wait_event_type,'cpu'), regexp_replace(left(query,300),'\s+',' ','g') from pg_stat_activity where state='active' and pid<>pg_backend_pid() and backend_type='client backend'
\watch i=0.02 c=6000
