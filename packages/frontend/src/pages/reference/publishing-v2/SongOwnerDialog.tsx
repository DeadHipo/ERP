import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { ActionButton } from '../../../components/ActionButton';
import { FormDialog } from '../../../components/FormDialog';
import { QueryView } from '../../../components/PageState';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { fmt, ru } from '../../../i18n/ru';
import { formatDateTime } from '../../../lib/datetime';
import { formatCount } from '../../../lib/money';

const t = ru.reference.publishingV2;
const o = t.songOwner;

/**
 * D-279: the owner of one song. The suggestion comes from the backend: the owners the ISRCs of the song lead to (its
 * confirmed ISRCs, else the tracks with its title), the most ISRCs first. The dialog only shows it; the operator decides.
 */
export function SongOwnerDialog(props: { song: { songId: string; title: string }; onClose: () => void }) {
  const query = useQuery(publishingV2Queries.songCandidates(props.song.songId));
  const data = query.data;
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
  const [other, setOther] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!data || chosen !== null) return;
    if (data.songOwner) setChosen({ id: data.songOwner.ownerId, name: data.songOwner.ownerName });
    else {
      // the leader is preselected only when it is the one owner every ISRC leads to
      const [first, second] = data.ownerSuggestions.owners;
      if (first && !second && first.isrcs.length === data.ownerSuggestions.isrcs.length) setChosen({ id: first.ownerId, name: first.ownerName });
    }
  }, [data, chosen]);
  const run = useAction((ownerId: string | null) => api.publishingV2.setSongOwner(props.song.songId, ownerId), {
    invalidate: 'all',
    success: (r) => (r.ownerId ? fmt(o.saved, { name: props.song.title, owner: r.ownerName ?? '' }) : fmt(o.cleared, { name: props.song.title })),
  });
  const names = new Map((data?.ownerSuggestions.owners ?? []).map((x) => [x.ownerId, x.ownerName]));
  const total = data?.ownerSuggestions.isrcs.length ?? 0;
  const pick = (id: string, name: string) => setChosen({ id, name });
  return (
    <FormDialog
      isOpen
      onOpenChange={(open) => (open ? null : props.onClose())}
      title={fmt(o.title, { name: props.song.title })}
      subtitle={o.hint}
      footer={
        <div className="flex gap-2">
          {data?.songOwner ? (
            <ActionButton
              name="song-owner-clear"
              op="POST /publishing-v2/songs/:id/owner"
              variant="secondary"
              isPending={run.isPending}
              onPress={() => run.mutate(null, { onSuccess: props.onClose })}
            >
              {o.clear}
            </ActionButton>
          ) : null}
          <ActionButton
            name="song-owner-submit"
            op="POST /publishing-v2/songs/:id/owner"
            isPending={run.isPending}
            isDisabled={chosen === null}
            reason={o.needsOwner}
            onPress={() => chosen && run.mutate(chosen.id, { onSuccess: props.onClose })}
          >
            {o.save}
          </ActionButton>
        </div>
      }
    >
      <QueryView query={query}>
        {(d) => (
          <div className="flex flex-col gap-3 text-sm" data-testid="song-owner-dialog" data-via={d.ownerVia ?? ''}>
            <div className="text-muted">
              <div>{fmt(o.songwriter, { name: d.songwriter })}</div>
              <div data-testid="song-owner-songwriter-owner">
                {d.songwriterOwner ? fmt(o.songwriterOwner, { name: d.songwriterOwner.ownerName }) : o.songwriterUnlinked}
              </div>
            </div>
            {d.songOwner ? (
              <div data-testid="song-owner-current">
                {fmt(o.current, { name: d.songOwner.ownerName })}
                <span className="text-muted"> · {fmt(o.decided, { by: d.songOwner.decidedBy, at: formatDateTime(d.songOwner.decidedAt) })}</span>
              </div>
            ) : null}
            {d.ownerId ? (
              <p data-testid="song-owner-artist" data-state={d.songArtist.state}>
                {fmt(o.artistLine[d.songArtist.state], { name: d.songArtist.artists[0]?.pseudonym ?? '', names: d.songArtist.artists.map((a) => a.pseudonym).join(', ') })}
              </p>
            ) : null}
            <p className="text-muted" data-testid="song-owner-basis" data-basis={d.ownerSuggestions.basis}>
              {o.basis[d.ownerSuggestions.basis]}
            </p>
            {d.ownerSuggestions.owners.length === 0 ? (
              <p className="text-muted" data-testid="song-owner-no-suggestions">{o.noOwners}</p>
            ) : (
              <fieldset className="flex flex-col gap-1" data-testid="song-owner-suggestions">
                {d.ownerSuggestions.owners.map((s) => (
                  <label
                    key={s.ownerId}
                    className="flex items-start gap-2 rounded-lg px-2 py-1 hover:bg-default/50"
                    data-testid={`song-owner-option-${s.ownerId}`}
                  >
                    <input
                      type="radio"
                      name="song-owner"
                      className="mt-1"
                      checked={chosen?.id === s.ownerId}
                      onChange={() => pick(s.ownerId, s.ownerName)}
                    />
                    <span>
                      <b>{s.ownerName}</b>
                      {s.pseudonyms.length > 0 ? ` · ${s.pseudonyms.join(', ')}` : ''}
                      <span className="block text-xs text-muted">
                        {fmt(o.byIsrcs, { count: formatCount(s.isrcs.length), of: formatCount(total) })} ·{' '}
                        <span className={s.hasTerms ? undefined : 'text-warning'}>{s.hasTerms ? o.hasTerms : o.noTerms}</span>
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {other && !d.ownerSuggestions.owners.some((s) => s.ownerId === other.id) ? (
              <label className="flex items-start gap-2 rounded-lg px-2 py-1 hover:bg-default/50" data-testid={`song-owner-option-${other.id}`}>
                <input type="radio" name="song-owner" className="mt-1" checked={chosen?.id === other.id} onChange={() => pick(other.id, other.name)} />
                <b>{other.name}</b>
              </label>
            ) : null}
            <EntityPicker
              name="song-owner-other"
              label={o.other}
              kind="owners"
              value={other?.id ?? null}
              onChange={(id, label) => {
                if (!id) return;
                setOther({ id, name: label });
                pick(id, label);
              }}
            />
            {d.ownerSuggestions.isrcs.length > 0 ? (
              <details data-testid="song-owner-isrcs">
                <summary className="cursor-pointer text-accent">
                  {o.isrcs} ({formatCount(d.ownerSuggestions.isrcs.length)})
                </summary>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {d.ownerSuggestions.isrcs.map((x) => (
                    <li key={x.isrc} data-testid={`song-owner-isrc-${x.isrc}`}>
                      <span className="tabular-nums">{x.isrc}</span> · {x.title}
                      <span className="text-muted"> · {x.owners.length > 0 ? x.owners.map((id) => names.get(id) ?? id).join(', ') : t.noSplit}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )}
      </QueryView>
    </FormDialog>
  );
}
