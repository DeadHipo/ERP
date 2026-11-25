/**
 * Stage 4.3 of the zero-erp integration: the causes of the level 1 differences, as steps from the input the adapter
 * read (`zero_sandbox`, the schema as is) to the input of the ERP.
 *
 * Each step puts back ONE thing the zero-erp schema does not carry (or carries in another form), taken from the ERP
 * input (`erp-input.ts`), on top of the previous steps. `compare.ts` runs the core after every step: what changes at a
 * step is the money of that cause. After the last step the input IS the ERP input, field by field, so the result must
 * equal the ERP: a difference left there would be a cause without a name.
 *
 * The order goes from what decides the allocation of a unit (percent, label, documents, participations) to what
 * decides the balance (operations) and then the gate (payees, holds, answers). The order is part of the measurement:
 * the money of a step is measured with the earlier causes already closed.
 *
 * This file only serves the analysis. The adapter never sees the ERP input; level 1 itself is step 0 (nothing put back).
 */
import type { CoreInput, SplitShareRow } from './input';

export interface Cause {
  id: string;
  /** What the schema as is lacks, in the words of the result document. */
  title: string;
  /** The journal entries and decisions behind the loss. */
  ref: string;
  apply(cur: CoreInput, erp: CoreInput): CoreInput;
}

/** The surviving pseudonym of an id by the merges of the ERP input: the sandbox rows carry the survivor (I-027). */
function survivorOf(erp: CoreInput): (id: string) => string {
  const into = new Map(erp.artists.map((a) => [a.id, a.mergedInto]));
  return (id) => {
    let current = id;
    for (let i = 0; i < 50 && into.get(current); i++) current = into.get(current) as string;
    return current;
  };
}

/** Copies fields of the ERP row of the same version and pseudonym into every row of the current input. */
function patchShares(cur: CoreInput, erp: CoreInput, take: (mine: SplitShareRow, theirs: SplitShareRow) => SplitShareRow): CoreInput {
  const canon = survivorOf(erp);
  const theirs = new Map(erp.splitShares.map((s) => [`${s.splitId}|${canon(s.artistId)}`, s]));
  return { ...cur, splitShares: cur.splitShares.map((s) => {
    const t = theirs.get(`${s.splitId}|${canon(s.artistId)}`);
    return t ? take(s, t) : s;
  }) };
}

