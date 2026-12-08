import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RecoupTermsPreview, RecoupTermView } from '@erp/shared/api-responses';
import * as api from '../../api/client';
import { useAction } from '../../api/queries/core';
import { sublabelQueries } from '../../api/queries/sublabels';
import { useTracks } from '../../api/queries/tracks';
import { ActionButton } from '../../components/ActionButton';
import { EntityLink } from '../../components/EntityLink';
import { FormDialog } from '../../components/FormDialog';
import { Money } from '../../components/Money';
import { TrackName } from '../../components/TrackName';
import { SelectField } from '../../components/fields/SelectField';
import { TextField } from '../../components/fields/TextField';
import { fmt, ru } from '../../i18n/ru';
import { SimpleTable, Td } from '../owners/components/Fact';
import {
  defaultPicks,
  percentText,
  pickedBody,
  pickedState,
  ruleCandidates,
  termState,
  type RecoupClass,
  type RecoupTermAction,
} from './recoup-view';
import type { ArtistDetail } from '@erp/shared/api-responses';

const t = ru.ads;
const r = t.recoup;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
// 0–100 with at most two decimals (the server refuses more; a text check, no number)
const PERCENT = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;
/** The «по умолчанию» option of the bearer select: no sublabel in the rule (the sublabel of the ISRC, else the payer). */
const DEFAULT_BEARER = 'default';

/** The sublabel select of a rule (`field-recoup-bearer`): «по умолчанию» or a sublabel of the register. */
export function BearerSelect(props: { name: string; label: string; value: string | null; onChange: (id: string | null) => void; anyLabel?: string }) {
  const list = useQuery(sublabelQueries.list());
  const first = props.anyLabel !== undefined ? { id: DEFAULT_BEARER, label: props.anyLabel } : { id: DEFAULT_BEARER, label: t.terms.defaultBearer };
  return (
    <SelectField
      name={props.name}
      label={props.label}
      value={props.value ?? DEFAULT_BEARER}
      onChange={(v) => props.onChange(v === DEFAULT_BEARER ? null : v)}
      options={[first, ...(list.data ?? []).map((s) => ({ id: s.id, label: s.name }))]}
    />
  );
}

/** The name of a bearer sublabel of a rule; null = the default bearer. */
export function useSublabelName(): (id: string | null) => string {
  const list = useQuery(sublabelQueries.list());
  return (id) => (id === null ? t.terms.defaultBearer : (list.data?.find((s) => s.id === id)?.name ?? id));
}

/**
 * The preview → apply of no-recoup actions (D-342): «Проверить» (`POST /ads/recoup-terms/preview`, nothing written)
 * shows the class of every action, its hints and what the charge of each pseudonym × ISRC × month becomes; «Сохранить»
 * (`POST /ads/recoup-terms/apply`) sends the picked actions with the classes the operator saw (409
 * `recoup_terms_changed` when the world changed: preview again). A changed set of actions needs a new preview.
 * With `selectable` every row has a checkbox, an overlap or an error unchecked by default.
 */
export function useRecoupApply(items: readonly RecoupTermAction[], opts: { ready: boolean; needs?: string; selectable?: boolean; onDone: () => void }) {
  const key = JSON.stringify(items);
  const [preview, setPreview] = useState<{ key: string; result: RecoupTermsPreview; picks: boolean[] } | null>(null);
  const check = useAction(() => api.ads.previewRecoupTerms({ items: [...items] }), { invalidate: 'reference' });
  const current = preview?.key === key ? preview : null;
  const classes = (current?.result.rows ?? []).map((x) => x.class as RecoupClass);
  const picks = current?.picks ?? [];
  const state = current ? pickedState(classes, picks) : null;
  const body = pickedBody(items, classes, picks);
  const save = useAction(() => api.ads.applyRecoupTerms(body), {
    invalidate: 'all',
    success: (x) => fmt(r.toast, { created: x.created.length, closed: x.closed.length, cancelled: x.cancelled.length }),
    // the world changed since the preview: the toast says so and the preview is dropped
    handled: (e) => {
      if (e.code === 'recoup_terms_changed') setPreview(null);
      return false;
    },
  });
  const saveReason = !current ? r.previewNeeded : state === 'blocked' ? r.blocked : state === 'nothing' ? r.nothing : undefined;
  const previewButton = (
    <ActionButton
      name="recoup-preview"
      op="POST /ads/recoup-terms/preview"
      variant="secondary"
      isPending={check.isPending}
      isDisabled={!opts.ready || items.length === 0}
      reason={opts.needs ?? t.rule.needs}
      onPress={() =>
        check.mutate(undefined, {
          onSuccess: (res) => setPreview({ key, result: res, picks: defaultPicks(res.rows.map((x) => x.class as RecoupClass)) }),
        })
      }
    >
      {r.preview}
    </ActionButton>
  );
  const saveButton = (
    <ActionButton
      name="recoup-submit"
      op="POST /ads/recoup-terms/apply"
      isPending={save.isPending}
      isDisabled={saveReason !== undefined}
      reason={saveReason}
      onPress={() => save.mutate(undefined, { onSuccess: opts.onDone })}
    >
      {r.submit}
    </ActionButton>
  );
  const panel = current ? (
    <RecoupPreviewPanel
      result={current.result}
      picks={opts.selectable ? current.picks : undefined}
      onPick={(i, v) => setPreview((p) => (p ? { ...p, picks: p.picks.map((x, j) => (j === i ? v : x)) } : p))}
    />
  ) : null;
  return { previewButton, saveButton, panel };
}

