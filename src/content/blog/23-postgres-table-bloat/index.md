---
title: "VACUUM FULL took our audit table from 7.7 GB to 1 GB"
summary: "A 900k-row table was using 7.7 GB on disk, with zero dead tuples. VACUUM FULL shrank it 7x. The likely cause: a one-time DELETE that I wrote long ago."
date: "November 10 2026"
image: "./cover.png"
draft: false
featured: true
tags:

- PostgreSQL

---

We have an `audit_event` table in Postgres. It records who did what: user, account, a message, and a small JSON blob with details. Rows are only inserted, never updated.

![A 7.7 GB table that is 86% empty pages, VACUUM FULL, and the same table at 1 GB, 7.2x smaller.](./cover.png)

We run database migrations with Flyway when the app starts. One deploy had a small DDL change to this table.

A text column in the table has a `CHECK` constraint that lists the values it allows. We needed to allow one more value, so the migration replaced the constraint with a new one. Something like this:

```sql
-- before: CHECK (category IN ('A', 'B', 'C'))
ALTER TABLE audit_event
  DROP CONSTRAINT audit_event_category_check,
  ADD CONSTRAINT audit_event_category_check
    CHECK (category IN ('A', 'B', 'C', 'D'));
```

The deploy failed. Flyway timed out after about 30 seconds, waiting for the migration to finish.

To add a `CHECK` constraint, Postgres reads every row of the table to make sure it is valid. It does this even here, where the new list only allows more values than the old one. So the time depends on how much data it has to read. I wanted to know why it was slow, so I looked at the table's size:

### 900k rows, 7.7 GB

| where | total | table | indexes | rows | bytes per row |
|---|---|---|---|---|---|
| dev environment | 7,687 MB | 7,283 MB | 397 MB | 904k | ~8,900 |

On its own, this number did not tell me much. So I restored a dump of the same data into a fresh database and compared:

| where | total | table | indexes | rows | bytes per row |
|---|---|---|---|---|---|
| dev environment | 7,687 MB | 7,283 MB | 397 MB | 904k | ~8,900 |
| same data, restored from a dump | 1,026 MB | 955 MB | 67 MB | 904k | ~1,190 |

Same rows, 7x less space. So about 6.6 GB of the live table was not data.

### Dead tuples? No

The usual reason for a big table is dead tuples. When you update or delete a row, Postgres does not remove it right away. The old version stays on disk as a dead tuple until VACUUM cleans it up.

```sql
SELECT n_live_tup, n_dead_tup
FROM pg_stat_user_tables
WHERE relname = 'audit_event';
```

```text
 n_live_tup | n_dead_tup
------------+------------
    1250000 |          0
```

Zero dead tuples. The table is insert-only, so this made sense.

(If you wonder why `n_live_tup` says 1.25M when the size table says 904k rows: both are estimates. `n_live_tup` is a running count that Postgres adjusts as rows come and go, and it drifts over time. The 904k comes from `pg_class.reltuples`, which `ANALYZE` updates. The restored dump, freshly analyzed, also had about 904k rows.)

So what was using the space? I didn't know yet. Before digging into Postgres internals, I wanted to see if the space could be taken back at all. So I tried `VACUUM FULL` in dev.

### VACUUM FULL

`VACUUM FULL` writes a new copy of the table with only the live rows, then drops the old files. I ran it in the dev environment:

```sql
VACUUM FULL audit_event;
-- took 2 min 37 s
```

> **Note:** This was a dev environment, and I was curious and learning, so I just ran it. Don't do this in production. `VACUUM FULL` locks the whole table for as long as it runs, so every read and write on it waits. See [Before you run VACUUM FULL in production](#before-you-run-vacuum-full-in-production) for the online options.

| when | total | table | indexes | bytes per row |
|---|---|---|---|---|
| before | 7,687 MB | 7,283 MB | 397 MB | ~8,900 |
| after VACUUM FULL | 1,061 MB | 989 MB | 67 MB | ~1,230 |

