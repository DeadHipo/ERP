-- Parity kit, level 3: the export of a zero-erp database (the schema AS IS, no delta needed).
--
-- Read only: one transaction REPEATABLE READ READ ONLY, SELECT only, rolled back at the end.
-- PostgreSQL 16 compatible: sha256(bytea) (11+), COPY (query) TO STDOUT, psql \if (10+). No extension, no libxml.
-- One file for every schema of zero-erp met so far (branch dev 82bf249 and branch main fc70a980): a column that one
-- of them does not have is read from the row as JSON (`to_jsonb(row) ->> 'column'` is NULL when the column does not
-- exist), and the section `schema` says which of these columns the database has.
-- Rights: SELECT on the fourteen tables named in `table_counts` below, nothing else (the other tables are not read:
-- their row numbers are the estimates of the catalog `pg_class`, which every role may read).
-- What leaves the database by default: ids, ISRC, UPC, dates, percents, statuses, counts and SALTED HASHES of the
-- names of pseudonyms and labels.
-- What never leaves it: names and titles, e-mails, phones, addresses, birth dates, requisites, bank fields,
-- agreement numbers, file names, comments and notes, tax ids, user rows.
--
--   psql "$DATABASE_URL" -X -q -v salt="$PARITY_SALT" [-v company=<company id>] [-v owners=on] [-v entries=on] -f export.sql > zero_export.csv
--
-- Two sections are OFF by default and are switched on only with the owner's yes (I-132):
-- `-v owners=on` fills the section `performers`: a salted hash of the legal name of every Performer leaves the
-- database. Without it compare.ts checks only how pseudonyms are grouped by owner, not whose they are, and says so.
-- `-v entries=on` fills the ledger section: sums per participant, label and day leave the database. Without it
-- compare.ts skips the ledger and says so.
-- Without a salt of at least 16 characters the script fails: psql exits with status 3 and prints nothing to stdout.
--
-- The output is one text file: a line `#section <name>` and then the CSV of the section with a header.
-- `salt` is the secret shared with the side that runs export_erp.ts; it is never written to the output.

\set ON_ERROR_STOP on
\if :{?salt}
\else
  DO $$ BEGIN RAISE EXCEPTION 'export.sql: the variable salt is required (-v salt=...)'; END $$;
\endif
SELECT length(:'salt') < 16 AS salt_is_short \gset
\if :salt_is_short
  DO $$ BEGIN RAISE EXCEPTION 'export.sql: the salt must be at least 16 characters'; END $$;
\endif
\if :{?company}
\else
  \set company ''
\endif
-- Off unless asked for by the exact word `on`: a typo leaves the section empty.
\if :{?entries}
\else
  \set entries 'off'
\endif
\if :{?owners}
\else
  \set owners 'off'
\endif

