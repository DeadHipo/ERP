// The buyout registry of the master (D-321, D-322): the plain lists of states, shared by the API, the schemas and the
// screens. The states are computed by the facade (`facade/buyouts-api.ts`), never stored.

/** A deal: live without a document («ждёт договора», acts), live with an approved one, with one not approved (does not act), cancelled. */
export const BUYOUT_DEAL_STATES = ['waiting_document', 'active', 'inactive_document', 'cancelled'] as const;
export type BuyoutDealState = (typeof BUYOUT_DEAL_STATES)[number];

/**
 * An item for the screen: `active` (acts, approved document), `waiting_document` (acts, the deal has no document yet),
 * `inactive_document` (the document is not approved: does not act), `seller_not_in_split` (no split row of the seller on
 * the ISRC from its start: nothing to take), `no_split` (the ISRC has no split at all), `cancelled`.
 */
export const BUYOUT_ITEM_STATES = ['active', 'waiting_document', 'inactive_document', 'seller_not_in_split', 'no_split', 'cancelled'] as const;
export type BuyoutItemState = (typeof BUYOUT_ITEM_STATES)[number];

/** The start of «с самого начала» (the checkbox of the screen): the item acts on every month. */
export const BUYOUT_FROM_START = '1970-01-01';
