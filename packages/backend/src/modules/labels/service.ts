import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { newId } from '../../shared/identifiers';
import { nowIso } from '../../shared/dates';
import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import type { AccountRow, AliasRow, BookCabinetRow, BookRow, LabelRow, SublabelRow } from './repository';
import { createLabelsRepository } from './repository';

/** A sublabel of the register (D-217): a name only. */
export interface SublabelView {
  id: string;
  name: string;
  createdAt: string;
}

const sublabelView = (r: SublabelRow): SublabelView => ({ id: r.id, name: r.name, createdAt: r.createdAt });

/** An own label (since D-232 the only kind): its Believe strings and its Believe accounts. */
export interface LabelView {
  id: string;
  name: string;
  aliases: string[];
  /** The Believe accounts of the label (D-168): its cabinets. */
  accounts: string[];
  /** The books of the label (D-425), the main one first. */
  books: BookView[];
}

/** A book of a label (D-425): a wallet. `cabinets` = the Believe accounts whose reports may be loaded into it. */
export interface BookView {
  id: string;
  labelId: string;
  name: string;
  isMain: boolean;
  createdAt: string;
  cabinets: string[];
}

export interface LabelOfRecord {
  id: string;
  name: string;
}

/** Alias normalisation: NFKC, lower case, white space collapsed and trimmed. */
export const normalizeLabelString = (raw: string): string =>
  raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function createLabelsService(db: Db, org: OrgScope) {
  const repo = createLabelsRepository(db, org);

  const bookView = (b: BookRow, cabinets: BookCabinetRow[]): BookView => ({
    id: b.id,
    labelId: b.labelId,
    name: b.name,
    isMain: b.isMain,
    createdAt: b.createdAt,
    cabinets: cabinets.filter((c) => c.bookId === b.id).map((c) => c.account),
  });
  const view = (l: LabelRow, aliases: AliasRow[], accounts: AccountRow[], books: BookRow[], cabinets: BookCabinetRow[]): LabelView => ({
    id: l.id,
    name: l.name,
    aliases: aliases.filter((a) => a.labelId === l.id).map((a) => a.alias),
    accounts: accounts.filter((a) => a.labelId === l.id).map((a) => a.account),
    books: books.filter((b) => b.labelId === l.id).map((b) => bookView(b, cabinets)),
  });
  const readAll = () =>
    db.snapshot(() => Promise.all([repo.allLabels(), repo.allAliases(), repo.allAccounts(), repo.allBooks(), repo.allBookCabinets()]));
  const mainBookRow = async (labelId: string): Promise<BookRow> => {
    const main = (await repo.allBooks()).find((b) => b.labelId === labelId && b.isMain);
    if (!main) throw new NotFoundError('Main book of label', labelId);
    return main;
  };

  const service = {
    /** An own label (D-232: the only kind; a sublabel is the register, D-217). */
    async createLabel(input: { name: string }): Promise<LabelView> {
      const name = input.name.trim();
      if (!name) throw new ValidationError('Label name is empty');
      return repo.transaction(async () => {
        // one name per organization (labels_org_name, D-170); writes are serialized, so the check holds at insert
        if (await repo.labelByName(name))
          throw new ConflictError(`A label named "${name}" already exists`, 'label_name_taken');
        // the main book carries the name of its label (D-425), so the two names are taken together
        if (await repo.bookByName(name)) throw new ConflictError(`A book named "${name}" already exists`, 'book_name_taken');
        const id = newId();
        const createdAt = nowIso();
        await repo.insertLabel({ id, name, createdAt });
        await repo.insertBook({ id: newId(), labelId: id, name, isMain: true, createdAt, createdBy: 'label' });
        return service.getLabel(id);
      });
    },

    /** Registers an imprint string as an alias of a label; a string belongs to one label only. */
    async addAlias(labelId: string, alias: string): Promise<LabelView> {
      const norm = normalizeLabelString(alias);
      if (!norm) throw new ValidationError('Alias is empty');
      return repo.transaction(async () => {
        if (!(await repo.getLabel(labelId))) throw new NotFoundError('Label', labelId);
        if (await repo.getAlias(norm))
          throw new ConflictError(`Alias "${alias.trim()}" is already taken`, 'alias_taken');
        await repo.insertAlias({ aliasNorm: norm, alias: alias.trim(), labelId });
        return service.getLabel(labelId);
      });
    },

    async getLabel(id: string): Promise<LabelView> {
      const l = await repo.getLabel(id);
      if (!l) throw new NotFoundError('Label', id);
      const [, aliases, accounts, books, cabinets] = await readAll();
      return view(l, aliases, accounts, books, cabinets);
    },

    /** A Believe account of an own label (D-168): an account belongs to one label. */
    async addAccount(labelId: string, accountRaw: string): Promise<LabelView> {
      const account = accountRaw.trim();
      if (!account) throw new ValidationError('Account is empty');
      return repo.transaction(async () => {
        const l = await repo.getLabel(labelId);
        if (!l) throw new NotFoundError('Label', labelId);
        const taken = await repo.getAccount(account);
        if (taken) throw new ConflictError(`Account ${account} already belongs to a label`, 'account_taken');
        const createdAt = nowIso();
        await repo.insertAccount({ account, labelId: l.id, createdAt });
        // a cabinet of the label enters its main book (D-425); another book takes it by `addBookCabinet`
        await repo.insertBookCabinet({ bookId: (await mainBookRow(l.id)).id, account, createdAt });
        return service.getLabel(l.id);
      });
    },

    /** Removes a Believe account from its own label (D-169); 404 when it is not registered under that label. */
    async removeAccount(labelId: string, accountRaw: string): Promise<LabelView> {
      const account = accountRaw.trim();
      return repo.transaction(async () => {
        if (!(await repo.getLabel(labelId))) throw new NotFoundError('Label', labelId);
        const row = await repo.getAccount(account);
        if (!row || row.labelId !== labelId) throw new NotFoundError(`Believe account of label ${labelId}`, account);
        await repo.deleteCabinetOfAccount(account);
        await repo.deleteAccount(account);
        return service.getLabel(labelId);
      });
    },

    /** Every registered Believe account with its own label (D-168). */
    async listAccounts(): Promise<{ account: string; labelId: string }[]> {
      return (await repo.allAccounts()).map((a) => ({ account: a.account, labelId: a.labelId }));
    },

    async search(
      q: string,
      limit: number,
    ): Promise<{ id: string; name: string }[]> {
      const needle = q.trim();
      if (!needle) return [];
      return (await repo.searchLabels(needle, limit)).map((l) => ({ id: l.id, name: l.name }));
    },

    async listLabels(): Promise<LabelView[]> {
      const [rows, aliases, accounts, books, cabinets] = await readAll();
      return rows.map((l) => view(l, aliases, accounts, books, cabinets));
    },

    /** The books (D-425) of a label, or of every label: the main book of a label first. */
    async listBooks(labelId?: string): Promise<BookView[]> {
      const [books, cabinets] = await db.snapshot(() => Promise.all([repo.allBooks(), repo.allBookCabinets()]));
      return books.filter((b) => labelId === undefined || b.labelId === labelId).map((b) => bookView(b, cabinets));
    },

    async getBook(id: string): Promise<BookView> {
      const b = await repo.getBook(id);
      if (!b) throw new NotFoundError('Book', id);
      return bookView(b, await repo.allBookCabinets());
    },

    /** The main book of a label: where a record of a label with one book goes. */
    async mainBook(labelId: string): Promise<BookView> {
      return bookView(await mainBookRow(labelId), await repo.allBookCabinets());
    },

    /**
     * A new book of a label (D-425): empty, so its money starts at zero. The name is unique in the organization
     * (409 `book_name_taken`); its cabinets are accounts of the label (422 `account_of_other_label`, a new account is
     * registered under the label).
     */
    async createBook(input: { labelId: string; name: string; cabinets?: string[]; createdBy: string }): Promise<BookView> {
      const name = input.name.trim();
      if (!name) throw new ValidationError('Book name is empty');
      return repo.transaction(async () => {
        if (!(await repo.getLabel(input.labelId))) throw new NotFoundError('Label', input.labelId);
        if (await repo.bookByName(name)) throw new ConflictError(`A book named "${name}" already exists`, 'book_name_taken');
        const id = newId();
        await repo.insertBook({ id, labelId: input.labelId, name, isMain: false, createdAt: nowIso(), createdBy: input.createdBy });
        for (const account of input.cabinets ?? []) await service.addBookCabinet(id, account);
        return service.getBook(id);
      });
    },

    async renameBook(id: string, nameRaw: string): Promise<BookView> {
      const name = nameRaw.trim();
      if (!name) throw new ValidationError('Book name is empty');
      return repo.transaction(async () => {
        if (!(await repo.getBook(id))) throw new NotFoundError('Book', id);
        const same = await repo.bookByName(name);
        if (same && same.id !== id) throw new ConflictError(`A book named "${name}" already exists`, 'book_name_taken');
        await repo.renameBook(id, name);
        return service.getBook(id);
      });
    },

    /** A cabinet of a book: an account of the book's label (registered under it when new), never of another label. */
    async addBookCabinet(bookId: string, accountRaw: string): Promise<BookView> {
      const account = accountRaw.trim();
      if (!account) throw new ValidationError('Account is empty');
      return repo.transaction(async () => {
        const b = await repo.getBook(bookId);
        if (!b) throw new NotFoundError('Book', bookId);
        const taken = await repo.getAccount(account);
        if (taken && taken.labelId !== b.labelId)
          throw new ConflictError(`Account ${account} belongs to another label`, 'account_of_other_label', { labelId: taken.labelId });
        const createdAt = nowIso();
        if (!taken) await repo.insertAccount({ account, labelId: b.labelId, createdAt });
        await repo.insertBookCabinet({ bookId, account, createdAt });
        return service.getBook(bookId);
      });
    },

    /** Takes a cabinet out of a book (the account stays the label's); the facade first refuses one with files in the book. */
    async removeBookCabinet(bookId: string, accountRaw: string): Promise<BookView> {
      const account = accountRaw.trim();
      return repo.transaction(async () => {
        const b = await service.getBook(bookId);
        if (!b.cabinets.includes(account)) throw new NotFoundError(`Cabinet of book ${bookId}`, account);
        await repo.deleteBookCabinet(bookId, account);
        return service.getBook(bookId);
      });
    },

    /** In-memory index, built once per facade calculation (one consistent read of the module). */
    async index() {
      const [rows, aliases, accounts, books] = await readAll();
      const byId = new Map(rows.map((l) => [l.id, l]));
      const bookById = new Map(books.map((b) => [b.id, b]));
      const labelOfAccount = new Map(accounts.map((a) => [a.account, a.labelId]));
      const byAlias = new Map(aliases.map((a) => [a.aliasNorm, a.labelId]));
      return {
        normalize: normalizeLabelString,
        /** The name of a label by id. */
        labelName: (id: string): string | undefined => byId.get(id)?.name,
        /** The own label a Believe account is registered under (D-168), undefined for an unregistered account. */
        labelOfAccount: (account: string): string | undefined => labelOfAccount.get(account),
        /** The name of a book by id (D-425). */
        bookName: (id: string): string | undefined => bookById.get(id)?.name,
        /** The label of a book (D-425). */
        labelOfBook: (id: string): string | undefined => bookById.get(id)?.labelId,
        /** The books of a label, the main one first. */
        booksOf: (labelId: string): { id: string; name: string; isMain: boolean }[] =>
          books.filter((b) => b.labelId === labelId).map((b) => ({ id: b.id, name: b.name, isMain: b.isMain })),
        /** Every own label (id, name), by name. */
        ownLabels: (): { id: string; name: string }[] => rows.map((l) => ({ id: l.id, name: l.name })),
        /** The own label of a Believe string; undefined for an unknown string. */
        labelOf(labelString: string): LabelOfRecord | undefined {
          const l = byId.get(byAlias.get(normalizeLabelString(labelString)) ?? '');
          return l ? { id: l.id, name: l.name } : undefined;
        },
      };
    },

    /** The sublabels (D-217), by name. */
    async listSublabels(): Promise<SublabelView[]> {
      return (await repo.allSublabels()).map(sublabelView);
    },

    async getSublabel(id: string): Promise<SublabelView> {
      const r = await repo.getSublabel(id);
      if (!r) throw new NotFoundError('Sublabel', id);
      return sublabelView(r);
    },

    /** A new sublabel: a name, unique in the organization without case (409 `sublabel_name_taken`). */
    async createSublabel(nameRaw: string): Promise<SublabelView> {
      const name = nameRaw.trim();
      if (!name) throw new ValidationError('Sublabel name is empty');
      return repo.transaction(async () => {
        if (await repo.sublabelByName(name))
          throw new ConflictError(`A sublabel named "${name}" already exists`, 'sublabel_name_taken');
        const row: SublabelRow = { id: newId(), name, createdAt: nowIso() };
        await repo.insertSublabel(row);
        return sublabelView(row);
      });
    },

    /** Renames a sublabel; the same rule of a unique name. */
    async renameSublabel(id: string, nameRaw: string): Promise<SublabelView> {
      const name = nameRaw.trim();
      if (!name) throw new ValidationError('Sublabel name is empty');
      return repo.transaction(async () => {
        if (!(await repo.getSublabel(id))) throw new NotFoundError('Sublabel', id);
        const same = await repo.sublabelByName(name);
        if (same && same.id !== id)
          throw new ConflictError(`A sublabel named "${name}" already exists`, 'sublabel_name_taken');
        await repo.renameSublabel(id, name);
        return service.getSublabel(id);
      });
    },
  };
  return service;
}

export type LabelsService = ReturnType<typeof createLabelsService>;
export type LabelsIndex = Awaited<ReturnType<LabelsService['index']>>;
