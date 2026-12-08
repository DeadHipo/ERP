import { useState } from 'react';
import type { AdsMoneyRows } from '@erp/shared/api-responses';
import { ActionButton } from '../../components/ActionButton';
import { EntityLink } from '../../components/EntityLink';
import { Money } from '../../components/Money';
import { ru } from '../../i18n/ru';
import { SimpleTable, Td } from '../owners/components/Fact';
import { RuleDialog } from './RecoupDialogs';
import { isNonZero, percentText } from './recoup-view';

const t = ru.ads;
const c = t.parts;
type Row = AdsMoneyRows['rows'][number];
type Rule = { artistId: string; pseudonym: string; isrc: string; month: string; percent: string };

/** The recoup cell (SPEC R5): 100 % grey by default, a rule's percent highlighted; a row outside the split says why. */
function RecoupText(props: { row: Row }) {
  const x = props.row;
  const s = x.source ?? 'default';
  if (s === 'mc' || s === 'label_row' || s === 'zero_share' || s === 'no_split' || s === 'no_artist') return <span className="text-muted">{c.sources[s]}</span>;
  return (
    <span className={s === 'term' ? 'font-semibold text-accent' : 'text-muted'}>
      {x.percent ? `${percentText(x.percent)} %` : '—'}
      {isNonZero(x.bought) ? <span className="ml-1 text-xs text-muted">· {c.bought}</span> : null}
    </span>
  );
}

/**
 * The advertising of rows of the grain `artist,isrc,month` (`POST /money/ads/query`): artist, month, share, the part of
 * the expense, «Рекуп», charged, unrecovered, the bearer of the unrecovered pieces, «ждёт владельца», the basis of the
 * rule. With `editable` a click on the percent of a bearing row opens the rule dialog (preview → save). The footer is the
 * `totals` of the answer (R1).
 */
export function AdPartsTable(props: { data: AdsMoneyRows; testId: string; editable?: boolean; showIsrc?: boolean }) {
  const [rule, setRule] = useState<Rule | null>(null);
  const head = [c.artist, ...(props.showIsrc ? ['ISRC'] : []), c.month, c.share, c.part, c.recoup, c.charged, c.unrecovered, c.bearer, c.noOwner, c.comment];
  return (
    <>
      <SimpleTable head={head} testId={props.testId}>
        {props.data.rows.map((x) => {
          const artist = x.artistId ?? 'none';
          const s = x.source ?? 'default';
          const bearing = x.artistId !== null && x.artistId !== undefined && (s === 'default' || s === 'term' || s === 'bought');
          return (
            <tr
              key={`${artist}|${x.isrc ?? ''}|${x.month ?? ''}`}
              data-testid={`${props.testId}-row-${artist}-${x.month ?? ''}`}
              data-source={s}
              data-isrc={x.isrc ?? ''}
              data-term-id={x.termId ?? ''}
            >
              <Td col="artist">
                {x.artistId ? <EntityLink kind="artist" id={x.artistId} label={x.pseudonym ?? x.artistId} /> : <span className="text-muted">{s === 'no_artist' ? c.noArtist : c.noSplit}</span>}
              </Td>
              {props.showIsrc ? <Td col="isrc">{x.isrc ? <EntityLink kind="isrc" id={x.isrc} /> : null}</Td> : null}
              <Td col="month">{x.month}</Td>
              <Td col="share">{x.share ? percentText(x.share) : '—'}</Td>
              <Td col="part">
                <Money value={x.part ?? x.spend} />
              </Td>
              <Td col="recoup">
                <span data-testid="recoup-cell" data-source={s} data-percent={x.percent ?? ''}>
                  {props.editable && bearing && x.artistId ? (
                    <ActionButton
                      name="recoup-cell"
                      op="POST /ads/recoup-terms/preview"
                      variant="tertiary"
                      compact
                      onPress={() =>
                        setRule({
                          artistId: x.artistId ?? '',
                          pseudonym: x.pseudonym ?? x.artistId ?? '',
                          isrc: x.isrc ?? '',
                          month: x.month ?? '',
                          percent: s === 'term' && x.percent ? percentText(x.percent) : '0',
                        })
                      }
                    >
                      <RecoupText row={x} />
                    </ActionButton>
                  ) : (
                    <RecoupText row={x} />
                  )}
                </span>
              </Td>
              <Td col="charged">
                <Money value={x.charged} />
              </Td>
              <Td col="unrecovered">
                <Money value={x.unrecovered} />
              </Td>
              <Td col="bearer">
                <span className="flex flex-col text-xs">
                  {(x.pieces ?? []).map((p) => (
                    <span key={`${p.cause}-${p.bearer.kind}-${p.bearer.id}`} data-bearer-kind={p.bearer.kind} data-bearer-id={p.bearer.id} data-cause={p.cause}>
                      {p.bearer.name ?? p.bearer.id}: <Money value={p.amount} /> <span className="text-muted">({t.causes[p.cause]})</span>
                    </span>
                  ))}
                </span>
              </Td>
              <Td col="noOwner">{x.noOwner ? <span className="text-warning">{c.waitsOwner}</span> : null}</Td>
              <Td col="comment">{x.termComment ?? ''}</Td>
            </tr>
          );
        })}
        <tr data-testid={`${props.testId}-total`} className="font-medium">
          <Td>{c.total}</Td>
          {props.showIsrc ? <Td /> : null}
          <Td />
          <Td />
          <Td col="part">
            <Money value={props.data.totals.spend} />
          </Td>
          <Td />
          <Td col="charged">
            <Money value={props.data.totals.charged} />
          </Td>
          <Td col="unrecovered">
            <Money value={props.data.totals.unrecovered} />
          </Td>
          <Td />
          <Td />
          <Td />
        </tr>
      </SimpleTable>
      {rule ? (
        <RuleDialog
          artistId={rule.artistId}
          pseudonym={rule.pseudonym}
          isrc={rule.isrc}
          month={rule.month}
          percent={rule.percent}
          onClose={() => setRule(null)}
        />
      ) : null}
    </>
  );
}