7.2x smaller. 6.6 GB back, about 86% of the table.

The indexes shrank too, from 397 MB to 67 MB. `VACUUM FULL` builds every index again from scratch, and the old indexes had the same kind of empty space as the table.

### Why: empty space is not dead tuples

Plain `VACUUM` (and autovacuum) does not give space back to the operating system. It marks the space inside each 8 KB page as free, so that future inserts can use it. The file stays the same size. (It can only cut off empty pages at the very end of the file.)

So a table can have zero dead tuples and still be mostly empty space. `n_dead_tup` counts dead rows that VACUUM has not cleaned yet. It says nothing about free space that VACUUM already cleaned.

Where did that much free space come from? Long ago, there was a one-time migration that moved audit rows older than 18 months into an archive table.

Guess who wrote it? Yes, me.

It did roughly this:

```sql
-- copy everything older than 18 months to the archive table
INSERT INTO audit_event_archive
SELECT * FROM audit_event
WHERE created_on <= now() - interval '18 months';

-- then delete it from the main table
DELETE FROM audit_event
WHERE created_on <= now() - interval '18 months';
```

That deleted most of the table. Autovacuum then marked all of it as free. New audit rows went into those holes, but we insert far fewer rows than that delete removed.

And plain `VACUUM` could not cut the file down either. The table is insert-only, so the oldest rows (the ones I deleted) were at the start of the file, and the last 18 months of rows were at the end. `VACUUM` can only cut off empty pages at the end, and the end was full of live rows. So the file kept its old size, and was mostly empty.

I can't prove that this is exactly what happened in our environment. But it fits everything we saw, so I tested it.

### Reproducing it

On Postgres 13 (the version we were on) in Docker, I made the same table and:

1. inserted 6.48M rows with realistic sizes (about 1.2 KB per row, some JSON large enough to go to TOAST, the separate storage where Postgres keeps large values),
2. deleted the 5.88M "old" ones, then ran VACUUM,
3. inserted 300k more rows.

The size never moved: 7,819 MB before the delete, 7,819 MB after VACUUM, 7,821 MB after the new inserts. The new rows simply filled some of the holes.

`pgstattuple` shows where the space went:

```sql
CREATE EXTENSION pgstattuple;
SELECT * FROM pgstattuple('audit_event');
```

| part | size | live data | dead tuples | free space |
|---|---|---|---|---|
| heap | 4,944 MB | 13% | 0% | 86% |
| TOAST | 2,525 MB | 13% | 0% | 87% |

TOAST bloats the same way as the main table.

| run | total | bytes per row |
|---|---|---|
| repro, bloated | 7,821 MB | ~9,200 |
| repro, after VACUUM FULL | 1,096 MB | ~1,280 |
| dev environment, bloated | 7,687 MB | ~8,900 |
| dev environment, after VACUUM FULL | 1,061 MB | ~1,230 |

