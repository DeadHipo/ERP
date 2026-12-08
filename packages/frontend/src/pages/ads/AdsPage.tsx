import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useLabel, useWriteLabel } from '../../lib/label';
import type { ColDef } from 'ag-grid-community';
import type { z } from 'zod';
import type { adsQuery } from '@erp/shared/api-schemas';
import type { AdsMoneyRows, AdView } from '@erp/shared/api-responses';
import { adQueries } from '../../api/queries/ads';
import { ActionButton, OperatorNotice } from '../../components/ActionButton';
import { CardTabs } from '../../components/EntityCard';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { PageHeader } from '../../components/PageHeader';
import { QueryView, StaleBadge } from '../../components/PageState';
import { TextField } from '../../components/fields/TextField';
import { DataGrid } from '../../components/grid/DataGrid';
import { compareDecimal } from '../../lib/money';
import { useAllowed } from '../../lib/abilities';
import { fmt, ru } from '../../i18n/ru';
import { Section, SimpleTable, Td } from '../owners/components/Fact';
import { useOwnLabels } from '../../components/LabelSwitch';
import { BatchAdDialog, CreateAdDialog, DeactivateAdDialog, EditAdDialog } from './AdDialogs';
import { AdsTracksTab } from './AdsTracksTab';
import { RecoupTermsTab } from './RecoupTermsTab';

const t = ru.ads;
const KEYS = ['isrc', 'from', 'to'] as const;
/** The API cap of one `GET /ads`; the grid pages on the client. */
const LIST_LIMIT = 5000;
type Key = (typeof KEYS)[number];
type Filter = z.input<typeof adsQuery>;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The filters of P22 from the URL (`isrc`, `from`, `to`): the period applies to every tab, the ISRC to «Расходы». */
function useAdsFilter(): [Filter, (f: Record<Key, string>) => void] {
  const [params, setParams] = useSearchParams();
  const month = (v: string | null) => (v && MONTH.test(v) ? v : undefined);
  const filter: Filter = {
    isrc: params.get('isrc') ?? undefined,
    from: month(params.get('from')),
    to: month(params.get('to')),
  };
  const apply = (next: Record<Key, string>) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      for (const k of KEYS) {
        if (next[k]) p.set(k, next[k]);
        else p.delete(k);
      }
      return p;
    });
  return [filter, apply];
}

/** The period of a money read: `from` / `to` of the filter, absent when not set. */
export const periodOf = (f: { from?: string | undefined; to?: string | undefined }) => ({
  ...(f.from ? { from: f.from } : {}),
  ...(f.to ? { to: f.to } : {}),
});

/**
 * P22 Реклама `/ads?tab=tracks|expenses|terms|bearers` (D-342): what advertising was spent, on which tracks, what the
 * artists recover, which no-recoup rules act and who bears the unrecovered part in the reports. The header totals and
 * the tab «Носители» are one `POST /money/ads/query` (no ISRC list, grain `bearer`, the period and the payer label of the
 * switch); «Треки» asks its own page.
 */
