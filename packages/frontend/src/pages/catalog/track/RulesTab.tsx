import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { TrackMoney } from '@erp/shared/api-responses';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { StatusChip } from '../../../components/StatusChip';
import { fmt, ru } from '../../../i18n/ru';
import { ConfirmSplitDialog } from '../../work/actions/dialogs';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { SplitDialog } from './SplitDialogs';
import { TrackBuyoutDialog } from '../../reference/buyouts/dialogs';
import { actionSplitId, buyoutActs, dayText, fromStart } from '../../../lib/buyouts';
import { CloseParticipationDialog, CreateParticipationDialog } from './ParticipationDialogs';
import { periodText, type Participation, type Split } from './types';
import { AssumeDialog } from '../../reference/splits/AssumeDialog';

const r = ru.catalog.rules;

type Open =
  | { kind: 'create-split' }
  | { kind: 'change-split' }
  | { kind: 'buyout' }
  | { kind: 'confirm-split'; split: Split }
  | { kind: 'create-participation' }
  | { kind: 'close-participation'; part: Participation }
  | { kind: 'assume' }
  | null;

/** Правила: split rows with periods, participations, the sublabel rule of each month; the rule actions of 17 §6. */
export function RulesTab({ isrc, data }: { isrc: string; data: TrackMoney }) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const splits = [...data.splits].sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0));
  // pieces of one version cut by a buyout (D-321) share their stored version: count it once
  const undocumented = new Set(splits.filter((s) => s.documentId === null).map(actionSplitId)).size;
  const sellers = [
    ...new Map(splits.flatMap((s) => s.shares.map((sh) => [sh.artistId, { artistId: sh.artistId, pseudonym: sh.pseudonym, ownerId: sh.ownerId }] as const))).values(),
  ];
  return (
    <div className="flex flex-col gap-6" data-testid="rules-tab">
      <div className="flex flex-wrap gap-2">
        <ActionButton name="create-split" op="POST /splits" onPress={() => setOpen({ kind: 'create-split' })}>
          {r.createSplit}
        </ActionButton>
        <ActionButton
          name="change-split" op="POST /splits/change"
          isDisabled={splits.length === 0}
          reason={r.noCurrent}
          onPress={() => setOpen({ kind: 'change-split' })}
        >
          {r.changeSplit}
        </ActionButton>
        {/* D-322: a buyout is an item of the registry (a new deal of the seller's owner or a live one), never a split edit */}
        <ActionButton name="buyout" op="POST /buyouts" isDisabled={sellers.length === 0} reason={r.noCurrent} onPress={() => setOpen({ kind: 'buyout' })}>
          {r.buyout}
        </ActionButton>
        <ActionButton name="create-participation" op="POST /participations" onPress={() => setOpen({ kind: 'create-participation' })}>
          {r.createParticipation}
        </ActionButton>
        {/* D-172: every split of the ISRC without a document gets one assumption document (the backend picks them) */}
        <ActionButton
          name="assume-isrc"
          op="POST /splits/assume"
          variant="secondary"
          isDisabled={undocumented === 0}
          reason={ru.reference.splits.hasDocument}
          onPress={() => setOpen({ kind: 'assume' })}
        >
          {ru.reference.splits.assume}
        </ActionButton>
      </div>
      <section>
        <h2 className="mb-2 text-sm font-medium">{r.splits}</h2>
        {splits.length === 0 ? (
          <p className="text-sm text-muted" data-testid="no-splits">
            {r.noSplits}
          </p>
        ) : (
          <SimpleTable testId="splits" headers={[r.period, r.shares, r.ourShare, r.document, '']}>
            {splits.map((s) => (
              <tr key={s.id} data-testid={`split-${s.id}`} className="border-t border-border">
                <Td col="period">{periodText(s.validFrom, s.validTo, r.open)}</Td>
                <Td col="shares">
                  <ul className="flex flex-col gap-0.5">
                    {s.shares.map((sh) => (
                      <li key={sh.artistId} data-testid={`share-${sh.artistId}`}>
                        <EntityLink kind="artist" id={sh.artistId} label={sh.pseudonym} /> {sh.percent} %
                        {sh.buyout ? <BuyoutMarkText mark={sh.buyout} artistId={sh.artistId} /> : null}
                        {sh.isMc ? (
                          <span className="ml-1 rounded bg-default px-1 text-xs" data-testid={`share-mc-${sh.artistId}`} title={r.mcHint}>
                            {r.mc}
                          </span>
                        ) : null}
                        {sh.documentId ? (
                          <span className="text-xs text-muted">
                            {' · '}
                            {r.rowDocument} <EntityLink kind="document" id={sh.documentId} label="→" />
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Td>
                <Td col="ourShare">{s.ourShare} %</Td>
                <Td col="document">
                  <span className="flex items-center gap-1">
                    {s.documentId ? <EntityLink kind="document" id={s.documentId} label="→" /> : null}
                    <StatusChip kind="documentStatus" value={s.documentStatus} />
                  </span>
                </Td>
                <Td>
                  <ActionButton
                    name="confirm-split" op="POST /splits/:id/confirm"
                    variant="secondary"
                    isDisabled={s.documentId !== null}
                    reason={r.hasDocument}
                    onPress={() => setOpen({ kind: 'confirm-split', split: s })}
                  >
                    {r.confirmSplit}
                  </ActionButton>
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-sm font-medium">{r.participations}</h2>
        {data.participations.length === 0 ? (
          <p className="text-sm text-muted">{r.noParticipations}</p>
        ) : (
          <SimpleTable testId="participations" headers={[r.pseudonym, r.percent, r.base, r.fundedFrom, r.fromPseudonym, r.period, r.document, '']}>
            {data.participations.map((p) => (
              <tr key={p.id} data-testid={`participation-${p.id}`} className="border-t border-border">
                <Td col="pseudonym">
                  <EntityLink kind="artist" id={p.artistId} label={p.pseudonym} />
                </Td>
                <Td col="percent">{p.percent}</Td>
                <Td col="base">{r.bases[p.base]}</Td>
                <Td col="fundedFrom">{ru.signalsPage.funded[p.fundedFrom]}</Td>
                <Td col="fromPseudonym">
                  {p.fromArtistId ? <EntityLink kind="artist" id={p.fromArtistId} label={p.fromPseudonym ?? p.fromArtistId} /> : '—'}
                </Td>
                <Td col="period">{periodText(p.validFrom, p.validTo, r.open)}</Td>
                <Td col="document">
                  <span className="flex items-center gap-1">
                    {p.documentId ? <EntityLink kind="document" id={p.documentId} label="→" /> : null}
                    <StatusChip kind="documentStatus" value={p.documentStatus} />
                  </span>
                </Td>
                <Td>
                  <ActionButton name="close-participation" op="POST /participations/:id/close" variant="secondary" onPress={() => setOpen({ kind: 'close-participation', part: p })}>
                    {r.closeParticipation}
                  </ActionButton>
                </Td>
              </tr>
            ))}
          </SimpleTable>
        )}
      </section>
      {open?.kind === 'create-split' ? <SplitDialog mode="create" isrc={isrc} splits={splits} onClose={close} /> : null}
      {open?.kind === 'change-split' ? <SplitDialog mode="change" isrc={isrc} splits={splits} onClose={close} /> : null}
      {open?.kind === 'buyout' ? <TrackBuyoutDialog isrc={isrc} sellers={sellers} onClose={close} /> : null}
      {open?.kind === 'confirm-split' ? <ConfirmSplitDialog splitId={actionSplitId(open.split)} isrc={isrc} onClose={close} /> : null}
      {open?.kind === 'create-participation' ? <CreateParticipationDialog isrc={isrc} splits={splits} onClose={close} /> : null}
      {open?.kind === 'close-participation' ? <CloseParticipationDialog part={open.part} onClose={close} /> : null}
      {open?.kind === 'assume' ? (
        <AssumeDialog group={{ isrcs: [isrc] }} candidates={undocumented} title={fmt(ru.reference.splits.assumeIsrc, { isrc })} onClose={close} />
      ) : null}
    </div>
  );
}


/**
 * The mark of a row of a seller (D-322): the share as signed and «выкуплено с ДД.ММ.ГГГГ» linking to the deal; a buyout
 * that does not act (its document is not approved) says so. The effective share stands before it, as the API gives it.
 */
function BuyoutMarkText({ mark, artistId }: { mark: NonNullable<Split['shares'][number]['buyout']>; artistId: string }) {
  const b = ru.buyouts.rules;
  const since = fromStart(mark.startDate) ? b.boughtFromStart : fmt(b.boughtSince, { date: dayText(mark.buyoutDate) });
  return (
    <span className="ml-1 text-xs text-muted" data-testid={`share-buyout-${artistId}`} data-state={mark.state}>
      ({fmt(b.signed, { percent: mark.signedPercent })} ·{' '}
      <Link to={`/buyouts/${encodeURIComponent(mark.dealId)}`} className="text-accent underline" data-testid={`share-buyout-link-${artistId}`}>
        {since}
      </Link>
      {buyoutActs(mark.state) ? null : ` · ${fmt(b.notActing, { state: ru.buyouts.itemState[mark.state] })}`})
    </span>
  );
}
