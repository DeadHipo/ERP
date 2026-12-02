import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { ParticipationListItem, SplitListItem } from '@erp/shared/api-responses';
import { splitQueries } from '../../../api/queries/splits';
import { useTracks } from '../../../api/queries/tracks';
import { ALL_ITEMS } from '../../../nav';
import { ActionButton } from '../../../components/ActionButton';
import { Cover } from '../../../components/Cover';
import { EntityLink, entityPath } from '../../../components/EntityLink';
import { QueryView } from '../../../components/PageState';
import { EntityPanel } from '../../../components/preview/EntityPanel';
import { displayTitle } from '../../../lib/track-title';
import { actionSplitId, dayText, fromStart } from '../../../lib/buyouts';
import { fmt, ru } from '../../../i18n/ru';
import { ConfirmSplitDialog } from '../../work/actions/dialogs';
import { CloseParticipationDialog, CreateParticipationDialog } from '../../catalog/track/ParticipationDialogs';
import { DocumentCell, period } from '../shared';
import { AssumeDialog } from './AssumeDialog';
import { IsrcActionDialog, WithSplits } from './IsrcDialogs';

const t = ru.reference.splits;
const p = t.panel;
const r = ru.catalog.rules;

/** The icon of the menu item «Участия» (`nav-participations`): the participations are marked with it everywhere (D-262). */
export const ParticipationIcon = ALL_ITEMS.find((i) => i.id === 'participations')?.icon;

/** The participation icon at the size of a line of text; its accessible name is «участие». */
export function ParticipationMark() {
  return ParticipationIcon ? (
    <ParticipationIcon
      className="size-4 shrink-0 text-muted"
      aria-label={ru.common.artistLinks.participant}
      role="img"
    />
  ) : null;
}

/** The MC chip of a split row (D-216). */
export function Mc(props: { testId?: string }) {
  return (
    <span className="ml-1 rounded bg-default px-1 text-xs" title={r.mcHint} data-testid={props.testId}>
      {r.mc}
    </span>
  );
}

export const today = () => new Date().toISOString().slice(0, 10);
export const byFrom = (a: { validFrom: string }, b: { validFrom: string }) =>
  a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0;

type Dialog =
  | { kind: 'change' | 'buyout' }
  | { kind: 'participation' }
  | { kind: 'confirm'; split: SplitListItem }
  | { kind: 'assume'; split: SplitListItem }
  | { kind: 'close'; part: ParticipationListItem }
  | null;

/**
 * The panel of one ISRC (D-281 on P12, D-282 on P15) inside the preview overlay of D-263: the track (cover, title,
 * version · ISRC, releases), every split of the ISRC newest first (`GET /splits?isrc=`: the one in force marked, the
 * rows with the MC chip and the row documents, the label share, the origin) and every participation on the ISRC
 * (`GET /participations?isrc=`). `mine` (P12) puts the rows of the pseudonym in bold and mutes the versions without
 * it. `actions` adds the rule actions of the ISRC (change from a date, buyout, a participation) and of a version
 * without a document (confirm with a document, take as an assumption) and the closing of a participation in force (D-285).
 */
