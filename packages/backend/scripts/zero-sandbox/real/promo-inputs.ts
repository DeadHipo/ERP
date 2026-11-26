/**
 * Advertising by ISRC (spec_реклама_по_isrc.md): the inputs of the promo plan, read by ONE function, so that the loader
 * (`load-promo-ads.ts`) and the reference of the positions (`positions-reference.ts --promo`) take the very same rows.
 *
 * Reads: the frozen export (sha256 against `SHA256SUMS` beside it), the Main mapping of the ERP ads, the ERP through a
 * query of the caller's read-only session (`ads.expenses.external_ref`, the loaded files), and the local ClickHouse of
 * the ERP (SELECT of the label string per ISRC). Writes nothing.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { clickHouseConfigFromEnv, createClickHouse } from '../../../src/shared/clickhouse';
import type { History } from './adapter-main';
import { DEFAULT_PROMO_OPTIONS, planPromo, spendMonths, type PromoPlan } from './promo-plan';
import { readPromo, type PromoRow } from './promo-source';
import type { Row } from './settlements-plan';
import { readErpAdRefs, readIsrcLabelStrings, readLoadedFileIds, type Rows } from './settlements-source';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
export const PROMO_JOB_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-26-a');
export const PROMO_EXPORT = join(PROMO_JOB_DIR, 'input', 'marketing-promo-expenses.csv');
export const PAYMENT_EXPORT = join(PROMO_JOB_DIR, 'input', 'marketing-payment-operations.csv');
export const ADS_MAPPING = join(REPO_ROOT, 'data', 'mvp-load', 'ads', 'main_ads_mapping.json');

/** The sha256 of a frozen export must be the one written beside it in `SHA256SUMS`. */
export async function assertFrozen(path: string): Promise<string> {
  const sums = readFileSync(join(dirname(path), 'SHA256SUMS'), 'utf8');
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] && basename(p[1]) === basename(path))?.[0];
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const got = hash.digest('hex');
  if (!want || want !== got) throw new Error(`promo: ${basename(path)} is not the frozen export (SHA256SUMS)`);
  return got;
}

export interface PromoInputs {
  promo: PromoRow[];
  promoSha256: string;
  spend: Map<string, string>;
  labelStrings: Map<string, string>;
  plan: PromoPlan;
}

/**
 * The promo plan over the ERP ad rows the loader plans (`planAds`). `erpRows` is the caller's query of a read-only ERP
 * session; `labels` the labels of the copy with their names (the tenant's label is named like the tenant).
 */
export async function promoInputs(args: {
  erpRows: Rows;
  org: string;
  erpAdRows: readonly Row[];
  isTrack: (labelId: string, isrc: string) => boolean;
  history: History;
  labels: readonly { id: string; name: string }[];
  promoPath?: string;
  mappingPath?: string;
  onClickHouse?: (url: string, database: string) => void;
}): Promise<PromoInputs> {
  const promoPath = args.promoPath ?? PROMO_EXPORT;
  const promoSha256 = await assertFrozen(promoPath);
  const promo = await readPromo(promoPath);
  const mapping = JSON.parse(readFileSync(args.mappingPath ?? ADS_MAPPING, 'utf8')) as { records: { source: string; row: number; spendMonth: string | null }[] };
  const spend = spendMonths(mapping, await readErpAdRefs(args.erpRows, args.org));
  const fileIds = await readLoadedFileIds(args.erpRows, args.org);

  const config = clickHouseConfigFromEnv();
  if (!/^http:\/\/(127\.0\.0\.1|localhost):8123$/.test(config.url)) throw new Error('promo: refused, the ClickHouse of the ERP is not local');
  args.onClickHouse?.(config.url, config.database);
  const ch = createClickHouse(config);
  let labelStrings: Map<string, string>;
  try {
    labelStrings = await readIsrcLabelStrings(async (query, params) => (await ch.query({ query, query_params: params, format: 'JSONEachRow' })).json(), fileIds);
  } finally {
    await ch.close();
  }

  const tenant = args.labels.find((l) => l.name === DEFAULT_PROMO_OPTIONS.tenant);
  if (!tenant) throw new Error('promo: the copy has no label of the tenant');
  const plan = planPromo(promo, args.erpAdRows, (id) => spend.get(id), args.isTrack, (isrc) => labelStrings.get(isrc), args.history, { ...DEFAULT_PROMO_OPTIONS, tenantLabelId: tenant.id });
  return { promo, promoSha256, spend, labelStrings, plan };
}