/** The answer of a preview: the totals by class, a row per action, the changes of the charge. */
function RecoupPreviewPanel(props: { result: RecoupTermsPreview; picks?: boolean[]; onPick: (i: number, v: boolean) => void }) {
  const res = props.result;
  const c = r.cols;
  const tt = res.totals;
  return (
    <div className="flex flex-col gap-2" data-testid="recoup-preview">
      <p
        className="text-sm"
        data-testid="recoup-preview-totals"
        data-new={tt.new}
        data-replaces={tt.replaces}
        data-unchanged={tt.unchanged}
        data-overlap={tt.overlap}
        data-closes={tt.closes}
        data-cancels={tt.cancels}
        data-error={tt.error}
      >
        {fmt(r.totals, { ...tt })}
      </p>
      <SimpleTable head={[...(props.picks ? [c.pick] : []), c.row, c.artist, c.isrc, c.percent, c.period, c.klass, c.warnings]}>
        {res.rows.map((x) => (
          <tr key={x.index} data-testid={`recoup-preview-row-${x.index}`} data-class={x.class} data-isrc={x.isrc ?? ''}>
            {props.picks ? (
              <Td>
                <input
                  type="checkbox"
                  data-testid={`recoup-pick-${x.index}`}
                  checked={props.picks[x.index] === true}
                  onChange={(e) => props.onPick(x.index, e.target.checked)}
                />
              </Td>
            ) : null}
            <Td>{x.index + 1}</Td>
            <Td>{x.pseudonym ?? '—'}</Td>
            <Td>{x.isrc ?? '—'}</Td>
            <Td>{x.recoveryPercent !== null ? `${percentText(x.recoveryPercent)} %` : ''}</Td>
            <Td>{x.validFrom ? `${x.validFrom.slice(0, 7)} → ${x.validTo ? x.validTo.slice(0, 7) : t.terms.open}` : ''}</Td>
            <Td col="class">
              <span className={x.class === 'error' || x.class === 'overlap' ? 'text-danger' : ''}>
                {r.classes[x.class]}
                {x.error ? `: ${x.error.message}` : ''}
                {x.newValidTo ? ` (${x.newValidTo.slice(0, 7)})` : ''}
              </span>
            </Td>
            <Td>
              <span className="flex flex-col text-xs text-warning">
                {x.warnings.map((w) => (
                  <span key={w.code} data-testid={`recoup-warning-${w.code}`}>
                    {fmt(r.warningText, { code: r.warnings[w.code], first: w.firstMonth, last: w.lastMonth, n: w.months })}
                  </span>
                ))}
              </span>
            </Td>
          </tr>
        ))}
      </SimpleTable>
      <div className="text-sm font-medium">{r.changes}</div>
      {res.changes.length === 0 ? (
        <span className="text-sm text-muted" data-testid="recoup-no-changes">
          {r.noChanges}
        </span>
      ) : (
        <SimpleTable head={[r.changeCols.artist, r.changeCols.isrc, r.changeCols.month, r.changeCols.before, r.changeCols.after, r.changeCols.change]} testId="recoup-changes">
          {res.changes.map((x) => (
            <tr key={`${x.artistId}|${x.isrc}|${x.month}`} data-testid={`recoup-change-${x.artistId}-${x.isrc}-${x.month}`}>
              <Td>{x.pseudonym}</Td>
              <Td>{x.isrc}</Td>
              <Td>{x.month}</Td>
              <Td col="before">
                <Money value={x.before} />
              </Td>
              <Td col="after">
                <Money value={x.after} />
              </Td>
              <Td col="positionChange">
                <Money value={x.positionChange} />
              </Td>
            </tr>
          ))}
          <tr data-testid="recoup-changes-total" className="font-medium">
            <Td>{r.changeTotal}</Td>
            <Td />
            <Td />
            <Td col="before">
              <Money value={res.totals.before} />
            </Td>
            <Td col="after">
              <Money value={res.totals.after} />
            </Td>
            <Td col="positionChange">
              <Money value={res.totals.positionChange} />
            </Td>
          </tr>
        </SimpleTable>
      )}
    </div>
  );
}

