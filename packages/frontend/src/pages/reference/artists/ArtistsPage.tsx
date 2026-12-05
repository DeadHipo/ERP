import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
import { statusLabel } from '../../../components/StatusChip';
import { PreviewOverlay } from '../../../components/preview/EntityPanel';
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
import { ArtistPreview } from './ArtistPreview';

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
const sortOf = (colId: string | undefined): 'pseudonym' | 'owner' | 'tracks' => (colId === 'tracks' ? colId : 'pseudonym');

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
  // the rows on the screen in their order: the panel moves to the neighbours
  const [shown, setShown] = useState<readonly Row[]>([]);
  const onVisibleRowsChanged = useCallback((rows: Row[]) => {
    const next = rows.map((r) => r.id).sort();
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
    setShown((prev) => (prev.map((r) => r.id).join(',') === rows.map((r) => r.id).join(',') ? prev : rows));
  }, []);
  // D-337: the panel of a pseudonym (`?open=<id>`): its tracks with their money for the period and the sublabel
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const neighbour = (id: string, by: -1 | 1) => {
    const i = shown.findIndex((r) => r.id === id);
    return i < 0 ? undefined : shown[i + by];
  };
  const step = (by: -1 | 1) => {
    const target = neighbour(openRef.current, by);
    if (target === undefined) return;
    openRef.current = target.id;
    setOpen(target.id);
  };
  const openRow = shown.find((r) => r.id === open);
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
      <PreviewOverlay open={open !== '' && openRow !== undefined} onClose={() => setOpen('')} label={t.previewLabel}>
        {openRow ? (
          <ArtistPreview
            key={openRow.id}
            artist={openRow}
            period={period}
            sublabelId={sublabel}
            onClose={() => setOpen('')}
            onPrev={neighbour(open, -1) ? () => step(-1) : undefined}
            onNext={neighbour(open, 1) ? () => step(1) : undefined}
          />
        ) : null}
      </PreviewOverlay>
      <PageMoney.Provider value={moneyOfPage}>
        <div data-testid="artists-grid">
          <DataGrid
            source={source}
            columnDefs={COLUMNS}
            getRowId={(r) => r.id}
            rowTestId={(r) => `artist-${r.id}`}
            gridStateKey="grid"
            rowHeight={52}
            onVisibleRowsChanged={onVisibleRowsChanged}
            openKey={open || null}
            onOpen={onOpen}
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

/**
 * The columns of P11 (D-337): the pseudonym (its owner under it), the tracks and the sum of the period; the pseudonym and
 * the tracks sort on the server, the sum does not (it is of the page). B and C apart are in the panel and the csv.
 */
const COLUMNS: ColDef<Row>[] = [
  {
    colId: 'pseudonym',
    headerName: t.cols.pseudonym,
    minWidth: 220,
    flex: 2,
    valueGetter: (p) => p.data?.pseudonym,
    cellRenderer: (p: P) =>
      p.data ? (
        <span className="flex flex-col leading-tight" data-testid={`artist-pseudonym-${p.data.id}`}>
          <EntityLink kind="artist" id={p.data.id} label={p.data.pseudonym} />
          <span className="truncate text-xs text-muted" data-testid={`artist-owner-${p.data.id}`} data-owner={p.data.owner?.id ?? ''}>
            {p.data.owner?.name ?? ru.reference.common.none}
          </span>
        </span>
      ) : null,
  },
  {
    colId: 'tracks',
    headerName: t.cols.tracks,
    minWidth: 100,
    maxWidth: 140,
    valueGetter: (p) => p.data?.tracks,
    cellRenderer: (p: P) => (p.data ? <span data-col="tracks">{p.data.tracks}</span> : null),
  },
  {
    colId: 'total',
    headerName: t.cols.sum,
    headerTooltip: t.totalHint,
    sortable: false,
    minWidth: 150,
    valueGetter: (p) => p.data?.id,
    cellRenderer: (p: P) => (p.data ? <MoneyCell id={p.data.id} col="total" /> : null),
  },
];
