-- Statement timeline of the server's sends (KOBE-1153), for installs without pg_stat_statements.
-- Run as a superuser while sending messages (one send every few seconds):
--   psql -d <database> < docs/perf/pg-send-timeline.sql > timeline.txt
-- Samples pg_stat_activity for 45 s in a tight loop (~60 µs a sample) into a temp table, then lists
-- every statement of each transaction that inserted a run (a send): when it started, how long it
-- was seen active (`a`, samples) and how long the server then took to send the next one (`i`,
-- samples idle in transaction: the round trip plus the server's own work). A long `i` after a
-- statement is time spent in the server, not in Postgres.
CREATE TEMP TABLE s (at timestamptz, pid int, state text, qs timestamptz, xs timestamptz, we text, q text);
DO $$
DECLARE t0 timestamptz := clock_timestamp();
BEGIN
  WHILE clock_timestamp() < t0 + interval '45 seconds' LOOP
    PERFORM pg_stat_clear_snapshot();
    INSERT INTO s SELECT clock_timestamp(), pid, state, query_start, xact_start,
                         wait_event_type || ':' || wait_event, left(regexp_replace(query, '\s+', ' ', 'g'), 120)
      FROM pg_stat_activity WHERE application_name = 'kaiju-server' AND xact_start IS NOT NULL;
  END LOOP;
END $$;
SELECT s.pid, to_char(s.qs, 'HH24:MI:SS.US') AS started, count(*) FILTER (WHERE state = 'active') AS a,
       count(*) FILTER (WHERE state <> 'active') AS i, max(we) AS waited, s.q
  FROM s WHERE s.xs IN (SELECT xs FROM s s2 WHERE s2.q LIKE '%INSERT INTO runs%')
 GROUP BY s.pid, s.qs, s.q ORDER BY s.pid, s.qs;
