import { getDb } from "../db";
import type { StoreId } from "../stores";

// Action Pending: an accepted return / exchange / refund / replacement becomes
// an open action once its reply has actually gone to the customer (sent by
// the agents or by staff from the inbox). Staff then do the pickup, refund or
// replacement by hand and mark it done.
export async function openActionForDraft(brand: StoreId, draftId: number): Promise<void> {
  await getDb(brand).supportCase.updateMany({
    where: { brand, draftId, decision: "accepted", actionType: { not: "" }, actionStatus: "" },
    data: { actionStatus: "open" },
  });
}
