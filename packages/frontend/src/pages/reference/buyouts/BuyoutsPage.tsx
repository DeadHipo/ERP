import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import { PlusIcon } from '@heroicons/react/24/outline';
import type { BuyoutDealListItem } from '@erp/shared/api-responses';
import { BUYOUT_DEAL_STATES, type BuyoutDealState } from '@erp/shared/buyouts';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { ActionButton } from '../../../components/ActionButton';
import { Money } from '../../../components/Money';
import { PageHeader } from '../../../components/PageHeader';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { SearchInput } from '../../../components/fields/SearchInput';
import { SelectField } from '../../../components/fields/SelectField';
import { formatDateTime } from '../../../lib/datetime';
import { ru } from '../../../i18n/ru';
import { centsToText } from '../../owners/components/cents';
import { useUrlParam } from '../../catalog/components/url';
import { CreateDealDialog } from './dialogs';

const t = ru.buyouts;
const ALL = 'all';

/** The colour of a deal's state in the grid. */
const STATE_CLASS: Record<BuyoutDealState, string> = {
  active: 'text-success',
  waiting_document: 'text-warning',
  inactive_document: 'text-danger',
  cancelled: 'text-muted',
};

/** The text of a deal the search looks in: the owner, the document, the pseudonyms and the ISRCs. */
const searchText = (d: BuyoutDealListItem) =>
  [d.ownerName ?? d.ownerId, d.documentTitle ?? '', ...d.pseudonyms, ...d.isrcs].join(' ').toLowerCase();

/**
 * P38 «Выкупы» `/buyouts?q&state` (D-322; the look of P5 / P7 / P15, D-332): the registry of the buyouts of the master
 * (`GET /buyouts`, the state on the server), the toolbar of the catalog (the round «Новая сделка», the search over the
 * loaded deals: owner, document, pseudonym, ISRC; the state without a visible label); a row or its chevron opens the
 * deal card (P39).
 */
export function BuyoutsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useUrlParam('q');
  const [state, setState] = useUrlParam('state');
  const [creating, setCreating] = useState(false);
  const list = useQuery(buyoutQueries.list(state && state !== ALL ? { state: state as BuyoutDealState } : {}));
  const onOpen = useCallback((id: string | null) => {
    if (id) void navigate(`/buyouts/${encodeURIComponent(id)}`);
  }, [navigate]);
  const needle = q.trim().toLowerCase();
  return (
    <div data-testid="buyouts-page">
      <PageHeader title={t.title} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ActionButton name="create-buyout" op="POST /buyouts" icon={<PlusIcon className="size-4" />} onPress={() => setCreating(true)}>
          {t.create}
        </ActionButton>
        <SearchInput name="buyouts-q" label={ru.common.search} placeholder={t.qPlaceholder} value={q} onChange={setQ} />
        <div className="w-56">
          <SelectField
            name="buyouts-state"
            label={t.filters.state}
            hideLabel
            value={state || ALL}
            onChange={(v) => setState(v === ALL ? '' : v)}
            options={[{ id: ALL, label: t.filters.all }, ...BUYOUT_DEAL_STATES.map((s) => ({ id: s, label: t.dealState[s] }))]}
          />
        </div>
      </div>
      <QueryView query={list}>
        {(data) => {
          const rows = needle === '' ? data.items : data.items.filter((d) => searchText(d).includes(needle));
          return rows.length === 0 ? (
            <p className="text-sm text-muted" data-testid="buyouts-none">
              {t.none}
            </p>
          ) : (
            <DataGrid
              rowData={rows}
              columnDefs={COLUMNS}
              getRowId={(r) => r.id}
              rowTestId={(r) => `buyout-deal-${r.id}`}
              rowAttributes={(r) => ({ 'data-state': r.state })}
              gridStateKey="grid"
              rowHeight={60}
              openKey={null}
              onOpen={onOpen}
            />
          );
        }}
      </QueryView>
      {creating ? (
        <CreateDealDialog
          onClose={(dealId) => {
            setCreating(false);
            if (dealId) void navigate(`/buyouts/${encodeURIComponent(dealId)}`);
          }}
        />
      ) : null}
    </div>
  );
}

const c = t.cols;

/** As the server-paged grids of P5 / P7 (D-262): no column filters (the search above does it), the cells centred. */
const LOOK: ColDef<BuyoutDealListItem> = { filter: false, cellStyle: { display: 'flex', alignItems: 'center' } };

const COLUMNS: ColDef<BuyoutDealListItem>[] = ([
  {
    colId: 'deal',
    headerName: c.deal,
    minWidth: 260,
    flex: 2,
    valueGetter: (p) => p.data?.ownerName ?? p.data?.ownerId,
    cellRenderer: (p: { data?: BuyoutDealListItem }) => (p.data ? <DealCell deal={p.data} /> : null),
  },
  {
    colId: 'pseudonyms',
    headerName: c.pseudonyms,
    minWidth: 180,
    flex: 2,
    valueGetter: (p) => p.data?.pseudonyms.join(', '),
    cellRenderer: (p: { data?: BuyoutDealListItem }) =>
      p.data ? (
        <span className="block min-w-0 truncate" title={p.data.pseudonyms.join(', ')}>
          {p.data.pseudonyms.join(', ') || '—'}
        </span>
      ) : null,
  },
  { colId: 'items', headerName: c.tracks, maxWidth: 110, valueGetter: (p) => p.data?.activeItemCount },
  {
    colId: 'state',
    headerName: c.state,
    minWidth: 150,
    valueGetter: (p) => (p.data ? t.dealState[p.data.state] : ''),
    cellRenderer: (p: { data?: BuyoutDealListItem }) =>
      p.data ? (
        <span data-col="state" className={STATE_CLASS[p.data.state]}>
          {t.dealState[p.data.state]}
        </span>
      ) : null,
  },
  {
    colId: 'price',
    headerName: c.price,
    minWidth: 120,
    sortable: false,
    cellRenderer: (p: { data?: BuyoutDealListItem }) => (p.data ? <Money value={centsToText(p.data.priceCents)} /> : null),
  },
] satisfies ColDef<BuyoutDealListItem>[]).map((col) => ({ ...LOOK, ...col }));

/** The owner as the link to the deal, under it the document (or «ждёт договора») and the date the deal was created. */
function DealCell({ deal }: { deal: BuyoutDealListItem }) {
  return (
    <span className="flex min-w-0 flex-col leading-tight">
      <Link
        to={`/buyouts/${encodeURIComponent(deal.id)}`}
        className="truncate text-accent hover:underline"
        data-testid={`buyout-link-${deal.id}`}
        onClick={(e) => e.stopPropagation()}
      >
        {deal.ownerName ?? deal.ownerId}
      </Link>
      <span className="truncate text-xs text-muted" data-testid={`buyout-subtitle-${deal.id}`}>
        {[deal.documentTitle ?? t.noDocument, formatDateTime(deal.createdAt).slice(0, 10)].join(' · ')}
      </span>
    </span>
  );
}
