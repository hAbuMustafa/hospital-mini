import { form, getRequestEvent, query } from "$app/server";
import { db } from "#lib/server/db/index.ts";
import {
  drugs,
  patient,
  patientAdmissions,
  status,
  transactions,
  transactionTickets,
  unsyncedNarcotics,
} from "#lib/server/db/schema.ts";
import { saveNarcoticTicketToGoogleSheet } from "#lib/server/gcp/sheets.ts";
import { invalid } from "@sveltejs/kit";
import { and, eq, getTableColumns, gte, isNotNull, lte, sql, sum, gt } from "drizzle-orm";
import * as v from "valibot";

export const getDrugsTransactionAmountTotals = query(
  v.object({
    from: v.date(),
    to: v.date(),
  }),
  async (data) => {
    const currentUser = getRequestEvent().locals.user;

    const totals = await db
      .select({
        item_name: drugs.name_ar,
        item_tradename: drugs.tradename_ar,
        item_name_en: drugs.name,
        item_tradename_en: drugs.tradename,
        amount: sum(transactions.qty_remaining),
      })
      .from(transactions)
      .leftJoin(transactionTickets, eq(transactions.ticket_id, transactionTickets.id))
      .leftJoin(drugs, eq(transactions.item_id, drugs.id))
      .where(
        and(
          currentUser?.role === "admin"
            ? isNotNull(transactionTickets.store_id)
            : eq(transactionTickets.store_id, currentUser?.affiliation!),
          gte(transactionTickets.timestamp, data.from),
          lte(transactionTickets.timestamp, data.to),
          gt(transactions.qty_remaining, 0)
        )
      )
      .groupBy(transactions.item_id)
      .orderBy(drugs.category);

    return totals;
  }
);

export const getNotUploadedNarcoticTickets = query(async () => {
  return await db
    .select({
      ...getTableColumns(unsyncedNarcotics),
      patient_name: patient.name,
    })
    .from(unsyncedNarcotics)
    .leftJoin(
      patientAdmissions,
      eq(unsyncedNarcotics.patient_id, patientAdmissions.file_number)
    )
    .leftJoin(patient, eq(patientAdmissions.patient_id, patient.id));
});

export const retryNarcoticUpload = form(
  v.object({ id: v.number() }),
  async (data, issue) => {
    const [item] = await db
      .select()
      .from(unsyncedNarcotics)
      .where(eq(unsyncedNarcotics.id, data.id));

    if (!item) invalid(issue("تذكرة غير موجودة أو تم رفعها بالفعل"));

    const appendResult = await saveNarcoticTicketToGoogleSheet(item.id, [
      item.ticket_timestamp,
      item.patient_id,
      null,
      item.item_name,
      item.qty,
    ]);

    if (!appendResult) invalid(issue("خطأ في رفع التذكرة"));

    await db.delete(unsyncedNarcotics).where(eq(unsyncedNarcotics.id, data.id));
    await db
      .update(status)
      .set({ value: sql`${status.value} + 1` })
      .where(eq(status.item, "narcotics_dispensed"));

    return { success: true };
  }
);
