import { useMemo } from 'react';
import type { ColDef } from 'ag-grid-community';
import type { PayableItem } from '@erp/shared/api-responses';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { StatusChip } from '../../components/StatusChip';
import { DataGrid } from '../../components/grid/DataGrid';
import { compareDecimal } from '../../lib/money';
import { ru } from '../../i18n/ru';
import { GateChip } from './OwnersPage';

const t = ru.money.owners;

/** A row of «Выплаты» (D-365): one pseudonym with its own position and gate; its owner is the legal side. */
type Row = PayableItem['artists'][number] & Pick<PayableItem, 'ownerId' | 'status' | 'blockingPayouts'> & { ownerName: string };

/** The candidates of a payables answer: the pseudonyms that can be paid now or are blocked by an unproved payout, the largest first. */
export function candidatesOf(items: readonly PayableItem[]): Row[] {
  return items
    .flatMap((i) => i.artists.map((a): Row => ({ ...a, ownerId: i.ownerId, ownerName: i.name, status: i.status, blockingPayouts: i.blockingPayouts })))
    .filter((r) => r.payout.allowed || r.payout.reason === 'payout_blocked')
    .sort((a, b) =>
      a.payout.amountCents === b.payout.amountCents ? a.pseudonym.localeCompare(b.pseudonym) : a.payout.amountCents > b.payout.amountCents ? -1 : 1,
    );
}

/** The owners whose own position (no pseudonym) holds money: shown beside the candidates, never paid until named (D-362). */
export function unnamedOf(items: readonly PayableItem[]): PayableItem[] {
  return items.filter((i) => compareDecimal(i.unnamedPosition, '0') > 0);
}

/**
 * The view Выплаты of P9 (D-365): a row per pseudonym, never per owner. Every number is the backend's (the position
 * and the gate of the payout of that pseudonym, `GET /owners/payables`); the screen only lists them.
 */
export function PayoutCandidates(props: { items: readonly PayableItem[] }) {
  const rows = useMemo(() => candidatesOf(props.items), [props.items]);
  const unnamed = useMemo(() => unnamedOf(props.items), [props.items]);
  const columns = useMemo(() => payoutColumns(), []);
  return (
    <div className="flex flex-col gap-3">
      {rows.length > 0 ? (
        <DataGrid
          key="payouts"
          rowData={rows}
          columnDefs={columns}
          getRowId={(r) => r.artistId}
          rowTestId={(r) => `payout-artist-${r.artistId}`}
          gridStateKey="grid"
        />
      ) : (
        <p className="text-sm text-muted" data-testid="payouts-empty">
          {t.payoutsEmpty}
        </p>
      )}
      {unnamed.length > 0 ? (
        <section className="rounded-lg border border-warning/40 p-3 text-sm" data-testid="payouts-unnamed">
          <h3 className="font-semibold">{t.unnamedTitle}</h3>
          <p className="mb-2 text-xs text-muted">{t.unnamedText}</p>
          <ul className="flex flex-col gap-1">
            {unnamed.map((i) => (
              <li key={i.ownerId} className="flex items-center gap-3" data-testid={`payout-unnamed-${i.ownerId}`}>
                <EntityLink kind="owner" id={i.ownerId} label={i.name} />
                <span data-col="unnamed">
                  <Money value={i.unnamedPosition} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

type P = { data?: Row };
const money = (colId: 'position' | 'earned' | 'waiting' | 'recouped', headerName: string): ColDef<Row> => ({
  colId,
  headerName,
  filter: false,
  minWidth: 150,
  headerTooltip: headerName,
  wrapHeaderText: true,
  autoHeaderHeight: true,
  comparator: compareDecimal,
  valueGetter: (p) => p.data?.[colId],
  cellRenderer: (p: P) =>
    p.data ? (
      <span data-col={colId}>
        <Money value={p.data[colId]} />
      </span>
    ) : null,
});

function payoutColumns(): ColDef<Row>[] {
  const c = t.cols;
  const pc = t.payoutCols;
  return [
    {
      colId: 'name',
      headerName: pc.pseudonym,
      minWidth: 170,
      valueGetter: (p) => p.data?.pseudonym,
      cellRenderer: (p: P) => (p.data ? <EntityLink kind="artist" id={p.data.artistId} label={p.data.pseudonym} /> : null),
    },
    {
      colId: 'gate',
      headerName: pc.gate,
      minWidth: 210,
      wrapHeaderText: true,
      autoHeaderHeight: true,
      valueGetter: (p) => (p.data ? (p.data.payout.reason ?? 'allowed') : ''),
      cellRenderer: (p: P) =>
        p.data ? (
          <span className="flex items-center gap-2">
            <GateChip allowed={p.data.payout.allowed} reason={p.data.payout.reason} />
            <span className="text-xs text-muted" title={c.blocking} data-col="blocking">
              {p.data.blockingPayouts}
            </span>
          </span>
        ) : null,
    },
    money('position', pc.position),
    money('earned', c.earned),
    money('waiting', c.waiting),
    money('recouped', c.recouped),
    { colId: 'lastPayout', headerName: c.lastPayout, minWidth: 170, valueGetter: (p) => p.data?.lastPayoutDate ?? '' },
    {
      colId: 'owner',
      headerName: pc.owner,
      minWidth: 200,
      valueGetter: (p) => p.data?.ownerName,
      cellRenderer: (p: P) =>
        p.data ? (
          <span className="flex items-center gap-2" data-col="owner">
            <EntityLink kind="owner" id={p.data.ownerId} label={p.data.ownerName} />
            <StatusChip kind="ownerStatus" value={p.data.status} />
          </span>
        ) : null,
    },
  ];
}