/** The fields of a `set` action shared by the rule dialogs: percent, from, to (inclusive), bearer, comment. */
function useRuleFields(init: { percent?: string; from?: string }) {
  const [percent, setPercent] = useState(init.percent ?? '0');
  const [from, setFrom] = useState(init.from ?? '');
  const [to, setTo] = useState('');
  const [bearer, setBearer] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const ready = PERCENT.test(percent.trim()) && MONTH.test(from.trim()) && (to.trim() === '' || MONTH.test(to.trim()));
  const action = (artistId: string, isrc: string): RecoupTermAction => ({
    action: 'set',
    artistId,
    isrc,
    recoveryPercent: percent.trim(),
    from: from.trim(),
    ...(to.trim() ? { to: to.trim() } : {}),
    ...(bearer ? { bearerSublabelId: bearer } : {}),
    ...(comment.trim() ? { comment: comment.trim() } : {}),
  });
  const fields = (
    <>
      <TextField name="recoup-percent" label={t.rule.percent} value={percent} onChange={setPercent} isRequired placeholder="0" />
      <TextField name="recoup-from" label={t.rule.from} value={from} onChange={setFrom} isRequired placeholder="2026-01" />
      <TextField name="recoup-to" label={t.rule.to} value={to} onChange={setTo} placeholder="2026-12" />
      <BearerSelect name="recoup-bearer" label={t.rule.bearer} value={bearer} onChange={setBearer} />
      <span className="text-xs text-muted">{t.terms.defaultBearerHint}</span>
      <TextField name="recoup-comment" label={t.rule.comment} value={comment} onChange={setComment} />
    </>
  );
  return { ready, action, fields };
}

/**
 * «Правило no-recoup» of one pseudonym on one ISRC (from the percent of P6 «Реклама»): a new rule, or a replacement from
 * a month of the open one (class `replaces`: one save closes the old and writes the new).
 */
export function RuleDialog(props: { artistId: string; pseudonym: string; isrc: string; month?: string; percent?: string; onClose: () => void }) {
  const f = useRuleFields({ from: props.month, percent: props.percent });
  const items = [f.action(props.artistId, props.isrc)];
  const apply = useRecoupApply(items, { ready: f.ready, onDone: props.onClose });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.rule.title}
      subtitle={t.rule.subtitle}
      footer={
        <>
          {apply.previewButton}
          {apply.saveButton}
        </>
      }
    >
      <div className="text-sm" data-testid="recoup-rule-target">
        {fmt(t.rule.lines.artist, { pseudonym: props.pseudonym })} · {fmt(t.rule.lines.isrc, { isrc: props.isrc })}
      </div>
      {f.fields}
      {apply.panel}
    </FormDialog>
  );
}

/** «Закрыть» a rule from a month (its last month inclusive) through the preview. */
export function CloseTermDialog(props: { term: RecoupTermView; onClose: () => void }) {
  const [month, setMonth] = useState(props.term.to ?? '');
  const items: RecoupTermAction[] = [{ action: 'close', id: props.term.id, lastMonth: month.trim() }];
  const apply = useRecoupApply(items, { ready: MONTH.test(month.trim()), onDone: props.onClose });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.rule.closeTitle}
      footer={
        <>
          {apply.previewButton}
          {apply.saveButton}
        </>
      }
    >
      <TermLine term={props.term} />
      <TextField name="recoup-close-month" label={t.rule.closeMonth} value={month} onChange={setMonth} isRequired placeholder="2026-06" />
      {apply.panel}
    </FormDialog>
  );
}

