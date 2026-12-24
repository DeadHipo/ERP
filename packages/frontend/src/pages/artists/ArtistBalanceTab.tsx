import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ArtistBalance, CReason } from '@erp/shared/api-responses';
import * as api from '../../api/client';
import { useAction } from '../../api/queries/core';
import { settlementQueries } from '../../api/queries/settlements';
import { ActionButton } from '../../components/ActionButton';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useWriteBook } from '../../lib/book';
import { GateChip } from '../owners/OwnersPage';
import { HoldDialog, ReasonDialog } from '../owners/AdmissionTab';
import { QueryView } from '../../components/PageState';
import { useTracks } from '../../api/queries/tracks';
import { EntityLink } from '../../components/EntityLink';
import { TrackName } from '../../components/TrackName';
import { Money } from '../../components/Money';
import { statusLabel } from '../../components/StatusChip';
import { formatMoney } from '../../lib/money';
import { fmt, ru } from '../../i18n/ru';
import { centsToText } from '../owners/components/cents';
import { scopeText, scopeTitle } from '../operations/scope-text';
import { Fact, Section, SimpleTable, Td } from '../owners/components/Fact';

const t = ru.money.artist.money;
const b = ru.money.balance;
/** The parts of the position in the order of the formula (D-290); the last row is the position itself. */
const SETTLEMENT_ROWS = ['earned', 'credits', 'returns', 'adjustments', 'recouped', 'adsCharged', 'writtenOff', 'paid', 'shared', 'position'] as const;
const pendingWhy = (why: string) => (Object.hasOwn(b.pendingWhy, why) ? b.pendingWhy[why] : undefined) ?? why;

/**
 * D-291: the payout of one pseudonym. The gate is the backend's (`payout` of the artist balance: the checks of the owner
 * on the position of this pseudonym); the button pays that position under the label of the view and records the payout
 * on the pseudonym.
 */
function ArtistPayButton(props: { balance: ArtistBalance }) {
  const m = props.balance;
  const p = t.pay;
  const [open, setOpen] = useState(false);
  // D-425: a payout is of one book; under «Все книги» of a label with several books the button asks for the book
  const { labelId, bookId, bookName, closed, reason } = useWriteBook();
  const run = useAction(() => api.owners.payout(m.ownerId ?? '', { labelId, ...(bookId ? { bookId } : {}), artistId: m.artistId }), {
    invalidate: 'all',
    success: (o) => fmt(ru.money.pay.toast, { amount: formatMoney(centsToText(o.amountCents)), date: o.date }),
  });
  const s = m.settlement.total;
  const lines = [
    fmt(p.lines.label, { label: m.label?.name ?? b.allLabels }),
    ...(bookId ? [fmt(p.lines.book, { book: bookName })] : []),
    fmt(p.lines.owner, { pseudonym: m.pseudonym, owner: m.owner?.name ?? '—' }),
    fmt(p.lines.payable, { amount: formatMoney(centsToText(m.payout.amountCents)), cents: m.payout.amountCents }),
    fmt(p.lines.formula, {
      earned: formatMoney(s.earned),
      credits: formatMoney(s.credits),
      recouped: formatMoney(s.recouped),
      ads: formatMoney(s.adsCharged),
      paid: formatMoney(s.paid),
      position: formatMoney(s.position),
    }),
    p.lines.only,
    ru.money.pay.lines.snapshot,
    ru.money.pay.lines.deferred,
  ];
  const off = m.ownerId === null || closed || m.label === null || !m.payout.allowed;
  return (
    <Section title={p.section} testId="artist-payout-gate">
      <div className="flex flex-wrap items-center gap-2" data-allowed={String(m.payout.allowed)} data-reason={m.payout.reason ?? ''}>
        <GateChip allowed={m.payout.allowed} reason={m.payout.reason} />
        <span className="text-sm text-muted">{p.amount}:</span>
        <span data-testid="artist-payout-amount">
          <Money value={centsToText(m.payout.amountCents)} />
        </span>
      </div>
      <ActionButton
        name="pay-artist"
        op="POST /owners/:id/payouts"
        isDisabled={off}
        reason={m.ownerId === null ? p.noOwner : closed || m.label === null ? reason : m.payout.reason ? ru.status.payoutGate[m.payout.reason] : undefined}
        isPending={run.isPending}
        onPress={() => setOpen(true)}
      >
        {p.action}
      </ActionButton>
      <p className="text-xs text-muted">{p.note}</p>
      <ConfirmDialog
        isOpen={open}
        onOpenChange={setOpen}
        title={fmt(p.title, { pseudonym: m.pseudonym })}
        lines={lines}
        isPending={run.isPending}
        confirmLabel={p.action}
        onConfirm={() => run.mutate(undefined, { onSettled: () => setOpen(false) })}
      />
    </Section>
  );
}