export function AdsPage() {
  const [filter, apply] = useAdsFilter();
  const [creating, setCreating] = useState<'one' | 'batch' | null>(null);
  const { labelId } = useLabel(); // the label view (D-169): the records the label pays
  const write = useWriteLabel(); // a record is written under a label: closed under «Все»
  const period = periodOf(filter);
  const totals = useQuery(adQueries.money({ grain: 'bearer', ...period }, labelId));
  const termsAllowed = useAllowed('GET /ads/recoup-terms');
  return (
    <div data-testid="ads-page" className="flex flex-col gap-4">
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton name="create-ad" op="POST /ads/apply" isDisabled={write.closed} reason={write.closed ? write.reason : undefined} onPress={() => setCreating('one')}>
              {t.create.open}
            </ActionButton>
            <ActionButton
              name="create-ads-batch"
              op="POST /ads/apply"
              variant="secondary"
              isDisabled={write.closed}
              reason={write.closed ? write.reason : undefined}
              onPress={() => setCreating('batch')}
            >
              {t.batch.open}
            </ActionButton>
          </div>
        }
      />
      <Filters key={JSON.stringify(filter)} filter={filter} onApply={apply} />
      <QueryView query={totals} money>
        {(d) => <HeaderTotals data={d} stale={totals.isFetching} period={filter} />}
      </QueryView>
      <CardTabs
        defaultTab="tracks"
        tabs={[
          { id: 'tracks', label: t.tabs.tracks, content: <AdsTracksTab period={period} labelId={labelId} /> },
          { id: 'expenses', label: t.tabs.expenses, content: <ExpensesTab filter={filter} labelId={labelId} /> },
          ...(termsAllowed ? [{ id: 'terms', label: t.tabs.terms, content: <RecoupTermsTab /> }] : []),
          {
            id: 'bearers',
            label: t.tabs.bearers,
            content: (
              <QueryView query={totals} money isEmpty={(d) => d.rows.length === 0} emptyMessage={t.bearers.empty}>
                {(d) => <BearersTable data={d} />}
              </QueryView>
            ),
          },
        ]}
      />
      {creating === 'one' ? <CreateAdDialog onClose={() => setCreating(null)} /> : null}
      {creating === 'batch' ? <BatchAdDialog onClose={() => setCreating(null)} /> : null}
    </div>
  );
}

/** The four sums of the header: the `totals` of the answer, nothing added here (R1). */
function HeaderTotals(props: { data: AdsMoneyRows; stale: boolean; period: Filter }) {
  const x = props.data.totals;
  const range = props.period.from || props.period.to ? `${props.period.from ?? '…'} — ${props.period.to ?? '…'}` : t.totals.allTime;
  const cell = (col: 'spend' | 'charged' | 'unrecovered' | 'noOwnerCharged', label: string, hint?: string) => (
    <div className="flex flex-col" data-col={col} title={hint}>
      <span className="text-xs text-muted">{label}</span>
      <span className="text-lg font-semibold">
        <Money value={x[col]} />
      </span>
    </div>
  );
  return (
    <div className="flex flex-wrap items-end gap-6 rounded-xl border border-border p-4" data-testid="ads-totals">
      {cell('spend', t.totals.spend)}
      {cell('charged', t.totals.charged)}
      {cell('unrecovered', t.totals.unrecovered)}
      {cell('noOwnerCharged', t.totals.noOwnerCharged, t.totals.noOwnerHint)}
      <span className="text-xs text-muted" data-testid="ads-totals-period">
        {fmt(t.totals.period, { range })}
      </span>
      <StaleBadge show={props.stale} />
    </div>
  );
}

/** «Носители» (grain `bearer`): the unrecovered part by who bears it in the reports, and by cause. */
function BearersTable(props: { data: AdsMoneyRows }) {
  const c = t.bearers.cols;
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-muted">{t.bearers.hint}</span>
      <SimpleTable head={[c.bearer, c.kind, c.unrecovered, c.term, c.bought, c.no_split, c.no_artist]} testId="ads-bearers">
        {props.data.rows.map((r) => (
          <tr key={`${r.bearer?.kind ?? ''}-${r.bearer?.id ?? ''}`} data-testid={`ads-bearer-${r.bearer?.kind ?? ''}-${r.bearer?.id ?? ''}`}>
            <Td col="bearer">{r.bearer?.name ?? r.bearer?.id}</Td>
            <Td col="kind">{r.bearer ? t.bearers.kinds[r.bearer.kind] : ''}</Td>
            <Td col="unrecovered">
              <Money value={r.unrecovered} />
            </Td>
            {(['term', 'bought', 'no_split', 'no_artist'] as const).map((k) => (
              <Td key={k} col={k}>
                <Money value={r.byCause?.[k]} />
              </Td>
            ))}
          </tr>
        ))}
        <tr data-testid="ads-bearers-total" className="font-medium">
          <Td>{t.bearers.total}</Td>
          <Td />
          <Td col="unrecovered">
            <Money value={props.data.totals.unrecovered} />
          </Td>
          <Td />
          <Td />
          <Td />
          <Td />
        </tr>
      </SimpleTable>
    </div>
  );
}