export const CAUSES: Cause[] = [
  {
    id: 'percent_precision',
    title: 'точность процента строки сплита (Decimal(5,2) вместо 6 знаков)',
    ref: 'I-020, D-028',
    apply: (cur, erp) => patchShares(cur, erp, (mine, theirs) => ({ ...mine, percent: theirs.percent })),
  },
  {
    id: 'mc_mark',
    title: 'отметка MC строки (читается из роли mc)',
    ref: 'I-023, D-216',
    apply: (cur, erp) => patchShares(cur, erp, (mine, theirs) => ({ ...mine, isMc: theirs.isMc })),
  },
  {
    id: 'label_aliases',
    title: 'алиасы строки лейбла (таблицы нет)',
    ref: 'I-031, D-125',
    apply: (cur, erp) => ({ ...cur, labelAliases: erp.labelAliases }),
  },
  {
    id: 'split_documents',
    title: 'документы версий и строк сплитов (реестра документов нет, у строки нет поля)',
    ref: 'I-025, D-026, D-172',
    apply: (cur, erp) => {
      const docOf = new Map(erp.splits.map((s) => [s.id, s.documentId]));
      const known = new Set(cur.documents.map((d) => d.id));
      const withDocs = { ...cur, documents: [...cur.documents, ...erp.documents.filter((d) => !known.has(d.id))], splits: cur.splits.map((s) => ({ ...s, documentId: docOf.has(s.id) ? (docOf.get(s.id) ?? null) : s.documentId })) };
      return patchShares(withDocs, erp, (mine, theirs) => ({ ...mine, documentId: theirs.documentId }));
    },
  },
  {
    id: 'participations',
    title: 'участия (таблицы нет)',
    ref: 'I-024, D-126',
    apply: (cur, erp) => ({ ...cur, participations: erp.participations }),
  },
  {
    id: 'merges_owner_kind',
    title: 'слияния ников и владельцев, вид владельца (схлопнуты при переносе, вид читается по типу ников)',
    ref: 'I-026, I-027',
    apply: (cur, erp) => ({ ...cur, artists: erp.artists, owners: erp.owners, splits: erp.splits, splitShares: erp.splitShares }),
  },
  {
    id: 'contracts',
    title: 'договор владельца и статус документа (договор живёт на нике и лейбле; договоры без ников не легли)',
    ref: 'I-032, I-074, D-017, D-169',
    apply: (cur, erp) => ({ ...cur, contracts: erp.contracts, documents: erp.documents }),
  },
  {
    id: 'publishing_reports',
    title: 'паблишинг v2: отчёты, правообладатели, связи и условия (таблиц нет)',
    ref: 'I-048, I-049, D-182, D-185',
    apply: (cur, erp) => ({ ...cur, publishing: { ...erp.publishing, songSplits: [] } }),
  },
  {
    id: 'song_splits',
    title: 'сплиты песен (таблицы нет)',
    ref: 'I-049, D-287',
    apply: (cur, erp) => ({ ...cur, publishing: erp.publishing }),
  },
  {
    id: 'ads',
    title: 'реклама: ISRC, процент возмещения, область, носитель (у проводки этих полей нет)',
    ref: 'I-044, D-155, D-156',
    apply: (cur, erp) => ({ ...cur, ads: erp.ads }),
  },
  {
    id: 'operation_documents',
    title: 'операции: признак migration, документ-основание, подтверждение выплаты, отсрочка (полей нет)',
    ref: 'I-042, I-051, D-048',
    apply: (cur, erp) => {
      const theirs = new Map(erp.operations.map((o) => [o.id, o]));
      return { ...cur, operations: cur.operations.map((o) => {
        const t = theirs.get(o.id);
        return t ? { ...o, migration: t.migration, documentId: t.documentId, paymentProofId: t.paymentProofId, deferred: t.deferred, operationRef: t.operationRef } : o;
      }) };
    },
  },
  {
    id: 'operation_kinds',
    title: 'операции: вид не читается из проводки (вычет, выкуп, списание, зачисление, возврат, прощение)',
    ref: 'I-040, I-041, D-047, D-173',
    apply: (cur, erp) => {
      const mine = new Map(cur.operations.map((o) => [o.id, o]));
      // the order of the ERP list; a row the adapter read keeps its own fields
      return { ...cur, operations: erp.operations.map((o) => mine.get(o.id) ?? o) };
    },
  },
  {
    id: 'operation_fields',
    title: 'операции: область, охват гашения, владелец, раскладка выплаты, срез (полей нет)',
    ref: 'I-040, I-043, D-181, D-227',
    apply: (cur, erp) => ({ ...cur, operations: erp.operations }),
  },
  {
    id: 'payees',
    title: 'получатели: статус «предложен» не лёг в способ оплаты',
    ref: 'I-046, I-076, D-176',
    apply: (cur, erp) => ({ ...cur, payees: erp.payees }),
  },
  {
    id: 'holds',
    title: 'холды (таблицы нет)',
    ref: 'I-045, D-176, D-292',
    apply: (cur, erp) => ({ ...cur, holds: erp.holds }),
  },
  {
    id: 'answers',
    title: 'ответы «платить» (таблицы нет)',
    ref: 'I-045, D-176',
    apply: (cur, erp) => ({ ...cur, answers: erp.answers }),
  },
  {
    id: 'rest',
    title: 'остальное: файлы, лейблы, пары ISRC + UPC',
    ref: 'I-028, I-030',
    apply: (cur, erp) => ({ ...cur, files: erp.files, labels: erp.labels, knownPairs: erp.knownPairs }),
  },
];

/** The fields of the input every step above replaces, together: after the last step nothing of the sandbox is left. */
export const COVERED: (keyof CoreInput)[] = [
  'files', 'labels', 'labelAliases', 'artists', 'owners', 'documents', 'contracts', 'knownPairs', 'splits', 'splitShares', 'participations', 'publishing', 'ads',
  'operations', 'payees', 'holds', 'answers',
];
