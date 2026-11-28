/**
 * Royalty screens, stage 4 (spec_экраны_royalty §5.3): the throwaway users of the local stand, in the VIEWING copy
 * `parity_view_*` only.
 *
 * Default mode — ONE wide user: a super admin of the company with an `owner` membership on every label. It sees both
 * labels and holds `royalty.view`.
 *
 * `--narrow` — one NARROWED user for the check of §10.6 (a member limited to own artists sees the accruals of its
 * pseudonyms only). zero-erp narrows a membership through sublabels, and the copy holds none of that data, so the
 * mode FABRICATES it, in the viewing copy only: the mechanisms `section_policy` and `membership_scope_visibility`
 * become `switched`; the section `artists` of one label gets the policy `by_catalog`; one sublabel is created; up to
 * three releases of the label are attributed to it (one journal entry and one revision each); the user gets a
 * `finance_manager` membership of that label limited to the sublabel. Its «own» pseudonyms are the participants of
 * those releases and of their tracks. Every fabricated row has an id that starts with `royalty-stand-`.
 *
 * Staff accounts that came with the copy are not read (no hash is selected) and not changed.
 *
 * The password: D-308, `STAND_USER_PASSWORD` of the ERP's `.env` (git-ignored) when it is set — the same password
 * after every run and every new copy, never printed; else generated here and printed ONCE on the last line of stdout.
 * Either way it is stored nowhere else but as a hash in the copy (the format of zero-erp,
 * `apps/backend/src/auth/password-hash.ts`: `salt:hash`, scrypt, 16 random bytes of salt as hex text, 64 bytes of
 * key). Running the script again resets the password: idempotent otherwise.
 *
 * Target (`buildTargets(…, 'view')`): 127.0.0.1:5432, a database `parity_view_*`. Every other database is refused;
 * the refusal is covered by `tests/zero-real-guard.test.ts` — never run this script with another address.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/stand-user.ts [--view parity_view_2026_11_25] [--narrow]
 *     [--label <label id>] [--releases-of <participant id>] [--log <commands.log>]
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { logCommand } from './command-log';
import { DEFAULT_VIEW_DATABASE, buildTargets } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const JOB_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-s');
const TAG = 'stage 4 stand-user';

export const STAND_USER = { id: 'royalty-stand-user', login: 'royalty-stand', email: 'royalty-stand@stand.invalid', name: 'Royalty stand (local)' } as const;
export const NARROW_USER = { id: 'royalty-stand-narrow-user', login: 'royalty-stand-narrow', email: 'royalty-stand-narrow@stand.invalid', name: 'Royalty stand, narrowed (local)' } as const;
const IMPRINT = { id: 'royalty-stand-imprint', name: 'Royalty stand sublabel (fabricated)', normalized: 'royalty stand sublabel (fabricated)' } as const;
const NARROW_RELEASES = 3;

/** The stored form of a password in zero-erp: `salt:hash` (scrypt, the salt is used as hex TEXT). */
export function zeroPasswordHash(password: string, salt: string = randomBytes(16).toString('hex')): string {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}
function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
  } catch {
    // no .env: the variables may come from the environment
  }
  const argv = process.argv.slice(2);
  const view = takeValue(argv, '--view') ?? DEFAULT_VIEW_DATABASE;
  const narrow = takeFlag(argv, '--narrow');
  const labelArg = takeValue(argv, '--label');
  const releasesOf = takeValue(argv, '--releases-of');
  const logPath = resolve(takeValue(argv, '--log') ?? join(JOB_DIR, 'commands.log'));
  if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

  const targets = buildTargets(postgresConfigFromEnv(), view, 'view');
  const at = `${targets.work.host}:${targets.work.port}`;
  const fixed = process.env.STAND_USER_PASSWORD?.trim();
  if (fixed !== undefined && fixed !== '' && fixed.length < 12) throw new Error('stand-user: STAND_USER_PASSWORD is shorter than 12 characters');
  const password = fixed || randomBytes(15).toString('base64url');
  const hash = zeroPasswordHash(password);
  const who = narrow ? NARROW_USER : STAND_USER;

  logCommand(logPath, TAG, `pg ${targets.work.user}@${at}/${view}: ${narrow ? 'the narrowed user and the fabricated narrowing rows' : 'the wide throwaway user'}  [WRITE: rows with ids royalty-stand-*; two rows of tenancy_mechanisms in --narrow]`, `${at}/${view}`);
  const db = createPostgres({ ...targets.work, max: 1 });
  const client = await db.pool.connect();
  try {
    const where = await client.query<{ db: string }>('SELECT current_database() AS db');
    if (where.rows[0]?.db !== view) throw new Error('stand-user: refused, connected to another database');
    await client.query('BEGIN');
    try {
      const labels = (await client.query<{ id: string; company_id: string }>('SELECT id, "companyId" AS company_id FROM labels ORDER BY id')).rows;
      const companies = new Set(labels.map((l) => l.company_id));
      if (labels.length === 0 || companies.size !== 1) throw new Error(`stand-user: the copy holds ${labels.length} labels of ${companies.size} companies; one company is expected`);
      const companyId = labels[0]?.company_id as string;

      await client.query(
        `INSERT INTO users (id, name, email, username, "passwordHash", "companyId", "isSuperAdmin", "isActive", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, now())
         ON CONFLICT (id) DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash", "isSuperAdmin" = EXCLUDED."isSuperAdmin", "isActive" = true, "updatedAt" = now()`,
        [who.id, who.name, who.email, who.login, hash, companyId, !narrow],
      );

      if (!narrow) {
        for (const [i, label] of labels.entries())
          await client.query(
            `INSERT INTO user_labels (id, "userId", "labelId", role, "isActive") VALUES ($1, $2, $3, 'owner', true)
             ON CONFLICT ("userId", "labelId") DO UPDATE SET role = 'owner', "isActive" = true`,
            [`${who.id}-label-${i + 1}`, who.id, label.id],
          );
        await client.query('COMMIT');
        console.log(`stand-user: ${view}: the wide user is ready (super admin, owner of ${labels.length} labels)`);
      } else {
        const labelId = labelArg ?? (releasesOf ? (await client.query<{ label_id: string }>('SELECT r.label_id FROM release_participants rp JOIN releases r ON r.id = rp.release_id WHERE rp.participant_id = $1 GROUP BY r.label_id ORDER BY count(*) DESC, r.label_id LIMIT 1', [releasesOf])).rows[0]?.label_id : labels[0]?.id);
        if (!labelId || !labels.some((l) => l.id === labelId)) throw new Error('stand-user: the label of the narrowed membership is not a label of the copy');

        // 1. the two mechanisms the narrowing reads
        const switched = await client.query("UPDATE tenancy_mechanisms SET state = 'switched', updated_at = now() WHERE key IN ('section_policy', 'membership_scope_visibility')");
        if (switched.rowCount !== 2) {
          for (const key of ['section_policy', 'membership_scope_visibility'])
            await client.query(`INSERT INTO tenancy_mechanisms (id, key, state, updated_at) VALUES ($1, $2, 'switched', now()) ON CONFLICT (key) DO UPDATE SET state = 'switched', updated_at = now()`, [`royalty-stand-mechanism-${key}`, key]);
        }
        // 2. the policy of the section `artists`
        await client.query(`INSERT INTO section_policy_settings (label_id, section_id, policy, updated_at) VALUES ($1, 'artists', 'by_catalog', now()) ON CONFLICT (label_id, section_id) DO UPDATE SET policy = 'by_catalog', updated_at = now()`, [labelId]);
        // 3. the sublabel
        await client.query(`INSERT INTO imprints (id, label_id, name, normalized_name, status, updated_at) VALUES ($1, $2, $3, $4, 'active', now()) ON CONFLICT (id) DO UPDATE SET label_id = EXCLUDED.label_id, updated_at = now()`, [IMPRINT.id, labelId, IMPRINT.name, IMPRINT.normalized]);
        // 4. releases attributed to it: the ones of the last run stay; otherwise up to three are chosen
        const kept = (await client.query<{ release_id: string }>(`SELECT release_id FROM attribution_revisions WHERE id LIKE 'royalty-stand-revision-%' AND label_id = $1 ORDER BY position`, [labelId])).rows.map((r) => r.release_id);
        let releases = kept;
        if (releases.length === 0) {
          releases = (
            releasesOf
              ? await client.query<{ id: string }>('SELECT DISTINCT r.id FROM release_participants rp JOIN releases r ON r.id = rp.release_id WHERE rp.participant_id = $1 AND r.label_id = $2 ORDER BY r.id LIMIT $3', [releasesOf, labelId, NARROW_RELEASES])
              : await client.query<{ id: string }>('SELECT r.id FROM releases r WHERE r.label_id = $1 AND EXISTS (SELECT 1 FROM release_participants rp WHERE rp.release_id = r.id) ORDER BY r.id LIMIT $2', [labelId, NARROW_RELEASES])
          ).rows.map((r) => r.id);
          if (releases.length === 0) throw new Error('stand-user: no release to attribute to the fabricated sublabel');
          const base = Number((await client.query<{ n: string }>('SELECT GREATEST((SELECT coalesce(max(position), 0) FROM tenant_journal_entries WHERE label_id = $1), (SELECT coalesce(max(position), 0) FROM attribution_revisions WHERE label_id = $1))::text AS n', [labelId])).rows[0]?.n ?? 0);
          const scale = JSON.stringify({ periods: [{ validFrom: null, validTo: null, state: 'sublabel', source: 'manual', imprintId: IMPRINT.id, reason: null, externalValue: null }] });
          for (const [i, releaseId] of releases.entries()) {
            const position = base + i + 1;
            await client.query(`INSERT INTO tenant_journal_entries (id, label_id, position, updated_at) VALUES ($1, $2, $3, now())`, [`royalty-stand-journal-${i + 1}`, labelId, position]);
            await client.query(
              `INSERT INTO attribution_revisions (id, label_id, release_id, release_label_id, imprint_id, imprint_label_id, journal_id, position, change_kind, source, scale, updated_at)
               VALUES ($1, $2, $3, $2, $4, $2, $5, $6, 'assign', 'manual', $7::jsonb, now())`,
              [`royalty-stand-revision-${i + 1}`, labelId, releaseId, IMPRINT.id, `royalty-stand-journal-${i + 1}`, position, scale],
            );
          }
        }
        // 5. the membership limited to the sublabel
        const membershipId = `${who.id}-label`;
        await client.query(
          `INSERT INTO user_labels (id, "userId", "labelId", role, "isActive", scope_kind, scope_revision, scope_anchor_imprint_id) VALUES ($1, $2, $3, 'finance_manager', true, 'sublabels', 1, $4)
           ON CONFLICT ("userId", "labelId") DO UPDATE SET role = 'finance_manager', "isActive" = true, scope_kind = 'sublabels', scope_anchor_imprint_id = EXCLUDED.scope_anchor_imprint_id`,
          [membershipId, who.id, labelId, IMPRINT.id],
        );
        const stored = (await client.query<{ id: string }>('SELECT id FROM user_labels WHERE "userId" = $1 AND "labelId" = $2', [who.id, labelId])).rows[0]?.id as string;
        await client.query('INSERT INTO user_label_scope_imprints (user_label_id, label_id, imprint_id) VALUES ($1, $2, $3) ON CONFLICT (user_label_id, imprint_id) DO NOTHING', [stored, labelId, IMPRINT.id]);

        const own = (
          await client.query<{ n: string }>(
            `SELECT count(DISTINCT p)::text AS n FROM (
               SELECT rp.participant_id AS p FROM release_participants rp WHERE rp.release_id = ANY($1::text[])
               UNION SELECT tp.participant_id FROM track_participants tp JOIN release_tracks rt ON rt.track_id = tp.track_id WHERE rt.release_id = ANY($1::text[])) x`,
            [releases],
          )
        ).rows[0]?.n;
        await client.query('COMMIT');
        console.log(`stand-user: ${view}: the narrowed user is ready (finance_manager of 1 label, limited to 1 fabricated sublabel; ${releases.length} releases attributed${kept.length > 0 ? ', kept from the last run' : ''}; pseudonyms in the area: ${own})`);
        console.log(`label of the narrowed membership: ${labelId}`);
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    }
  } finally {
    client.release();
    await db.close();
  }
  console.log(`login: ${who.login}`);
  if (fixed) console.log('password: STAND_USER_PASSWORD of .env (not printed)');
  else console.log(`password (shown once, stored nowhere): ${password}`);
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) await main();