function Filters(props: { filter: Filter; onApply: (f: Record<Key, string>) => void }) {
  const f = t.filters;
  const [isrc, setIsrc] = useState(props.filter.isrc ?? '');
  const [from, setFrom] = useState(props.filter.from ?? '');
  const [to, setTo] = useState(props.filter.to ?? '');
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="ads-filters">
      <div className="w-40">
        <TextField name="filter-from" label={f.from} value={from} onChange={setFrom} placeholder="2026-01" />
      </div>
      <div className="w-40">
        <TextField name="filter-to" label={f.to} value={to} onChange={setTo} placeholder="2026-12" />
      </div>
      <div className="w-48">
        <TextField name="filter-isrc" label={f.isrc} value={isrc} onChange={setIsrc} />
      </div>
      <ActionButton name="ads-apply" write={false} onPress={() => props.onApply({ isrc: isrc.trim().toUpperCase(), from: from.trim(), to: to.trim() })}>
        {f.apply}
      </ActionButton>
      <ActionButton
        name="ads-reset"
        write={false}
        variant="secondary"
        onPress={() => {
          setIsrc('');
          setFrom('');
          setTo('');
          props.onApply({ isrc: '', from: '', to: '' });
        }}
      >
        {f.reset}
      </ActionButton>
    </div>
  );
}

/** «Расходы»: the records (`GET /ads`, the payer label of the switch, the ISRC and period of the filter). */
function ExpensesTab(props: { filter: Filter; labelId: string }) {
  const list = useQuery(adQueries.list({ ...props.filter, ...(props.labelId ? { label: props.labelId } : {}), limit: LIST_LIMIT }));
  return (
    <Section title={t.tabs.expenses} testId="ads-list">
      <QueryView query={list} money isEmpty={(d) => d.count === 0} emptyMessage={t.list.empty}>
        {(d) => (
          <>
            <div className="text-sm text-muted" data-testid="ads-count">
              {fmt(t.list.total, { n: d.count })}
              {d.items.length < d.count ? ` · ${fmt(t.list.shown, { shown: d.items.length, n: d.count })}` : null}
            </div>
            <AdsGrid rows={d.items} />
          </>
        )}
      </QueryView>
    </Section>
  );
}

type Dialog = { kind: 'edit' | 'deactivate'; ad: AdView };
type P = { data?: AdView };

