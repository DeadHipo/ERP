import { describe, expect, it } from 'vitest';
import { CREATE_PROMO_TABLE, cell, datawareTarget, idsOfCsv, tenantOf } from '../scripts/zero-sandbox/real/load-dataware-promo';
import { STAND } from '../scripts/zero-sandbox/real/stand-guard';

// D-308: the stand's own dataware. Pure functions only: no database is opened here.

describe('the loader of the stand dataware (D-308)', () => {
  it('writes only to the stand dataware of the local PostgreSQL on 5432', () => {
    const pg = { host: '127.0.0.1', port: 5432, database: 'erp', user: 'erp', password: 'pw' };
    expect(datawareTarget(pg)).toEqual({ ...pg, database: STAND.datawareDatabase });
    expect(() => datawareTarget({ ...pg, host: '10.0.0.3' })).toThrow(/not local/);
    expect(() => datawareTarget({ ...pg, port: 15432 })).toThrow(/tunnel/);
  });

  it('gives every value of the screen its type and refuses a value that is not of it', () => {
    expect([cell('boolean', 'true'), cell('boolean', 'false'), cell('text', 'None'), cell('text', ''), cell('numeric', '6.20'), cell('date', '2026-11-26')]).toEqual([true, false, null, null, '6.20', '2026-11-26']);
    expect(() => cell('bigint', '1.5')).toThrow(/integer/);
    expect(() => cell('date', '26.11.2026')).toThrow(/date/);
    expect(CREATE_PROMO_TABLE).toMatch(/"tenant_slug" text,\n {2}"deleted" boolean NOT NULL DEFAULT false/);
  });

  it('gives the tenant to the listed ids and the rest slug only to unlisted rows without a label', () => {
    const listed = idsOfCsv('﻿ID,Coda row ID\n"60",x\n202,y\n');
    expect([...listed]).toEqual(['60', '202']);
    expect(() => idsOfCsv('Rate,ID\n1,2\n')).toThrow(/first column/);
    const map = new Map([...listed].map((id) => [id, '0to8']));
    expect([tenantOf('60', '-', map, 'Echo8'), tenantOf('7', '-', map, 'Echo8'), tenantOf('8', '', map, 'Echo8'), tenantOf('9', 'Echo8', map, 'Echo8'), tenantOf('7', '-', map, undefined)]).toEqual(['0to8', 'Echo8', 'Echo8', null, null]);
  });
});