export function SplitHistoryPanel(props: {
  isrc: string;
  mine?: ReadonlySet<string>;
  /** D-285 (P16): the participation of the row, in bold and marked `data-focus`. */
  focus?: string;
  upcs?: readonly string[];
  actions?: boolean;
  onClose: () => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}) {
  const { isrc, mine } = props;
  const tracks = useTracks([isrc]);
  const track = tracks.track(isrc);
  const splits = useQuery(splitQueries.list(isrc));
  const parts = useQuery(splitQueries.participations(isrc));
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const title = track ? (displayTitle(track) ?? isrc) : isrc;
  const date = today();
  const upcs = [...new Set([...(track?.upcs ?? []), ...(props.upcs ?? [])])];
  return (
    <EntityPanel
      kind="track"
      id={isrc}
      cardHref={entityPath('isrc', isrc)}
      onClose={props.onClose}
      onPrev={props.onPrev}
      onNext={props.onNext}
      heading={
        <div className="flex items-start gap-3">
          <Cover url={track?.meta?.coverUrl} size="md" testid="preview-cover" />
          <div className="min-w-0">
            <div className="truncate font-medium" data-testid="preview-title" title={title}>
              {title}
            </div>
            <div className="truncate text-xs text-muted">
              {[track?.meta?.version, isrc].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
      }
    >
      {upcs.length > 0 ? (
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 text-sm">
          <dt className="text-muted">{p.releases}</dt>
          <dd className="flex flex-col">
            {upcs.map((u) => (
              <EntityLink key={u} kind="upc" id={u} />
            ))}
          </dd>
        </dl>
      ) : null}
      {props.actions ? (
        <div className="flex flex-wrap gap-2" data-testid="split-panel-actions">
          <ActionButton
            name="change-split"
            op="POST /splits/change"
            variant="secondary"
            isDisabled={(splits.data?.items.length ?? 0) === 0}
            reason={r.noCurrent}
            onPress={() => setDialog({ kind: 'change' })}
          >
            {t.change}
          </ActionButton>
          <ActionButton
            name="buyout"
            op="POST /buyouts"
            variant="secondary"
            isDisabled={(splits.data?.items.length ?? 0) === 0}
            reason={r.noCurrent}
            onPress={() => setDialog({ kind: 'buyout' })}
          >
            {t.buyout}
          </ActionButton>
          <ActionButton
            name="create-participation"
            op="POST /participations"
            variant="secondary"
            onPress={() => setDialog({ kind: 'participation' })}
          >
            {p.createParticipation}
          </ActionButton>
        </div>
      ) : null}
      <QueryView query={splits} isEmpty={(x) => x.items.length === 0} emptyMessage={p.noSplits}>
        {(data) => {
          const items = [...data.items].sort(byFrom).reverse();
          const current = items.find((s) => s.validFrom <= date && (s.validTo === null || date < s.validTo));
          return (
            <PanelSection title={fmt(p.history, { n: items.length })} testId="split-history">
              <ol className="flex flex-col gap-2">
                {items.map((s) => {
                  const withMe = mine === undefined || s.shares.some((sh) => mine.has(sh.artistId));
                  return (
                    <li
                      key={s.id}
                      data-testid={`history-split-${s.id}`}
                      data-mine={mine === undefined ? undefined : withMe ? 'true' : 'false'}
                      data-current={s === current ? 'true' : undefined}
                      className={`rounded-lg border p-2.5 text-sm ${s === current ? 'border-accent/60' : 'border-border'} ${withMe ? '' : 'opacity-70'}`}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {period(s.validFrom, s.validTo)}
                          {s === current ? (
                            <span className="ml-2 rounded bg-accent/10 px-1.5 text-xs text-accent">
                              {p.current}
                            </span>
                          ) : null}
                          {withMe ? null : <span className="ml-2 text-xs text-muted">{p.withoutMe}</span>}
                        </span>
                        <DocumentCell id={s.documentId} status={s.documentStatus} />
                      </div>
                      <ul className="flex flex-col gap-0.5">
                        {s.shares.map((sh) => (
                          <li
                            key={sh.artistId}
                            className={`flex justify-between gap-2 ${mine?.has(sh.artistId) ? 'font-medium' : ''}`}
                            data-testid={`history-share-${s.id}-${sh.artistId}`}
                          >
                            <span>
                              <EntityLink kind="artist" id={sh.artistId} label={sh.pseudonym} />
                              {sh.isMc ? <Mc /> : null}
                              {sh.documentId ? (
                                <span className="text-xs text-muted">
                                  {' · '}
                                  {r.rowDocument} <EntityLink kind="document" id={sh.documentId} label="→" />
                                </span>
                              ) : null}
                            </span>
                            <span className="whitespace-nowrap">
                              {sh.percent} %
                              {/* D-322: the share as signed beside the effective one, the deal behind the link */}
                              {sh.buyout ? (
                                <Link
                                  to={`/buyouts/${encodeURIComponent(sh.buyout.dealId)}`}
                                  className="ml-1 text-xs text-accent underline"
                                  data-testid={`history-share-buyout-${s.id}-${sh.artistId}`}
                                  title={fmt(ru.buyouts.rules.signed, { percent: sh.buyout.signedPercent })}
                                >
                                  {fromStart(sh.buyout.startDate)
                                    ? ru.buyouts.rules.boughtFromStart
                                    : fmt(ru.buyouts.rules.boughtSince, { date: dayText(sh.buyout.buyoutDate) })}
                                  {` (${fmt(ru.buyouts.rules.signed, { percent: sh.buyout.signedPercent })})`}
                                </Link>
                              ) : null}
                            </span>
                          </li>
                        ))}
                        <li className="flex justify-between gap-2 text-muted" data-col="ourShare">
                          <span>{r.ourShare}</span>
                          <span className="whitespace-nowrap">{s.ourShare} %</span>
                        </li>
                      </ul>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-muted">{fmt(p.origin, { origin: s.origin })}</span>
                        {props.actions && s.documentId === null ? (
                          <span className="flex flex-wrap gap-2">
                            <ActionButton
                              name="confirm-split"
                              op="POST /splits/:id/confirm"
                              variant="secondary"
                              onPress={() => setDialog({ kind: 'confirm', split: s })}
                            >
                              {t.confirm}
                            </ActionButton>
                            <ActionButton
                              name={`assume-${s.id}`}
                              op="POST /splits/assume"
                              variant="secondary"
                              onPress={() => setDialog({ kind: 'assume', split: s })}
                            >
                              {t.assume}
                            </ActionButton>
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </PanelSection>
          );
        }}
      </QueryView>
      <QueryView query={parts}>
        {(data) => (
          <PanelSection title={fmt(p.participations, { n: data.items.length })} testId="split-participations">
            {data.items.length === 0 ? (
              <span className="text-sm text-muted">{p.noParticipations}</span>
            ) : (
              <ul className="flex flex-col gap-1.5 text-sm">
                {[...data.items].sort(byFrom).map((x) => (
                  <li
                    key={x.id}
                    data-testid={`history-participation-${x.id}`}
                    data-focus={props.focus === x.id ? 'true' : undefined}
                    className={`rounded-lg border p-2.5 ${props.focus === x.id ? 'border-accent/60' : 'border-border'} ${mine?.has(x.artistId) || props.focus === x.id ? 'font-medium' : ''}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1">
                        <ParticipationMark />
                        <EntityLink kind="artist" id={x.artistId} label={x.pseudonym} /> {x.percent} %
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        <DocumentCell id={x.documentId} status={x.documentStatus} />
                        {/* D-285: a participation is closed here (P16 and P15 both) */}
                        {props.actions && (x.validTo === null || x.validTo > date) ? (
                          <ActionButton
                            name={`close-participation-${x.id}`}
                            op="POST /participations/:id/close"
                            variant="secondary"
                            onPress={() => setDialog({ kind: 'close', part: x })}
                          >
                            {ru.reference.participations.close}
                          </ActionButton>
                        ) : null}
                      </span>
                    </div>
                    <div className="text-xs font-normal text-muted">
                      {r.bases[x.base]} · {ru.signalsPage.funded[x.fundedFrom]}
                      {x.fromArtistId ? (
                        <>
                          {' · '}
                          {r.fromPseudonym}{' '}
                          <EntityLink
                            kind="artist"
                            id={x.fromArtistId}
                            label={x.fromPseudonym ?? x.fromArtistId}
                          />
                        </>
                      ) : null}
                      {' · '}
                      {period(x.validFrom, x.validTo)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </PanelSection>
        )}
      </QueryView>
      {dialog?.kind === 'change' || dialog?.kind === 'buyout' ? (
        <IsrcActionDialog action={{ kind: dialog.kind, isrc }} onClose={close} />
      ) : null}
      {dialog?.kind === 'participation' ? (
        <WithSplits isrc={isrc}>
          {(all) => <CreateParticipationDialog isrc={isrc} splits={all} onClose={close} />}
        </WithSplits>
      ) : null}
      {dialog?.kind === 'close' ? <CloseParticipationDialog part={dialog.part} onClose={close} /> : null}
      {dialog?.kind === 'confirm' ? (
        <ConfirmSplitDialog splitId={actionSplitId(dialog.split)} isrc={isrc} onClose={close} />
      ) : null}
      {dialog?.kind === 'assume' ? (
        <AssumeDialog
          group={{ splitIds: [actionSplitId(dialog.split)] }}
          candidates={1}
          title={`ISRC ${isrc}`}
          onClose={close}
        />
      ) : null}
    </EntityPanel>
  );
}

function PanelSection(props: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={props.testId}>
      <h3 className="mb-2 text-sm font-medium">{props.title}</h3>
      {props.children}
    </section>
  );
}