function AdsGrid(props: { rows: AdView[] }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const own = useOwnLabels();
  const columns = useMemo(() => {
    const names = new Map(own.map((l) => [l.id, l.name]));
    return adColumns(setDialog, (id) => (id ? (names.get(id) ?? id) : t.noPayer));
  }, [own]);
  return (
    <>
      <OperatorNotice />
      <DataGrid rowData={props.rows} columnDefs={columns} getRowId={(a) => a.id} rowTestId={(a) => `ad-${a.id}`} autoHeight pageSize={100} gridStateKey="grid" />
      {dialog?.kind === 'edit' ? <EditAdDialog ad={dialog.ad} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'deactivate' ? <DeactivateAdDialog ad={dialog.ad} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

/** The payer (D-169) and, when the income of the ISRC sits in another book that month, that book. */
const payerText = (ad: AdView, nameOf: (id: string | null) => string) => {
  const book = ad.allocation?.incomeBookLabelName;
  const payer = nameOf(ad.labelId);
  return book && ad.allocation?.incomeBookLabelId !== ad.labelId ? `${payer} (${fmt(t.bookOf, { book })})` : payer;
};

const statusText = (ad: AdView) => (ad.active ? (ad.allocation ? t.status[ad.allocation.status] : '') : t.inactive);

function adColumns(open: (d: Dialog) => void, nameOf: (id: string | null) => string): ColDef<AdView>[] {
  const c = t.cols;
  return [
    {
      colId: 'month',
      headerName: c.month,
      minWidth: 90,
      maxWidth: 110,
      valueGetter: (p) => p.data?.month,
      cellRenderer: (p: P) => (p.data ? <EntityLink kind="ad" id={p.data.id} label={p.data.month} /> : null),
    },
    {
      colId: 'isrc',
      headerName: c.isrc,
      minWidth: 140,
      valueGetter: (p) => p.data?.isrc,
      cellRenderer: (p: P) => (p.data ? <EntityLink kind="isrc" id={p.data.isrc} label={p.data.isrc} /> : null),
    },
    {
      colId: 'amount',
      headerName: c.amount,
      minWidth: 110,
      filter: false,
      comparator: compareDecimal,
      valueGetter: (p) => (p.data ? p.data.amount : ''),
      cellRenderer: (p: P) => (p.data ? <span data-col="amount"><Money value={p.data.amount} /></span> : null),
    },
    {
      colId: 'status',
      headerName: c.status,
      minWidth: 120,
      valueGetter: (p) => (p.data ? statusText(p.data) : ''),
      cellRenderer: (p: P) =>
        p.data ? (
          <span data-col="status" data-value={p.data.allocation?.status ?? 'inactive'} className={p.data.active ? '' : 'text-danger'}>
            {statusText(p.data)}
          </span>
        ) : null,
    },
    {
      colId: 'label',
      headerName: c.label,
      minWidth: 140,
      valueGetter: (p) => (p.data ? payerText(p.data, nameOf) : ''),
      cellRenderer: (p: P) => (p.data ? <span data-col="payer" data-label-id={p.data.labelId}>{payerText(p.data, nameOf)}</span> : null),
    },
    {
      colId: 'artists',
      headerName: c.artists,
      minWidth: 220,
      flex: 2,
      wrapText: true,
      autoHeight: true,
      sortable: false,
      valueGetter: (p) => p.data?.allocation?.parts.map((x) => x.pseudonym).join(', ') ?? '',
      cellRenderer: (p: P) => (
        <span className="flex flex-col py-1 text-xs leading-tight" data-col="artists">
          {(p.data?.allocation?.parts ?? []).map((x) => (
            <span key={x.artistId} data-testid={`ad-part-${x.artistId}`}>
              <EntityLink kind="artist" id={x.artistId} label={x.pseudonym} /> · <Money value={x.recovered} />
            </span>
          ))}
        </span>
      ),
    },
    {
      colId: 'unrecovered',
      headerName: c.unrecovered,
      minWidth: 120,
      filter: false,
      comparator: compareDecimal,
      valueGetter: (p) => p.data?.allocation?.unrecovered ?? '',
      cellRenderer: (p: P) => (p.data?.allocation ? <span data-col="unrecovered"><Money value={p.data.allocation.unrecovered} /></span> : null),
    },
    {
      colId: 'actions',
      headerName: c.actions,
      minWidth: 220,
      autoHeight: true,
      sortable: false,
      filter: false,
      cellRenderer: (p: P) =>
        p.data?.active ? (
          <div className="flex flex-wrap items-center gap-1 py-1">
            <ActionButton name="ad-edit" op="PATCH /ads/:id" variant="secondary" compact onPress={() => p.data && open({ kind: 'edit', ad: p.data })}>
              {t.edit.open}
            </ActionButton>
            <ActionButton name="ad-deactivate" op="POST /ads/:id/deactivate" variant="danger" compact onPress={() => p.data && open({ kind: 'deactivate', ad: p.data })}>
              {t.deactivate.open}
            </ActionButton>
          </div>
        ) : null,
    },
    { colId: 'comment', headerName: c.comment, minWidth: 140, tooltipValueGetter: (p) => p.data?.comment, valueGetter: (p) => p.data?.comment },
  ];
}
