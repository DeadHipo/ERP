import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { ArtistListItem, MasterRow } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import type { ApiError } from '../../../api/client';
import { catalog } from '../../../api/catalog';
import { artistQueries } from '../../../api/queries/artists';
import { useMasterRows } from '../../../api/queries/money';
import { sublabelQueries } from '../../../api/queries/sublabels';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { PageHeader } from '../../../components/PageHeader';
import { PageState, StaleBadge } from '../../../components/PageState';
import { StatusChip, statusLabel } from '../../../components/StatusChip';
import { DataGrid, type GridSource } from '../../../components/grid/DataGrid';
import { SelectField } from '../../../components/fields/SelectField';
import { TextField } from '../../../components/fields/TextField';
import { SearchInput } from '../../../components/fields/SearchInput';
import { notifyError, notifySuccess } from '../../../components/toast';
import { useLabel } from '../../../lib/label';
import { saveCsv } from '../../../lib/download';
import { fmt, ru } from '../../../i18n/ru';
import { useUrlParam } from '../../catalog/components/url';
import { CreateArtistDialog } from './CreateArtistDialog';

const t = ru.reference.artists;
const STATUSES = ['no_owner', 'unconfirmed', 'confirmed'] as const;
type Status = (typeof STATUSES)[number];
const MONTH = /^\d{4}-\d{2}$/;
/** The page size of the export: the catalog's cap. */
const EXPORT_PAGE = 500;

type Row = ArtistListItem;
type MoneyCol = 'earned' | 'waiting' | 'total';
/** The money columns and the field of the master row each reads (D-336): B, C, B + C of the pseudonym. */
const MONEY_FIELD: Record<MoneyCol, 'B' | 'C' | 'net'> = { earned: 'B', waiting: 'C', total: 'net' };

/** The master money of the rows on the screen (D-336): `rows` undefined while it is asked; an id asked without a row earned nothing. */
const PageMoney = createContext<{ asked: ReadonlySet<string>; rows: Map<string, MasterRow> | undefined }>({ asked: new Set(), rows: undefined });

/** The server's order of a grid column (D-336); a column the server cannot sort is not sortable. */
const sortOf = (colId: string | undefined): 'pseudonym' | 'owner' | 'tracks' => (colId === 'owner' || colId === 'tracks' ? colId : 'pseudonym');

/**
 * P11 «Псевдонимы» `/artists?q&status&sublabel&from&to` (D-336), as the catalogs of the tracks and the releases: the rows
 * are one page of `GET /artists/catalog` (found, filtered and sorted by the server; the page, its size and the order
 * live in `?grid=`), their master money is one `POST /money/master/query` (scope artists = the ISRCs of the reach of the
 * pseudonyms on the screen, grain artist = the own B and C of each after the splits, the carves and the buyouts) for
 * the report months «с — по» (none = all the time) and, with a sublabel, only the units of its terms. «Выгрузить CSV»
 * writes every row of the filters with its money. The balance of a pseudonym (recouped, ads, paid) is its card (P12).
 */