-- An id is a key inside this file and a free TEXT column of the schema. `:id_ <expression> :_id` passes an id made of
-- letters, digits, `_` and `-` (cuid, uuid, nanoid) and replaces anything else with a salted hash, the same in every
-- section, so the joins inside the file still work and no typed text leaves the database.
\set id_ '(SELECT CASE WHEN v ~ ''^[A-Za-z0-9_-]{0,64}$'' THEN v ELSE ''h_'' || encode(sha256(convert_to(:''salt'' || ''|id|'' || v, ''UTF8'')), ''hex'') END FROM (VALUES (coalesce('
\set _id ', ''''))) AS id_value(v))'
-- The words of a name: lower case, split at ASCII punctuation, spaces and control characters, sorted by bytes.
\set words_ '(SELECT coalesce(string_agg(w, '' '' ORDER BY w COLLATE "C"), '''') FROM regexp_split_to_table(lower('
\set _words '), ''[\\x01-\\x2F\\x3A-\\x40\\x5B-\\x60\\x7B-\\x7F]+'') AS w WHERE w <> '''')'

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

\echo '#section meta'
COPY (
  SELECT * FROM (VALUES
    ('kit_version', '5'),
    ('side', 'zero'),
    ('server_version', current_setting('server_version')),
    ('company', :'company'),
    ('entries', CASE WHEN :'entries' = 'on' THEN 'on' ELSE 'off' END),
    ('owners', CASE WHEN :'owners' = 'on' THEN 'on' ELSE 'off' END),
    ('salt_check', encode(sha256(convert_to(:'salt' || '|parity-kit', 'UTF8')), 'hex')),
    ('exported_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'))
  ) AS m(key, value)
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- Row counts, no content. The fourteen tables this file reads are counted (`exact`). Every other table of the schema
-- `public` is NOT read: its number is the estimate the catalog keeps (`pg_class.reltuples`, empty before the first
-- ANALYZE), so the role needs no right on it.
\echo '#section table_counts'
COPY (
  SELECT table_name, rows::text AS rows, counted FROM (
    SELECT x.table_name, x.rows, 'exact' AS counted FROM (
    SELECT 'financial_entries', count(*) FROM financial_entries
    UNION ALL SELECT 'import_jobs', count(*) FROM import_jobs
    UNION ALL SELECT 'labels', count(*) FROM labels
    UNION ALL SELECT 'participant_aliases', count(*) FROM participant_aliases
    UNION ALL SELECT 'participant_contracts', count(*) FROM participant_contracts
    UNION ALL SELECT 'participant_payment_methods', count(*) FROM participant_payment_methods
    UNION ALL SELECT 'participant_performers', count(*) FROM participant_performers
    UNION ALL SELECT 'participants', count(*) FROM participants
    UNION ALL SELECT 'performers', count(*) FROM performers
    UNION ALL SELECT 'release_tracks', count(*) FROM release_tracks
    UNION ALL SELECT 'releases', count(*) FROM releases
    UNION ALL SELECT 'split_participants', count(*) FROM split_participants
    UNION ALL SELECT 'splits', count(*) FROM splits
    UNION ALL SELECT 'tracks', count(*) FROM tracks
    ) AS x(table_name, rows)
    UNION ALL
    SELECT c.relname::text, CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END, 'estimate'
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relname NOT IN ('financial_entries', 'import_jobs', 'labels', 'participant_aliases', 'participant_contracts', 'participant_payment_methods', 'participant_performers', 'participants', 'performers', 'release_tracks', 'releases', 'split_participants', 'splits', 'tracks')
  ) AS t
  ORDER BY table_name
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- The columns of the fourteen tables, by name only (the catalog `pg_attribute`, which every role may read; no row of
-- a table). `read` says what this file does with a column: `optional` it is read when the schema has it (`present`
-- says whether it does; the compare skips a field whose column is absent), `` it is read plainly or not at all.
\echo '#section schema'
COPY (
  SELECT coalesce(o.table_name, x.table_name) AS table_name,
         coalesce(o.column_name, x.column_name) AS column_name,
         CASE WHEN o.table_name IS NULL THEN '' ELSE 'optional' END AS read,
         (x.table_name IS NOT NULL)::text AS present
    FROM (VALUES
           ('participant_contracts', 'pandadoc_status'),
           ('participant_contracts', 'kind'),
           ('participant_contracts', 'contract_type'),
           ('participant_contracts', 'parent_contract_id')
         ) AS o(table_name, column_name)
    FULL JOIN (
      SELECT c.relname::text AS table_name, a.attname::text AS column_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
         AND c.relname IN ('financial_entries', 'import_jobs', 'labels', 'participant_aliases', 'participant_contracts', 'participant_payment_methods', 'participant_performers', 'participants', 'performers', 'release_tracks', 'releases', 'split_participants', 'splits', 'tracks')
    ) AS x ON x.table_name = o.table_name AND x.column_name = o.column_name
   ORDER BY 1, 2
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- The name of a label leaves only as two salted hashes: of the trimmed name and of its lower-case form.
\echo '#section labels'
COPY (
  SELECT :id_ l.id :_id AS label_id,
         :id_ l."companyId" :_id AS company_id,
         encode(sha256(convert_to(:'salt' || '|label|' || btrim(l.name), 'UTF8')), 'hex') AS name_hash,
         encode(sha256(convert_to(:'salt' || '|label|' || lower(btrim(l.name)), 'UTF8')), 'hex') AS name_hash_lower
    FROM labels l
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY l.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

\echo '#section participants'
COPY (
  SELECT :id_ p.id :_id AS participant_id,
         p.type::text AS type,
         :id_ p.merged_into_id :_id AS merged_into_id,
         :id_ p.payment_delegate_id :_id AS payment_delegate_id,
         coalesce((SELECT string_agg(:id_ pp.performer_id :_id, '|' ORDER BY pp.is_primary DESC, pp.performer_id)
                     FROM participant_performers pp WHERE pp.participant_id = p.id), '') AS performer_ids,
         coalesce((SELECT string_agg(:id_ pp.performer_id :_id, '|' ORDER BY pp.performer_id)
                     FROM participant_performers pp WHERE pp.participant_id = p.id AND pp.is_primary), '') AS primary_performer_ids
    FROM participants p
   WHERE :'company' = '' OR p.company_id = :'company'
   ORDER BY p.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- The alias leaves as salted hashes of the stored normalized name (zero-erp writes it as trim, lower case, one
-- space) and of its «loose» form: the same text without ASCII punctuation and spaces.
-- The owner of a pseudonym is its primary Performer (a legal person). Its name leaves as two salted hashes of the
-- sorted words of the name: given name + family name, and the same with the middle name. Nothing else of the row
-- leaves. The section is empty unless the export is run with `-v owners=on` (the owner's yes, I-132).
\echo '#section performers'
COPY (
  SELECT :id_ pf.id :_id AS performer_id,
         CASE WHEN k.short = '' THEN '' ELSE encode(sha256(convert_to(:'salt' || '|owner|' || k.short, 'UTF8')), 'hex') END AS name_hash,
         CASE WHEN k.long = '' THEN '' ELSE encode(sha256(convert_to(:'salt' || '|owner|' || k.long, 'UTF8')), 'hex') END AS name_hash_full
    FROM performers pf
   CROSS JOIN LATERAL (SELECT :words_ pf.first_name || ' ' || pf.last_name :_words AS short,
                              :words_ pf.first_name || ' ' || pf.last_name || ' ' || coalesce(pf.middle_name, '') :_words AS long) k
   WHERE (:'company' = '' OR pf.company_id = :'company') AND :'owners' = 'on'
   ORDER BY pf.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

\echo '#section aliases'
COPY (
  SELECT :id_ a.participant_id :_id AS participant_id,
         encode(sha256(convert_to(:'salt' || '|alias|' || a.normalized_name, 'UTF8')), 'hex') AS name_hash,
         encode(sha256(convert_to(:'salt' || '|loose|' ||
                regexp_replace(a.normalized_name, '[\x01-\x2F\x3A-\x40\x5B-\x60\x7B-\x7F]+', '', 'g'), 'UTF8')), 'hex') AS loose_hash,
         (a.homonym_key <> '')::text AS homonym,
         a.is_primary::text AS is_primary,
         coalesce(to_char(a.valid_from, 'YYYY-MM-DD'), '') AS valid_from,
         coalesce(to_char(a.valid_to, 'YYYY-MM-DD'), '') AS valid_to
    FROM participant_aliases a
   WHERE :'company' = '' OR a.company_id = :'company'
   ORDER BY a.participant_id, 2
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- `isrc` is the key: upper case, no hyphens or spaces. `isrc_canonical` says whether the stored text already is that.
-- The column is free TEXT: only a text of the ISRC form (two letters, three letters or digits, seven digits) passes,
-- anything else leaves as `<text>`.
\echo '#section tracks'
COPY (
  SELECT :id_ t.id :_id AS track_id,
         :id_ t.label_id :_id AS label_id,
         CASE WHEN t.isrc IS NULL OR btrim(t.isrc) = '' THEN ''
              WHEN upper(regexp_replace(t.isrc, '[- ]', '', 'g')) ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$' THEN upper(regexp_replace(t.isrc, '[- ]', '', 'g'))
              ELSE '<text>' END AS isrc,
         (t.isrc IS NULL OR t.isrc = upper(regexp_replace(t.isrc, '[- ]', '', 'g')))::text AS isrc_canonical,
         t.split_expectation::text AS split_expectation,
         coalesce(t.split_expectation_source::text, '') AS split_expectation_source,
         coalesce(t.recoupable::text, '') AS recoupable
    FROM tracks t
    JOIN labels l ON l.id = t.label_id
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY t.label_id, 3, t.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- `upc` is free TEXT: only a text of the UPC / EAN form passes (after hyphens and spaces are removed: 8 to 14 digits
-- whose last digit is the GS1 check digit), anything else leaves as `<text>`.
\echo '#section releases'
COPY (
  SELECT :id_ r.id :_id AS release_id,
         :id_ r.label_id :_id AS label_id,
         CASE WHEN u.v = '' THEN ''
              WHEN u.v !~ '^[0-9]{8,14}$' THEN '<text>'
              WHEN (SELECT sum(substr(lpad(u.v, 14, '0'), i, 1)::int * CASE WHEN i % 2 = 1 THEN 3 ELSE 1 END) FROM generate_series(1, 14) AS i) % 10 = 0 THEN u.v
              ELSE '<text>' END AS upc,
         r.product_type::text AS product_type,
         coalesce(to_char(r.release_date, 'YYYY-MM-DD'), '') AS release_date,
         r.recoupable::text AS recoupable
    FROM releases r
    JOIN labels l ON l.id = r.label_id
   CROSS JOIN LATERAL (SELECT regexp_replace(coalesce(r.upc, ''), '[- ]', '', 'g') AS v) u
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY r.label_id, 3, r.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

\echo '#section release_tracks'
COPY (
  SELECT :id_ rt.release_id :_id AS release_id, :id_ rt.track_id :_id AS track_id
    FROM release_tracks rt
    JOIN releases r ON r.id = rt.release_id
    JOIN labels l ON l.id = r.label_id
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY rt.release_id, rt.track_id
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- A split version: the note and the authors are not exported. `source_contract_id` is an id of `contracts` below.
\echo '#section splits'
COPY (
  SELECT :id_ s.id :_id AS split_id,
         :id_ s.track_id :_id AS track_id,
         :id_ s.release_id :_id AS release_id,
         s.version::text AS version,
         s.status::text AS status,
         s.authority::text AS authority,
         s.origin::text AS origin,
         to_char(s.effective_from, 'YYYY-MM-DD"T"HH24:MI:SS') AS effective_from,
         coalesce(to_char(s.effective_to, 'YYYY-MM-DD"T"HH24:MI:SS'), '') AS effective_to,
         (s.accepted_at IS NOT NULL)::text AS accepted,
         :id_ s.source_contract_id :_id AS source_contract_id
    FROM splits s
    LEFT JOIN tracks t ON t.id = s.track_id
    LEFT JOIN releases r ON r.id = s.release_id
    JOIN labels l ON l.id = coalesce(t.label_id, r.label_id)
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY s.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

\echo '#section split_rows'
COPY (
  SELECT :id_ sp.split_id :_id AS split_id,
         :id_ sp.participant_id :_id AS participant_id,
         sp.role::text AS role,
         sp.share_percent::text AS share_percent,
         sp.is_label_share::text AS is_label_share,
         :id_ sp.payee_participant_id :_id AS payee_participant_id
    FROM split_participants sp
    JOIN splits s ON s.id = sp.split_id
    LEFT JOIN tracks t ON t.id = s.track_id
    LEFT JOIN releases r ON r.id = s.release_id
    JOIN labels l ON l.id = coalesce(t.label_id, r.label_id)
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY sp.split_id, 2, sp.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- `kind` and `contract_type` are free TEXT columns. `kind` leaves only when it is one of the codes the two systems
-- write themselves (zero-erp `contract-blanks.ts`, ERP `document-kinds.ts`); anything else leaves as `<text>`.
-- `contract_type` is typed by a person: only the fact that it is set leaves.
-- The agreement number and the provider's document id are not exported.
-- `pandadoc_status`, `kind`, `contract_type` and `parent_contract_id` do not exist in every schema (branch main has
-- dropped them): they are read from the row as JSON (`j`), which never leaves the database; a column that is absent
-- gives an empty cell and a line `present = false` in the section `schema`.
\echo '#section contracts'
COPY (
  SELECT :id_ c.id :_id AS contract_id,
         :id_ c.participant_id :_id AS participant_id,
         :id_ c.label_id :_id AS label_id,
         CASE WHEN x.j ->> 'pandadoc_status' ~ '^[a-z_]{1,32}$' THEN x.j ->> 'pandadoc_status'
              WHEN x.j ->> 'pandadoc_status' IS NULL THEN ''
              ELSE '<text>' END AS pandadoc_status,
         coalesce(c.contract_status::text, '') AS contract_status,
         CASE WHEN x.j ->> 'kind' IS NULL THEN ''
              WHEN x.j ->> 'kind' IN ('recording_distribution', 'nda', 'contract', 'appendix', 'buyout', 'advance_basis', 'adjustment_basis',
                              'payment_proof', 'return_proof', 'other', 'assumption', 'label_decision') THEN x.j ->> 'kind'
              ELSE '<text>' END AS kind,
         CASE WHEN x.j ? 'contract_type' THEN (x.j ->> 'contract_type' IS NOT NULL AND btrim(x.j ->> 'contract_type') <> '')::text ELSE '' END AS has_contract_type,
         coalesce(to_char(c.signed_at, 'YYYY-MM-DD'), '') AS signed_on,
         coalesce(to_char(c.expires_at, 'YYYY-MM-DD'), '') AS expires_on,
         coalesce(to_char(c.contract_date, 'YYYY-MM-DD'), '') AS contract_date,
         (c.cancelled_at IS NOT NULL)::text AS cancelled,
         (c.archived_at IS NOT NULL)::text AS archived,
         CASE WHEN x.j ? 'parent_contract_id' THEN (x.j ->> 'parent_contract_id' IS NOT NULL)::text ELSE '' END AS has_parent,
         (c.supersedes_contract_id IS NOT NULL)::text AS supersedes
    FROM participant_contracts c
    JOIN labels l ON l.id = c.label_id
   CROSS JOIN LATERAL (SELECT to_jsonb(c) AS j) x
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY c.participant_id, c.label_id, c.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- The ledger leaves as sums per key: no comment, no source id, no author. `currency` is free TEXT: only a
-- three-letter code passes. The section is empty unless the export is run with `-v entries=on` (the owner's yes, I-132).
\echo '#section entries'
COPY (
  SELECT :id_ e.participant_id :_id AS participant_id,
         :id_ e.label_id :_id AS label_id,
         e.direction::text AS direction,
         e.category::text AS category,
         e.source_type::text AS source_type,
         e.recoupable::text AS recoupable,
         e.counted::text AS counted,
         to_char(e.occurred_on, 'YYYY-MM-DD') AS occurred_on,
         coalesce(to_char(e.period_month, 'YYYY-MM-DD'), '') AS period_month,
         CASE WHEN e.currency ~ '^[A-Z]{3}$' THEN e.currency ELSE '<text>' END AS currency,
         count(*)::text AS n,
         sum(e.amount)::text AS amount
    FROM financial_entries e
    JOIN labels l ON l.id = e.label_id
   WHERE (:'company' = '' OR l."companyId" = :'company') AND :'entries' = 'on'
   GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
   ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- A payment method: the type and the dates only; accounts, e-mails, bank fields and notes are not exported.
\echo '#section payment_methods'
COPY (
  SELECT :id_ m.participant_id :_id AS participant_id,
         :id_ m.label_id :_id AS label_id,
         m.method_type::text AS method_type,
         m.is_active::text AS is_active,
         m.is_primary::text AS is_primary,
         to_char(m.activated_at, 'YYYY-MM-DD') AS activated_on,
         coalesce(to_char(m.deactivated_at, 'YYYY-MM-DD'), '') AS deactivated_on
    FROM participant_payment_methods m
    JOIN labels l ON l.id = m.label_id
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY 1, 2, 3, 4, 5, 6, 7
) TO STDOUT WITH (FORMAT csv, HEADER true);

-- A report file: its content hash, month and counters; the file name and key are not exported.
-- `file_hash` is free TEXT: only a hex digest passes (in lower case), anything else leaves as `<text>`.
\echo '#section import_jobs'
COPY (
  SELECT :id_ j.id :_id AS job_id,
         :id_ j.label_id :_id AS label_id,
         j.platform::text AS platform,
         j.status::text AS status,
         coalesce(to_char(j.reporting_month, 'YYYY-MM-DD'), '') AS reporting_month,
         CASE WHEN j.file_hash ~ '^[0-9A-Fa-f]{32,128}$' THEN lower(j.file_hash) ELSE '<text>' END AS file_hash,
         j.rows_loaded::text AS rows_loaded
    FROM import_jobs j
    JOIN labels l ON l.id = j.label_id
   WHERE :'company' = '' OR l."companyId" = :'company'
   ORDER BY 6, j.id
) TO STDOUT WITH (FORMAT csv, HEADER true);

\echo '#section end'
ROLLBACK;