The repro lands within a few percent of the real numbers. The scripts are in the [repro folder](https://github.com/bhupixb/bhupixb.github.io/tree/main/src/content/blog/23-postgres-table-bloat/repro) if you want to try it.

### Before you run VACUUM FULL in production

`VACUUM FULL` takes an `ACCESS EXCLUSIVE` lock. Nothing can read or write the table until it finishes. In the repro it blocked every query for 55 seconds.

[pg_repack](https://github.com/reorg/pg_repack) does the same rewrite online. It needs a primary key (or a unique index on `NOT NULL` columns), and enough free disk for the new, compacted copy of the table and its indexes. It only locks the table briefly at the start and at the end. In the repro it finished in 20 seconds, and every read and insert I ran during it succeeded.

> **Note:** Postgres 19 (released in November 2026) adds this to core. `REPACK (CONCURRENTLY) audit_event;` rebuilds the table while it stays readable and writable, and takes a lock only briefly at the end. No extension needed (see the [REPACK docs](https://www.postgresql.org/docs/19/sql-repack.html)). Craig Kerstiens explains it well in [Postgres 19 REPACK: Faster, Built-In Table Bloat Cleanup](https://www.snowflake.com/en/blog/engineering/postgres-19-repack-table-bloat/).

Also, bloat is not always a problem. If you will insert that much data again soon, Postgres will reuse the free space. It matters when the space will never be reused, or when something has to read the whole table. A full scan reads every page, empty or not.

### What about NOT VALID?

If you know Postgres well, you may ask: why not add the constraint as `NOT VALID`?

```sql
-- very short lock, no scan
ALTER TABLE audit_event
  ADD CONSTRAINT audit_event_category_check
    CHECK (category IN ('A', 'B', 'C', 'D')) NOT VALID;

-- scans the table, but reads and writes keep working
ALTER TABLE audit_event VALIDATE CONSTRAINT audit_event_category_check;
```

I know this trick, but it does not fit how we run migrations. All our schema changes go through Flyway, and we don't want manual steps. If the migration only adds the constraint as `NOT VALID`, someone has to run `VALIDATE` later, by hand, in every environment. If the migration runs `VALIDATE` too, it still reads the whole table during the deploy, and that was the slow part.

### How it ended

This was a dev-only problem. The old archive migration had left the dev table mostly empty, and `VACUUM FULL` fixed it there.

But the bigger lesson was about the `CHECK` constraint itself. We add new allowed values to columns like this often, and every time, Postgres reads the whole table again. So we changed how we store these values: a small lookup table, and a foreign key from the main table to it. Adding a new value is then just an `INSERT` into the lookup table. I'll write about that in the next post.

### What I would do differently

- **I'll check for bloat after a big DELETE.** If a one-time cleanup removes most of a table, I'll follow it with `pg_repack` (or `VACUUM FULL` in a maintenance window).
- **For tables that only grow, I'll plan the purge up front.** Partitioning by time lets you drop old data with `DROP TABLE` on a partition. That removes the files, so there is no bloat at all.
- **I'll watch the bytes per row.** If it is far bigger than what a row should hold, I'll look closer.

### Queries to check your own tables

Size and bytes per row:

```sql
SELECT pg_size_pretty(pg_total_relation_size(c.oid))      AS total,
       pg_size_pretty(pg_relation_size(c.oid))            AS heap,
       pg_size_pretty(pg_relation_size(c.reltoastrelid))  AS toast,
       pg_size_pretty(pg_indexes_size(c.oid))             AS indexes,
       c.reltuples::bigint                                AS est_rows,
       (pg_total_relation_size(c.oid) / greatest(c.reltuples, 1))::bigint AS bytes_per_row
FROM pg_class c
WHERE c.oid = 'audit_event'::regclass;
```

Free space, without reading every page. `pgstattuple_approx` skips pages that the visibility map marks as all-visible, and estimates their free space from the free space map. It checks the main table only, not TOAST:

```sql
SELECT pg_size_pretty(table_len)       AS size,
       round(approx_free_percent::numeric, 1) AS free_pct,
       round(dead_tuple_percent::numeric, 1)  AS dead_pct
FROM pgstattuple_approx('audit_event');
```

Exact free space for the heap and the TOAST table (reads the whole table, so run it off-peak):

```sql
SELECT r.part, t.*
FROM (
  SELECT 'heap' AS part, oid
  FROM pg_class
  WHERE oid = 'audit_event'::regclass
  UNION ALL
  SELECT 'toast', reltoastrelid
  FROM pg_class
  WHERE oid = 'audit_event'::regclass
    AND reltoastrelid <> 0   -- some tables have no TOAST table
) r
CROSS JOIN LATERAL pgstattuple(r.oid) t;
```

Dead tuples and last vacuum:

```sql
SELECT relname, n_live_tup, n_dead_tup, last_vacuum, last_autovacuum
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC;
```

Until next time.