/** «Отменить» a rule (the past recalculated) through the preview. */
export function CancelTermDialog(props: { term: RecoupTermView; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const items: RecoupTermAction[] = [{ action: 'cancel', id: props.term.id, reason: reason.trim() }];
  const apply = useRecoupApply(items, { ready: reason.trim() !== '', onDone: props.onClose });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.rule.cancelTitle}
      subtitle={t.rule.cancelHint}
      footer={
        <>
          {apply.previewButton}
          {apply.saveButton}
        </>
      }
    >
      <TermLine term={props.term} />
      <TextField name="recoup-cancel-reason" label={t.rule.cancelReason} value={reason} onChange={setReason} isRequired />
      {apply.panel}
    </FormDialog>
  );
}

/** «Основание» of a rule: the comment, the only change without a preview (the money does not move). */
export function TermCommentDialog(props: { term: RecoupTermView; onClose: () => void }) {
  const [comment, setComment] = useState(props.term.comment);
  const run = useAction(() => api.ads.updateRecoupTerm(props.term.id, { comment: comment.trim() }), {
    invalidate: 'all',
    success: () => t.rule.commentToast,
  });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={t.rule.commentTitle}
      footer={
        <ActionButton
          name="recoup-comment-submit"
          op="PATCH /ads/recoup-terms/:id"
          isPending={run.isPending}
          isDisabled={comment.trim() === props.term.comment}
          onPress={() => run.mutate(undefined, { onSuccess: props.onClose })}
        >
          {t.rule.commentSubmit}
        </ActionButton>
      }
    >
      <TermLine term={props.term} />
      <TextField name="recoup-comment-edit" label={t.rule.comment} value={comment} onChange={setComment} />
    </FormDialog>
  );
}

function TermLine(props: { term: RecoupTermView }) {
  const x = props.term;
  return (
    <div className="text-sm">
      {x.isrc} · {percentText(x.recoveryPercent)} % · {fmt(t.terms.period, { from: x.from, to: x.to ?? t.terms.open })}
    </div>
  );
}

/**
 * «Добавить правила» of a pseudonym (P12): the tracks where it is a split row (not MC) with a share above 0 in at least
 * one version, checkboxes, one percent and period → the preview row by row (an overlap unchecked) → the apply.
 */
export function ArtistAddTermsDialog(props: { detail: ArtistDetail; onClose: () => void }) {
  const a = t.artist;
  const artistId = props.detail.artist.id;
  const candidates = ruleCandidates(props.detail, artistId);
  const tracks = useTracks(candidates);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const f = useRuleFields({});
  const items = candidates.filter((i) => chosen.has(i)).map((i) => f.action(artistId, i));
  const apply = useRecoupApply(items, { ready: f.ready && items.length > 0, selectable: true, onDone: props.onClose });
  const toggle = (isrc: string, on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(isrc);
      else next.delete(isrc);
      return next;
    });
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : props.onClose())}
      title={fmt(a.addTitle, { pseudonym: props.detail.artist.pseudonym })}
      subtitle={a.addHint}
      footer={
        <>
          {apply.previewButton}
          {apply.saveButton}
        </>
      }
    >
      <div className="flex flex-col gap-1 text-sm" data-testid="recoup-candidates" data-count={candidates.length}>
        <span className="flex items-center gap-2 font-medium">
          {a.candidates}
          <button type="button" className="text-xs text-accent hover:underline" data-testid="recoup-candidates-all" onClick={() => setChosen(new Set(candidates))}>
            {a.pickAll}
          </button>
          <button type="button" className="text-xs text-accent hover:underline" data-testid="recoup-candidates-none" onClick={() => setChosen(new Set())}>
            {a.pickNone}
          </button>
        </span>
        {candidates.length === 0 ? <span className="text-muted">{a.noCandidates}</span> : null}
        {candidates.map((isrc) => (
          <label key={isrc} className="flex items-center gap-2" data-testid={`recoup-candidate-${isrc}`}>
            <input type="checkbox" data-testid={`field-recoup-candidate-${isrc}`} checked={chosen.has(isrc)} onChange={(e) => toggle(isrc, e.target.checked)} />
            <TrackName isrc={isrc} track={tracks.track(isrc)} />
          </label>
        ))}
      </div>
      {f.fields}
      {apply.panel}
    </FormDialog>
  );
}