/**
 * D-365: the admission on the page of the pseudonym. The answers «pay» are its own (D-362: an answer names a pseudonym)
 * and are written here; the payee and the contract threshold are the owner's (the legal side): shown read-only with a
 * link to the owner's tab. One `GET /settlements/admission?ownerId=` (not a money call).
 */
function ArtistAdmission(props: { balance: ArtistBalance }) {
  const m = props.balance;
  const a = ru.operations.admission;
  const o = a.ofArtist;
  const ownerId = m.ownerId;
  const list = useQuery({ ...settlementQueries.admission({ ownerId: ownerId ?? '', active: 'false' }), enabled: ownerId !== null });
  const [closing, setClosing] = useState<string | null>(null);
  const adm = m.admission;
  return (
    <Section
      title={o.title}
      testId="artist-admission"
    >
      <p className="mb-2 text-xs text-muted">{o.note}</p>
      {ownerId === null ? (
        <span className="text-sm text-muted" data-testid="artist-admission-no-owner">{o.noOwner}</span>
      ) : (
        <QueryView query={list}>
          {(data) => {
            const payee = data.payees.find((p) => p.active) ?? null;
            const answers = data.answers.filter((x) => x.artistId === m.artistId);
            return (
              <div className="flex flex-col gap-2 text-sm">
                {adm && !adm.active ? <span className="text-muted" data-testid="artist-admission-inactive">{o.inactive}</span> : null}
                <div data-testid="artist-payee" data-channel={payee?.channel ?? ''}>
                  {o.payee}: {payee ? `${a.channels[payee.channel]} · ${payee.payeeRef ?? a.payee.byHistory} · ${a.payeeStatus[payee.status]}` : a.payee.none}
                </div>
                <div data-testid="artist-threshold" data-cents={adm?.thresholdCents ?? ''}>
                  {o.threshold}: {adm?.thresholdCents === null || adm?.thresholdCents === undefined ? a.threshold.default : centsToText(adm.thresholdCents)}
                </div>
                <Link className="text-accent hover:underline" data-testid="artist-admission-owner-link" to={`/owners/${ownerId}?tab=admission${m.label ? `&label=${m.label.id}` : ''}`}>
                  {o.ownerLink}
                  {m.owner ? `: ${m.owner.name}` : ''}
                </Link>
                {answers.length === 0 ? (
                  <span className="text-muted" data-testid="answers-none">{a.answers.none}</span>
                ) : (
                  <SimpleTable head={[a.answers.cols.due, a.answers.cols.decision, a.answers.cols.why, a.answers.cols.about, a.answers.cols.by, '']}>
                    {answers.map((x) => (
                      <tr key={x.id} data-testid={`answer-${x.id}`} data-active={String(x.active)} data-due={x.dueCents}>
                        <Td col="due">
                          <Money value={centsToText(x.dueCents)} />
                        </Td>
                        <Td col="decision">{a.decisions[x.decision]}</Td>
                        <Td col="why">{x.why}</Td>
                        <Td col="about">{x.about || '—'}</Td>
                        <Td col="by">{x.answeredBy}</Td>
                        <Td>
                          {x.active ? (
                            <ActionButton name={`deactivate-answer-${x.id}`} op="POST /settlements/answers/:id/deactivate" compact variant="secondary" onPress={() => setClosing(x.id)}>
                              {a.answers.deactivate}
                            </ActionButton>
                          ) : (
                            <span className="text-xs text-muted">{x.deactivatedReason}</span>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </SimpleTable>
                )}
              </div>
            );
          }}
        </QueryView>
      )}
      {closing ? <ReasonDialog what="answer" id={closing} onClose={() => setClosing(null)} /> : null}
    </Section>
  );
}

/**
 * D-292: the holds of the pseudonym: its own, and those on every pseudonym of its owner (set before D-292). A new hold
 * is put on this pseudonym; it closes its payout and leaves it out of the owner's payout.
 */
function ArtistHolds(props: { balance: ArtistBalance }) {
  const m = props.balance;
  const h = ru.operations.admission;
  const [creating, setCreating] = useState(false);
  const [releasing, setReleasing] = useState<string | null>(null);
  return (
    <Section
      title={h.holds.artistTitle}
      testId="artist-holds"
      toolbar={
        <ActionButton name="create-hold" op="POST /settlements/holds" variant="secondary" isDisabled={m.ownerId === null} reason={t.pay.noOwner} onPress={() => setCreating(true)}>
          {h.holds.add}
        </ActionButton>
      }
    >
      {m.holds.length === 0 ? (
        <span className="text-sm text-muted" data-testid="holds-none">{h.holds.none}</span>
      ) : (
        <SimpleTable head={[h.holds.cols.artist, h.holds.cols.kind, h.holds.cols.blocks, h.holds.cols.reason, h.holds.cols.release, h.holds.cols.since, '']}>
          {m.holds.map((x) => (
            <tr key={x.id} data-testid={`hold-${x.id}`} data-kind={x.kind} data-blocks={String(x.blocks)} data-own={String(x.artistId !== null && x.artistId !== undefined)}>
              <Td col="artist">{x.artistId ? h.holds.thisArtist : h.holds.allArtists}</Td>
              <Td col="kind">{h.holdKinds[x.kind]}</Td>
              <Td col="blocks">{x.blocks ? h.blocks.yes : h.blocks.no}</Td>
              <Td col="reason">{x.reason}</Td>
              <Td col="release">{x.releaseWhen ?? '—'}</Td>
              <Td col="since">{x.since}</Td>
              <Td>
                <ActionButton name={`release-hold-${x.id}`} op="POST /settlements/holds/:id/release" compact variant="secondary" onPress={() => setReleasing(x.id)}>
                  {h.holds.release}
                </ActionButton>
              </Td>
            </tr>
          ))}
        </SimpleTable>
      )}
      <p className="mt-2 text-xs text-muted">{h.holds.artistNote}</p>
      {creating && m.ownerId ? <HoldDialog ownerId={m.ownerId} artistId={m.artistId} labelId={m.label?.id ?? ''} onClose={() => setCreating(false)} /> : null}
      {releasing ? <ReasonDialog what="hold" id={releasing} onClose={() => setReleasing(null)} /> : null}
    </Section>
  );
}

/**
 * P12 Деньги: the artist row of the owner balance as fields (all-time and for the period), waiting by reason, by label
 * of record, per ISRC, the positions (advances) and the advertising charged to this pseudonym. Every number is the
 * backend's (R1); the payout and the payable are the owner's (the owner link in the header).
 */
export function ArtistBalanceTab(props: { balance: ArtistBalance }) {
  const m = props.balance;
  // the names of the ISRC rows (title, version, cover) come from the track directory, not from the balance (D-252)
  const isrcs = useMemo(() => m.tracks.map((tr) => tr.isrc), [m.tracks]);
  const { track } = useTracks(isrcs);
  const waiting = (Object.entries(m.period.waitingBreakdown) as [CReason, string][]).filter(([, v]) => v !== undefined);
  const ops = useQuery({ ...settlementQueries.operations({ artistId: m.artistId }), enabled: m.pendingOperations.length > 0 });
  const opText = (id: string) => {
    const op = (ops.data ?? []).find((o) => o.id === id);
    return op
      ? fmt(b.operationLine, { date: op.date, meaning: statusLabel('operationKind', op.kind), amount: formatMoney(centsToText(op.amountCents)), pseudonym: '' })
      : id;
  };
  return (
    <div className="flex flex-col gap-4" data-testid="balance-tab" data-label={m.label?.id ?? ''}>
      <div className="text-sm" data-testid="balance-label">
        {b.labelView}: <b>{m.label ? m.label.name : b.allLabels}</b>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t.total} testId="balance-total">
          <Fact testId="balance-earned" label={t.earnedMaster} value={m.total.earned} strong />
          <Fact testId="balance-publishingEarned" label={t.publishingEarned} value={m.total.publishingEarned} strong />
          <Fact testId="balance-waiting" label={t.waitingMaster} value={m.total.waiting} />
          <Fact testId="balance-publishingWaiting" label={t.publishingWaiting} value={m.total.publishingWaiting} />
          <Fact testId="balance-recouped" label={t.recouped} value={m.total.recouped} />
          <Fact testId="balance-unrecouped" label={t.unrecouped} value={m.total.unrecouped} />
          <Fact testId="balance-recoupedFromMaster" label={t.recoupedFromMaster} value={m.total.recoupedFromMaster} />
          <Fact testId="balance-adsCharged" label={t.adsCharged} value={m.total.adsCharged} />
          <Fact testId="balance-paid" label={t.paid} value={m.total.paid} />
          <p className="text-xs text-muted" data-testid="owner-note">
            {t.ownerNote}{' '}
            {m.owner ? <EntityLink kind="owner" id={m.owner.id} label={m.owner.name} /> : null}
          </p>
        </Section>
        <Section title={t.period} testId="balance-period">
          <Fact testId="balance-received" label={t.received} value={m.period.received} />
          <Fact testId="balance-periodEarned" label={t.periodEarned} value={m.period.earned} />
          <Fact testId="balance-periodWaiting" label={t.periodWaiting} value={m.period.waiting} />
          <Fact testId="balance-periodPublishingEarned" label={t.publishingEarned} value={m.period.publishingEarned} />
          <Fact testId="balance-periodPublishingWaiting" label={t.publishingWaiting} value={m.period.publishingWaiting} />
          <p className="text-xs text-muted">{b.calculatedFor}</p>
        </Section>
      </div>
      <Section title={t.settlement.title} testId="artist-settlement">
        <SimpleTable head={[t.settlement.cols.part, t.settlement.cols.master, t.settlement.cols.publishing, t.settlement.cols.total]}>
          {SETTLEMENT_ROWS.map((part) => (
            <tr key={part} data-testid={`settlement-${part}`} className={part === 'position' ? 'font-semibold' : undefined}>
              <Td>{t.settlement.rows[part]}</Td>
              <Td col="master">
                <Money value={m.settlement.master[part]} />
              </Td>
              <Td col="publishing">
                <Money value={m.settlement.publishing[part]} />
              </Td>
              <Td col="total">
                <Money value={m.settlement.total[part]} />
              </Td>
            </tr>
          ))}
        </SimpleTable>
        <p className="mt-2 text-xs text-muted">{t.settlement.note}</p>
      </Section>
      <ArtistPayButton balance={m} />
      <ArtistHolds balance={m} />
      <ArtistAdmission balance={m} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={b.waitingByReason} testId="waiting-by-reason">
          {waiting.length === 0 ? (
            <span className="text-sm text-muted">{b.waitingEmpty}</span>
          ) : (
            <ul className="text-sm">
              {waiting.map(([reason, amount]) => (
                <li key={reason} data-testid={`waiting-${reason}`} className="flex justify-between gap-4 py-0.5">
                  <Link className="text-accent hover:underline" to={m.ownerId ? `/queue/${reason}?ownerId=${encodeURIComponent(m.ownerId)}` : `/queue/${reason}`}>
                    {ru.reasons[reason]}
                  </Link>
                  <Money value={amount} />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title={b.byLabel} testId="by-label">
          <SimpleTable head={[ru.shell.book.field, b.bookCols.earned, b.bookCols.waiting, b.bookCols.recouped, b.bookCols.adsCharged, b.bookCols.paid, b.bookPosition]}>
            {Object.entries(m.byLabel).map(([label, v]) => (
              <tr key={label} data-testid={`by-label-${label}`} data-label-id={v.labelId ?? ''} data-book-id={v.bookId ?? ''}>
                <Td>{label === '?' ? b.unmappedLabel : label}</Td>
                {(['earned', 'waiting', 'recouped', 'adsCharged', 'paid'] as const).map((k) => (
                  <Td key={k} col={k}>
                    <Money value={v[k]} />
                  </Td>
                ))}
                <Td col="position">{v.position === undefined ? '—' : <Money value={v.position} />}</Td>
              </tr>
            ))}
            {/* D-425: the books are never set against each other; the sum is information only */}
            {Object.keys(m.byLabel).length > 1 ? (
              <tr data-testid="by-label-total" className="font-medium">
                <Td>{ru.shell.book.total}</Td>
                <Td />
                <Td />
                <Td />
                <Td />
                <Td />
                <Td col="position">
                  <Money value={m.settlement.total.position} />
                </Td>
              </tr>
            ) : null}
          </SimpleTable>
          {Object.keys(m.byLabel).length > 1 ? (
            <p className="mt-1 text-xs text-muted" data-testid="books-total-help">
              {ru.shell.book.totalHelp}
            </p>
          ) : null}
        </Section>
      </div>
      <Section title={t.tracks} testId="balance-tracks">
        {m.tracks.length === 0 ? (
          <span className="text-sm text-muted">{b.none}</span>
        ) : (
          <SimpleTable head={[b.isrc, b.net, b.earned, b.waiting]}>
            {m.tracks.map((tr) => (
              <tr key={tr.isrc} data-testid={`balance-track-${tr.isrc}`}>
                <Td>
                  <TrackName isrc={tr.isrc} track={track(tr.isrc)} />
                </Td>
                <Td col="net">
                  <Money value={tr.net} />
                </Td>
                <Td col="earned">
                  <Money value={tr.amount} />
                </Td>
                <Td col="waiting">
                  <Money value={tr.waiting} />
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
      <Section title={b.positions} testId="positions">
        {m.positions.length === 0 ? (
          <span className="text-sm text-muted">{b.none}</span>
        ) : (
          <SimpleTable head={[b.date, b.positionAmount, ru.money.owners.cols.recouped, ru.operations.book.forgivenCol, b.remaining, b.scope]}>
            {m.positions.map((p) => (
              <tr key={p.operationId} data-testid={`position-${p.operationId}`}>
                <Td>{p.date}</Td>
                <Td col="amount">
                  <Money value={p.amount} />
                </Td>
                <Td col="recouped">
                  <Money value={p.recouped} />
                </Td>
                <Td col="forgiven">
                  <Money value={p.forgiven} />
                </Td>
                <Td col="remaining">
                  <Money value={p.remaining} />
                </Td>
                <Td col="scope">
                  <span title={scopeTitle(p.scope)}>{scopeText(p.scope)}</span>
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
      <Section title={ru.ads.balance.title} testId="balance-ads">
        {m.ads.length === 0 ? (
          <span className="text-sm text-muted">{ru.ads.balance.none}</span>
        ) : (
          <SimpleTable head={[ru.ads.balance.month, ru.ads.balance.isrc, ru.ads.balance.role, ru.ads.balance.amount]}>
            {m.ads.map((p) => (
              <tr key={`${p.adId}-${p.role}`} data-testid={`ad-position-${p.adId}-${p.role}`}>
                <Td>
                  <EntityLink kind="ad" id={p.adId} label={p.month} />
                </Td>
                <Td>{p.isrc ? <EntityLink kind="isrc" id={p.isrc} /> : '—'}</Td>
                <Td col="role">{ru.ads.balance.roles[p.role]}</Td>
                <Td col="amount">
                  <Money value={p.amount} />
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </Section>
      {m.pendingOperations.length > 0 ? (
        <Section title={t.pending} testId="pending-operations">
          <ul className="list-disc pl-5 text-sm">
            {m.pendingOperations.map((p) => (
              <li key={p.operationId} data-testid={`pending-${p.operationId}`} title={p.operationId}>
                {opText(p.operationId)}: <span data-why={p.why}>{pendingWhy(p.why)}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
