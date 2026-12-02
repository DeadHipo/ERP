import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { BuyoutDealListItem } from '@erp/shared/api-responses';
import { BUYOUT_DEAL_STATES, type BuyoutDealState } from '@erp/shared/buyouts';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { Money } from '../../../components/Money';
import { PageHeader } from '../../../components/PageHeader';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { SelectField } from '../../../components/fields/SelectField';
import { formatDateTime } from '../../../lib/datetime';
import { ru } from '../../../i18n/ru';
import { centsToText } from '../../owners/components/cents';
import { CreateDealDialog } from './dialogs';

const t = ru.buyouts;
const ALL = 'all';

/**
 * P38 «Выкупы» `/buyouts` (D-322): the registry of the buyouts of the master (`GET /buyouts`), filtered by state and
 * owner; a deal opens its card (P39); «Новая сделка» creates one (`POST /buyouts`) and opens it.
 */
export function BuyoutsPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<string>(ALL);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const query = {
    ...(state !== ALL ? { state: state as BuyoutDealState } : {}),
    ...(ownerId ? { ownerId } : {}),
  };
  const list = useQuery(buyoutQueries.list(query));
  const columns = useMemo<ColDef<BuyoutDealListItem>[]>(
    () => [
      {
        colId: 'deal',
        headerName: t.cols.deal,
        valueGetter: (p) => p.data?.createdAt,
        cellRenderer: (p: { data?: BuyoutDealListItem }) =>
          p.data ? (
            <Link to={`/buyouts/${encodeURIComponent(p.data.id)}`} className="text-accent underline" data-testid={`buyout-link-${p.data.id}`}>
              {formatDateTime(p.data.createdAt)}
            </Link>
          ) : null,
      },
      {
        colId: 'owner',
        headerName: t.cols.owner,
        valueGetter: (p) => p.data?.ownerName ?? p.data?.ownerId,
        cellRenderer: (p: { data?: BuyoutDealListItem }) =>
          p.data ? <EntityLink kind="owner" id={p.data.ownerId} label={p.data.ownerName ?? p.data.ownerId} /> : null,
      },
      {
        colId: 'state',
        headerName: t.cols.state,
        valueGetter: (p) => (p.data ? t.dealState[p.data.state] : ''),
      },
      { colId: 'document', headerName: t.cols.document, valueGetter: (p) => (p.data ? (p.data.documentTitle ?? t.noDocument) : '') },
      { colId: 'items', headerName: t.cols.items, valueGetter: (p) => p.data?.activeItemCount },
      { colId: 'pseudonyms', headerName: t.cols.pseudonyms, valueGetter: (p) => p.data?.pseudonyms.join(', ') },
      { colId: 'isrcs', headerName: t.cols.isrcs, valueGetter: (p) => p.data?.isrcs.join(', ') },
      {
        colId: 'price',
        headerName: t.cols.price,
        sortable: false,
        cellRenderer: (p: { data?: BuyoutDealListItem }) => (p.data ? <Money value={centsToText(p.data.priceCents)} /> : null),
      },
    ],
    [],
  );
  return (
    <div data-testid="buyouts-page">
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        toolbar={
          <ActionButton name="create-buyout" op="POST /buyouts" onPress={() => setCreating(true)}>
            {t.create}
          </ActionButton>
        }
      />
      <div className="mb-3 grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          name="buyouts-state"
          label={t.filters.state}
          value={state}
          onChange={setState}
          options={[{ id: ALL, label: t.filters.all }, ...BUYOUT_DEAL_STATES.map((s) => ({ id: s, label: t.dealState[s] }))]}
        />
        <EntityPicker name="buyouts-owner" label={t.filters.owner} kind="owners" value={ownerId} onChange={(id) => setOwnerId(id)} />
      </div>
      <QueryView query={list}>
        {(data) =>
          data.items.length === 0 ? (
            <p className="text-sm text-muted" data-testid="buyouts-none">
              {t.none}
            </p>
          ) : (
            <DataGrid
              rowData={data.items}
              columnDefs={columns}
              getRowId={(r) => r.id}
              rowTestId={(r) => `buyout-deal-${r.id}`}
              rowAttributes={(r) => ({ 'data-state': r.state })}
              autoHeight
            />
          )
        }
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
