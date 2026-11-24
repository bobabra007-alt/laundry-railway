import type { Prisma } from "../../generated/prisma/client";
import { lockDeal } from "./deal-ledger";
import { requireDealEditor, type DealEditor } from "./deal-edit";
import { round2 } from "./money";

export async function payRemainder(tx: Prisma.TransactionClient, actor: DealEditor, id: string, direction: string, paidAt: Date, note: string | null = null) {
  if (direction !== "PARTNER_TO_US" && direction !== "US_TO_CLIENT") throw new Error("Неизвестный тип платежа");
  if (!Number.isFinite(paidAt.getTime())) throw new Error("Некорректная дата");
  if (actor.isReadOnly) throw new Error("Нет права добавлять платежи");
  const d = await lockDeal(tx, id);
  requireDealEditor(actor, d);
  const payments = await tx.dealPayment.aggregate({where: {dealId: id, direction, deletedAt: null}, _sum: {amount: true}});
  const target = Number(direction === "PARTNER_TO_US" ? d.partnerAmount : d.clientAmount);
  const amount = round2(target - Number(payments._sum.amount ?? 0));
  if (amount <= 0) return 0;
  await tx.dealPayment.create({data: {dealId: id, direction, amount, paidAt, note, createdBy: actor.id}});
  await tx.auditLog.create({data: {userId: actor.id, action: "ADD_PAYMENT", entity: "deal", entityId: id, payload: {direction, amount, full: true}}});
  return amount;
}