export function ArtistsPage() {
  const [q, setQ] = useUrlParam('q');
  const [status, setStatus] = useUrlParam('status');
  const [sublabel, setSublabel] = useUrlParam('sublabel');
  const [from, setFrom] = useUrlParam('from');
  const [to, setTo] = useUrlParam('to');
  const [creating, setCreating] = useState(false);
  const { labelId } = useLabel();
  const sublabels = useQuery(sublabelQueries.list());
  const statusValue: '' | Status = (STATUSES as readonly string[]).includes(status) ? (status as Status) : '';
  // the search goes to the server after a pause of typing
  const [askedQ, setAskedQ] = useState(q.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAskedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  // a month half typed is not asked
  const period = useMemo(
    () => ({ ...(MONTH.test(from) ? { from } : {}), ...(MONTH.test(to) ? { to } : {}) }),
    [from, to],
  );
  const queryClient = useQueryClient();
  const [total, setTotal] = useState<number | null>(null);
  const source = useMemo<GridSource<Row>>(
    () => ({
      key: JSON.stringify([labelId, askedQ, statusValue, sublabel]),
      fetch: async ({ offset, limit, sort }) => {
        const page = await queryClient.fetchQuery(
          artistQueries.catalog({ labelId, q: askedQ, status: statusValue, sublabel, sort: sortOf(sort?.[0]), dir: sort?.[1] ?? 'asc', limit, offset }),
        );
        setTotal(page.total);
        return { rows: page.items, total: page.total };
      },
    }),
    [queryClient, labelId, askedQ, statusValue, sublabel],
  );
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onVisibleRowsChanged = useCallback((rows: Row[]) => {
    const next = rows.map((r) => r.id).sort();
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
  }, []);
  const pageMoney = useMasterRows({ kind: 'artists', ids: [...visible] }, 'artist', {
    period,
    ...(sublabel ? { sublabelId: sublabel } : {}),
    enabled: visible.length > 0,
  });
  const moneyOfPage = useMemo(
    () => ({
      asked: new Set(visible),
      rows: pageMoney.data ? new Map(pageMoney.data.rows.map((r) => [r.artistId ?? '', r])) : undefined,
    }),
    [visible, pageMoney.data],
  );
  const exportCsv = useMutation({
    mutationFn: async () => {
      // every row of the filters (the catalog by pages of 500) and the money of every pseudonym in one calculation
      const rows: Row[] = [];
      for (let offset = 0; ; offset += EXPORT_PAGE) {
        const page = await api.artists.catalog({
          ...(labelId ? { label: labelId } : {}),
          ...(askedQ ? { q: askedQ } : {}),
          ...(statusValue ? { status: statusValue } : {}),
          ...(sublabel ? { sublabel } : {}),
          limit: EXPORT_PAGE,
          offset,
        });
        rows.push(...page.items);
        if (rows.length >= page.total || page.items.length === 0) break;
      }
      const money = await catalog.masterRows(
        { scope: { kind: 'artists' }, grain: 'artist', ...(period.from || period.to ? { period } : {}), ...(sublabel ? { sublabelId: sublabel } : {}) },
        labelId,
      );
      const byId = new Map(money.rows.map((r) => [r.artistId ?? '', r]));
      return csvOf(rows, byId, { period, sublabel: sublabels.data?.find((s) => s.id === sublabel)?.name ?? '' });
    },
    onSuccess: (r) => {
      saveCsv(r.fileName, r.text);
      notifySuccess(fmt(t.exported, { name: r.fileName }));
    },
    onError: (e) => notifyError(e as ApiError),
  });
  const periodText = period.from || period.to ? fmt(t.periodOf, { from: period.from ?? '…', to: period.to ?? '…' }) : t.allTime;
  return (
    <div data-testid="artists-page">
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        toolbar={
          <>
            <Link to="/artists/duplicates" className="text-sm text-accent hover:underline" data-testid="link-duplicates">
              {t.duplicatesLink}
            </Link>
            <ActionButton name="create-artist" op="POST /artists" onPress={() => setCreating(true)}>
              {t.create}
            </ActionButton>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="w-72">
          <SearchInput name="artists-q" label={ru.common.search} placeholder={t.q} value={q} onChange={setQ} />
        </div>
        <div className="w-48">
          <SelectField
            name="artists-status"
            label={t.status}
            value={statusValue || 'all'}
            onChange={(v) => setStatus(v === 'all' ? '' : v)}
            options={[{ id: 'all', label: ru.reference.common.all }, ...STATUSES.map((s) => ({ id: s, label: statusLabel('artistStatus', s) }))]}
          />
        </div>
        <div className="w-52">
          <SelectField
            name="artists-sublabel"
            label={t.sublabel}
            value={sublabel || 'all'}
            onChange={(v) => setSublabel(v === 'all' ? '' : v)}
            options={[{ id: 'all', label: ru.reference.common.all }, ...(sublabels.data ?? []).map((s) => ({ id: s.id, label: s.name }))]}
          />
        </div>
        <div className="w-40">
          <TextField name="artists-from" label={t.from} type="month" value={from} onChange={setFrom} />
        </div>
        <div className="w-40">
          <TextField name="artists-to" label={t.to} type="month" value={to} onChange={setTo} />
        </div>
        <ActionButton
          name="artists-export"
          write={false}
          op="GET /artists/catalog"
          variant="secondary"
          isPending={exportCsv.isPending}
          onPress={() => exportCsv.mutate()}
        >
          {t.export}
        </ActionButton>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
        {total !== null ? <span data-testid="artists-count">{fmt(ru.reference.common.count, { n: total })}</span> : null}
        <span data-testid="artists-period">{periodText}</span>
        <span>{t.moneyNote}</span>
        <StaleBadge show={pageMoney.isFetching} />
      </div>
      {pageMoney.isError && pageMoney.data === undefined ? (
        <div data-testid="artists-money-error" className="mb-2">
          <PageState variant="error" error={pageMoney.error} onRetry={() => void pageMoney.refetch()} />
        </div>
      ) : null}
      <PageMoney.Provider value={moneyOfPage}>
        <div data-testid="artists-grid">
          <DataGrid
            source={source}
            columnDefs={COLUMNS}
            getRowId={(r) => r.id}
            rowTestId={(r) => `artist-${r.id}`}
            gridStateKey="grid"
            onVisibleRowsChanged={onVisibleRowsChanged}
          />
        </div>
      </PageMoney.Provider>
      {creating ? <CreateArtistDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/** The csv of the export (D-336): `;`, every field quoted, money as the server's exact strings. */
function csvOf(rows: readonly Row[], money: ReadonlyMap<string, MasterRow>, f: { period: { from?: string; to?: string }; sublabel: string }) {
  const c = t.cols;
  const quote = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const header = [c.pseudonym, c.owner, c.status, c.tracks, c.earned, c.waiting, c.total, t.csvMonths];
  const lines = rows.map((r) => {
    const m = money.get(r.id);
    return [
      r.pseudonym,
      r.owner?.name ?? '',
      statusLabel('artistStatus', r.status),
      r.tracks,
      m?.sums.B ?? '0',
      m?.sums.C ?? '0',
      m?.sums.net ?? '0',
      m?.months ? `${m.months.from}…${m.months.to}` : '',
    ]
      .map(quote)
      .join(';');
  });
  const span = `${f.period.from ?? 'начало'}_${f.period.to ?? 'сейчас'}`;
  const fileName = `псевдонимы_мастер_${span}${f.sublabel ? `_${f.sublabel}` : ''}.csv`;
  return { fileName, text: `\uFEFF${[header.map(quote).join(';'), ...lines].join('\r\n')}\r\n` };
}

type P = { data?: Row };

/**
 * A money cell of the master money of the page (D-336): «…» while it is asked, «—» for a pseudonym without an
 * allocation in the period (and the sublabel), else the amount.
 */
function MoneyCell({ id, col }: { id: string; col: MoneyCol }) {
  const money = useContext(PageMoney);
  if (!money.asked.has(id) || money.rows === undefined)
    return (
      <span data-col={col} data-testid="money-pending" className="text-muted">
        {t.moneyPending}
      </span>
    );
  const row = money.rows.get(id);
  return (
    <span data-col={col} data-no-money={row === undefined ? 'true' : undefined} className={col === 'total' ? 'font-medium' : undefined}>
      <Money value={row ? row.sums[MONEY_FIELD[col]] : null} />
    </span>
  );
}

const money = (colId: MoneyCol, headerName: string, headerTooltip: string): ColDef<Row> => ({
  colId,
  headerName,
  headerTooltip,
  sortable: false,
  minWidth: 140,
  wrapHeaderText: true,
  autoHeaderHeight: true,
  valueGetter: (p) => p.data?.id,
  cellRenderer: (p: P) => (p.data ? <MoneyCell id={p.data.id} col={colId} /> : null),
});
const count = (colId: 'tracks' | 'contracts' | 'undocumented', headerName: string, headerTooltip?: string, sortable = false): ColDef<Row> => ({
  colId,
  headerName,
  headerTooltip: headerTooltip ?? headerName,
  minWidth: 100,
  maxWidth: 140,
  sortable,
  valueGetter: (p) => p.data?.[colId],
  cellRenderer: (p: P) =>
    p.data ? (
      <span data-col={colId} className={colId === 'undocumented' && p.data.undocumented > 0 ? 'text-warning' : undefined}>
        {p.data[colId]}
      </span>
    ) : null,
});

/** The columns of P11 (D-336): the pseudonym, owner and tracks sort on the server; the money does not sort (it is of the page). */
const COLUMNS: ColDef<Row>[] = [
  {
    colId: 'pseudonym',
    headerName: t.cols.pseudonym,
    minWidth: 180,
    valueGetter: (p) => p.data?.pseudonym,
    cellRenderer: (p: P) =>
      p.data ? (
        <span data-testid={`artist-pseudonym-${p.data.id}`}>
          <EntityLink kind="artist" id={p.data.id} label={p.data.pseudonym} />
          {p.data.previousIds > 0 ? (
            <span className="ml-2 text-xs text-muted" title={t.mergedHint} data-testid={`artist-merged-${p.data.id}`}>
              {fmt(t.merged, { n: p.data.previousIds })}
            </span>
          ) : null}
        </span>
      ) : null,
  },
  {
    colId: 'owner',
    headerName: t.cols.owner,
    minWidth: 170,
    valueGetter: (p) => p.data?.owner?.name ?? '',
    cellRenderer: (p: P) =>
      p.data ? (
        <span data-testid={`artist-owner-${p.data.id}`} data-owner={p.data.owner?.id ?? ''}>
          {p.data.owner ? <EntityLink kind="owner" id={p.data.owner.id} label={p.data.owner.name} /> : <span className="text-muted">{ru.reference.common.none}</span>}
        </span>
      ) : null,
  },
  {
    colId: 'status',
    headerName: t.cols.status,
    minWidth: 140,
    maxWidth: 170,
    sortable: false,
    valueGetter: (p) => (p.data ? statusLabel('artistStatus', p.data.status) : ''),
    cellRenderer: (p: P) => (p.data ? <StatusChip kind="artistStatus" value={p.data.status} /> : null),
  },
  count('tracks', t.cols.tracks, undefined, true),
  {
    colId: 'rules',
    headerName: t.cols.rules,
    headerTooltip: t.rulesHint,
    minWidth: 130,
    maxWidth: 160,
    sortable: false,
    valueGetter: (p) => (p.data ? `${p.data.splitRows} / ${p.data.participations}` : ''),
    cellRenderer: (p: P) =>
      p.data ? (
        <span data-col="rules">
          <span data-col="splitRows">{p.data.splitRows}</span> / <span data-col="participations">{p.data.participations}</span>
        </span>
      ) : null,
  },
  count('contracts', t.cols.contracts),
  count('undocumented', t.cols.undocumented, t.undocumentedHint),
  money('earned', t.cols.earned, t.earnedHint),
  money('waiting', t.cols.waiting, t.waitingHint),
  money('total', t.cols.total, t.totalHint),
];
