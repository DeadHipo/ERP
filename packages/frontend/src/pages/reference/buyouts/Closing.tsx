import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BuyoutClosing, BuyoutDeal } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { buyoutQueries } from '../../../api/queries/buyouts';
import { useAction } from '../../../api/queries/core';
import { ActionButton } from '../../../components/ActionButton';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { EntityLink } from '../../../components/EntityLink';
import { FormDialog } from '../../../components/FormDialog';
import { Money } from '../../../components/Money';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { QueryView } from '../../../components/PageState';
import { TextField } from '../../../components/fields/TextField';
import { dayText } from '../../../lib/buyouts';
import { fmt, ru } from '../../../i18n/ru';

const t = ru.buyouts.closing;
type Seller = BuyoutClosing['sellers'][number];
type Book = Seller['books'][number];
type Target = { seller: Seller; book: Book };
const key = (s: Seller, b: Book) => `${s.artistId}-${b.labelId ?? 'none'}`;
const AMOUNT = /^\d+(\.\d{1,2})?$/;

/**
 * P39 the tab «Закрытие» (D-335): per seller and book the recommended closing (the seller's confirmed money on the
 * bought ISRCs before the month of the buyout) and the frozen one; the operator sets, changes or removes it.
 */
export function Closing({ deal, live }: { deal: BuyoutDeal; live: boolean }) {
  const closing = useQuery(buyoutQueries.closing(deal.id));
  const [edit, setEdit] = useState<Target | null>(null);
  const [remove, setRemove] = useState<Target | null>(null);
  const unset = useAction(
    (x: Target) => api.buyouts.setClosing(deal.id, { artistId: x.seller.artistId, ...(x.book.bookId ? { bookId: x.book.bookId } : { bookLabelId: x.book.labelId ?? '' }), amount: '0' }),
    { invalidate: 'all', success: () => t.removed },
  );
  const canWrite = live && deal.documentId !== null;
  return (
    <section className="flex flex-col gap-2" data-testid="buyout-closing">
      <p className="text-sm text-muted">{t.intro}</p>
      <p className="text-xs text-muted">{t.recommendedHint}</p>
      {live && deal.documentId === null ? (
        <p className="text-sm text-warning" data-testid="buyout-closing-no-document">
          {t.noDocument}
        </p>
      ) : null}
      <QueryView query={closing}>
        {(data) =>
          data.sellers.length === 0 ? (
            <p className="text-sm text-muted">{t.none}</p>
          ) : (
            <SimpleTable
              testId="buyout-closing-table"
              headers={[t.cols.seller, t.cols.book, t.cols.buyoutDate, t.cols.isrcs, t.cols.recommended, t.cols.closing, t.cols.actions]}
            >
              {data.sellers.flatMap((s) =>
                s.books.map((b) => (
                  <tr
                    key={key(s, b)}
                    data-testid={`buyout-closing-${key(s, b)}`}
                    data-recommended={b.recommended}
                    data-closing={b.closing?.amount ?? ''}
                    className="border-t border-border"
                  >
                    <Td col="seller">
                      <EntityLink kind="artist" id={s.artistId} label={s.pseudonym} />
                    </Td>
                    <Td col="book">{b.labelName ?? t.noBook}</Td>
                    <Td col="buyoutDate">{s.buyoutDate ? dayText(s.buyoutDate) : '—'}</Td>
                    <Td col="isrcs">{s.isrcCount}</Td>
                    <Td col="recommended">
                      <Money value={b.recommended} />
                    </Td>
                    <Td col="closing">
                      {b.closing ? (
                        <span title={b.closing.comment}>
                          <Money value={b.closing.amount} />
                        </span>
                      ) : (
                        <span className="text-muted">{t.open}</span>
                      )}
                    </Td>
                    <Td col="actions">
                      {canWrite && b.labelId !== null && s.buyoutDate !== null ? (
                        <div className="flex gap-2">
                          <ActionButton
                            name={`buyout-close-${key(s, b)}`}
                            op="POST /buyouts/:id/closing"
                            variant={b.closing ? 'secondary' : 'primary'}
                            onPress={() => setEdit({ seller: s, book: b })}
                          >
                            {b.closing ? t.change : t.close}
                          </ActionButton>
                          {b.closing ? (
                            <ActionButton
                              name={`buyout-unclose-${key(s, b)}`}
                              op="POST /buyouts/:id/closing"
                              variant="danger"
                              onPress={() => setRemove({ seller: s, book: b })}
                            >
                              {t.remove}
                            </ActionButton>
                          ) : null}
                        </div>
                      ) : null}
                    </Td>
                  </tr>
                )),
              )}
            </SimpleTable>
          )
        }
      </QueryView>
      {edit ? <ClosingDialog dealId={deal.id} target={edit} onClose={() => setEdit(null)} /> : null}
      {remove ? (
        <ConfirmDialog
          isOpen
          onOpenChange={(o) => (o ? null : setRemove(null))}
          title={fmt(t.removeTitle, { seller: remove.seller.pseudonym })}
          lines={[t.removeBody]}
          isPending={unset.isPending}
          onConfirm={() => unset.mutate(remove, { onSuccess: () => setRemove(null) })}
        />
      ) : null}
    </section>
  );
}

function ClosingDialog({ dealId, target, onClose }: { dealId: string; target: Target; onClose: () => void }) {
  const { seller, book } = target;
  const [amount, setAmount] = useState(book.closing?.amount ?? book.recommended);
  const [comment, setComment] = useState(book.closing?.comment ?? '');
  const run = useAction(
    () =>
      api.buyouts.setClosing(dealId, {
        artistId: seller.artistId,
        ...(book.bookId ? { bookId: book.bookId } : { bookLabelId: book.labelId ?? '' }),
        amount: amount.trim(),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
    { invalidate: 'all', success: () => t.saved },
  );
  const valid = AMOUNT.test(amount.trim());
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : onClose())}
      title={fmt(t.dialogTitle, { seller: seller.pseudonym })}
      subtitle={fmt(t.dialogSubtitle, { book: book.labelName ?? t.noBook, month: seller.boundMonth ?? '' })}
      footer={
        <ActionButton
          name="buyout-closing-submit"
          op="POST /buyouts/:id/closing"
          isDisabled={!valid}
          reason={ru.actions.hints.fillFields}
          isPending={run.isPending}
          onPress={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          {t.submit}
        </ActionButton>
      }
    >
      <TextField name="closing-amount" label={t.amount} value={amount} onChange={setAmount} isRequired />
      <button type="button" className="self-start text-xs text-accent hover:underline" data-testid="closing-use-recommended" onClick={() => setAmount(book.recommended)}>
        {fmt(t.useRecommended, { amount: book.recommended })}
      </button>
      <TextField name="closing-comment" label={t.comment} value={comment} onChange={setComment} />
    </FormDialog>
  );
}
