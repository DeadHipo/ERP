import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { Book } from '@erp/shared/api-responses';
import { labelQueries } from '../api/queries/labels';
import { ru } from '../i18n/ru';
import { useLabel } from './label';
import { readStorage, writeStorage } from './storage';

/** The storage key of the book switch (D-425): the id of a book of the label of the switch, '' = every book. */
export const BOOK_KEY = 'erp.book';
const EVENT = 'erp:book';
/** The query parameter that carries the book of the view; the URL wins over the stored value. */
export const BOOK_PARAM = 'book';

const getStoredBook = (): string => (readStorage('local', BOOK_KEY) ?? '').trim();
function setStoredBook(id: string): void {
  writeStorage('local', BOOK_KEY, id.trim());
  window.dispatchEvent(new Event(EVENT));
}
function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

const NONE: readonly Book[] = [];

/** The books of an own label (D-425), the main one first; none under «Все» or while `GET /labels` loads. */
export function useBooksOf(labelId: string): readonly Book[] {
  const labels = useQuery(labelQueries.list());
  return labels.data?.find((l) => l.id === labelId)?.books ?? NONE;
}

/**
 * The book the operator looks at (D-425): all the finances of a label are kept per book and nothing nets between
 * books. `?book=` of the URL when present, else the stored value; a book that is not of the label of the switch is no
 * book. `bookId` '' = every book of the label: the money reads carry no `book=`. `multi` = the label has several
 * books (only then the switch is shown and a money write must name its book).
 */
export function useBook(): { bookId: string; books: readonly Book[]; multi: boolean; setBook: (id: string) => void } {
  const { labelId } = useLabel();
  const books = useBooksOf(labelId);
  const [params, setParams] = useSearchParams();
  const stored = useSyncExternalStore(subscribe, getStoredBook, () => '');
  const fromUrl = params.get(BOOK_PARAM);
  const asked = fromUrl ?? stored;
  const bookId = books.length > 1 && books.some((b) => b.id === asked) ? asked : '';
  // the URL wins, as for the label (only when its value changes)
  const synced = useRef<string | null>(null);
  useEffect(() => {
    if (fromUrl !== null && fromUrl !== synced.current && fromUrl !== getStoredBook()) setStoredBook(fromUrl);
    synced.current = fromUrl;
  }, [fromUrl]);
  const setBook = useCallback(
    (id: string) => {
      setStoredBook(id);
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (id) next.set(BOOK_PARAM, id);
          else next.delete(BOOK_PARAM);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return { bookId, books, multi: books.length > 1, setBook };
}

/** The book of the view as a query object to spread into a money read (`book=<id>`), nothing for every book. */
export const bookQuery = (bookId: string): { book?: string } => (bookId ? { book: bookId } : {});

/**
 * The book a money write of a page is made in (D-425): the label of the switch and, when the label has several books,
 * the book of the switch. Closed under «Все» (as `useWriteLabel`) and under «все книги» of a label with several books;
 * `reason` says why next to the button. `bookId` '' with one book: the API takes the only book of the label.
 */
export function useWriteBook(): { labelId: string; bookId: string; bookName: string; closed: boolean; reason: string } {
  const { labelId } = useLabel();
  const { bookId, books, multi } = useBook();
  const bookName = books.find((b) => b.id === bookId)?.name ?? '';
  if (labelId === '') return { labelId, bookId: '', bookName, closed: true, reason: ru.shell.label.pick };
  if (multi && bookId === '') return { labelId, bookId: '', bookName, closed: true, reason: ru.shell.book.pick };
  return { labelId, bookId, bookName, closed: false, reason: '' };
}

/**
 * The book of a dialog's write (D-425): the books of the dialog's label; the default is the book of the switch when it
 * is of that label, else the main book. `needed` = the label has several books (only then the field is shown);
 * `bookId` '' while the label has no books loaded.
 */
export function useBookChoice(labelId: string): { bookId: string; setBookId: (id: string) => void; books: readonly Book[]; needed: boolean; bookName: string } {
  const books = useBooksOf(labelId);
  const { bookId: switchBook } = useBook();
  const [chosen, setChosen] = useState<{ labelId: string; bookId: string } | null>(null);
  const fallback = books.find((b) => b.id === switchBook)?.id ?? books.find((b) => b.isMain)?.id ?? books[0]?.id ?? '';
  const bookId = chosen && chosen.labelId === labelId && books.some((b) => b.id === chosen.bookId) ? chosen.bookId : fallback;
  return {
    bookId,
    setBookId: (id: string) => setChosen({ labelId, bookId: id }),
    books,
    needed: books.length > 1,
    bookName: books.find((b) => b.id === bookId)?.name ?? '',
  };
}

/** The name of every book of the organization by id (D-425), for the columns «Книга» of the lists; stable while the names are. */
export function useBookNames(): (bookId: string | null | undefined) => string | null {
  const labels = useQuery(labelQueries.list());
  const key = JSON.stringify((labels.data ?? []).flatMap((l) => l.books.map((b) => [b.id, b.name])));
  return useMemo(() => {
    const names = new Map(JSON.parse(key) as [string, string][]);
    return (bookId: string | null | undefined) => (bookId ? (names.get(bookId) ?? null) : null);
  }, [key]);
}