type TermDialog = { kind: 'close' | 'cancel' | 'comment'; term: RecoupTermView };

/**
 * A list of no-recoup rules with their actions (P22 «No-recoup», P6 the rules of a track, P12 the rules of a
 * pseudonym): pseudonym, track, percent, period (the last month inclusive), bearer, basis, state; «Закрыть» and
 * «Отменить» go through the preview, «Основание» is the comment alone.
 */
export function RecoupTermsTable(props: { terms: readonly RecoupTermView[]; testId: string; hide?: 'artist' | 'isrc'; empty?: ReactNode }) {
  const c = t.terms.cols;
  const [dialog, setDialog] = useState<TermDialog | null>(null);
  const tracks = useTracks(props.terms.map((x) => x.isrc));
  const bearerName = useSublabelName();
  const head = [
    ...(props.hide === 'artist' ? [] : [c.artist]),
    ...(props.hide === 'isrc' ? [] : [c.isrc]),
    c.percent,
    c.period,
    c.bearer,
    c.comment,
    c.state,
    c.actions,
  ];
  if (props.terms.length === 0) return <span className="text-sm text-muted" data-testid={`${props.testId}-empty`}>{props.empty ?? t.terms.empty}</span>;
  return (
    <>
      <SimpleTable head={head} testId={props.testId}>
        {props.terms.map((x) => {
          const state = termState(x);
          return (
            <tr key={x.id} data-testid={`recoup-term-${x.id}`} data-state={state} data-isrc={x.isrc} data-artist-id={x.artistId}>
              {props.hide === 'artist' ? null : (
                <Td col="artist">
                  <EntityLink kind="artist" id={x.artistId} label={tracks.artist(x.artistId)?.pseudonym ?? x.artistId} />
                </Td>
              )}
              {props.hide === 'isrc' ? null : (
                <Td col="isrc">
                  <TrackName isrc={x.isrc} track={tracks.track(x.isrc)} />
                </Td>
              )}
              <Td col="percent">
                <span className="font-medium text-accent">{percentText(x.recoveryPercent)} %</span>
              </Td>
              <Td col="period">{fmt(t.terms.period, { from: x.from, to: x.to ?? t.terms.open })}</Td>
              <Td col="bearer">
                <span title={x.bearerSublabelId ? undefined : t.terms.defaultBearerHint}>{bearerName(x.bearerSublabelId)}</span>
              </Td>
              <Td col="comment">{x.comment}</Td>
              <Td col="state">
                <span className={state === 'cancelled' ? 'text-danger' : state === 'open' ? 'text-success' : 'text-muted'}>{t.terms.states[state]}</span>
                {x.cancelReason ? <span className="block text-xs text-muted">{fmt(t.terms.cancelledBy, { reason: x.cancelReason })}</span> : null}
              </Td>
              <Td>
                {state === 'cancelled' ? null : (
                  <span className="flex flex-wrap gap-1">
                    <ActionButton name="recoup-term-close" op="POST /ads/recoup-terms/preview" variant="secondary" compact onPress={() => setDialog({ kind: 'close', term: x })}>
                      {t.terms.close}
                    </ActionButton>
                    <ActionButton name="recoup-term-cancel" op="POST /ads/recoup-terms/preview" variant="danger" compact onPress={() => setDialog({ kind: 'cancel', term: x })}>
                      {t.terms.cancel}
                    </ActionButton>
                    <ActionButton name="recoup-term-comment" op="PATCH /ads/recoup-terms/:id" variant="tertiary" compact onPress={() => setDialog({ kind: 'comment', term: x })}>
                      {t.terms.comment}
                    </ActionButton>
                  </span>
                )}
              </Td>
            </tr>
          );
        })}
      </SimpleTable>
      {dialog?.kind === 'close' ? <CloseTermDialog term={dialog.term} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'cancel' ? <CancelTermDialog term={dialog.term} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'comment' ? <TermCommentDialog term={dialog.term} onClose={() => setDialog(null)} /> : null}
    </>
  );
}
