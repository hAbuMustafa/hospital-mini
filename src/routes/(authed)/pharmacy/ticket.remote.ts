import { form, getRequestEvent, query } from "$app/server";
import { isNarcotic, unacceptedAmount } from "#lib/CONSTANTS.ts";
import { db } from "#lib/server/db/index.ts";
import {
  departments,
  drugs,
  patient,
  patientAdmissions,
  patients_view,
  status,
  stockDrugs,
  transactions,
  transactionTickets,
  unsyncedNarcotics,
  user,
} from "#lib/server/db/schema.ts";
import { saveNarcoticTicketToGoogleSheet } from "#lib/server/gcp/sheets.ts";
import { error, invalid } from "@sveltejs/kit";
import {
  and,
  desc,
  eq,
  gte,
  isNotNull,
  gt,
  lt,
  lte,
  isNull,
  sql,
  notLike,
  inArray,
  or,
  getTableColumns,
} from "drizzle-orm";
import * as v from "valibot";
import { isReturnable } from "./utils";

export const getPatient = query(v.string(), async (patientId) => {
  const [patient] = await db
    .select()
    .from(patients_view)
    .where(eq(patients_view.file_number, patientId));

  if (!patient) {
    return {
      file_number: patientId,
    };
  } else {
    return patient;
  }
});

export const getItemLastDispensed = query(
  v.object({
    patientId: v.string(),
    itemId: v.number(),
  }),
  async ({ patientId, itemId }) => {
    const lastDispense = await db
      .select({
        ticketId: transactionTickets.id,
        timestamp: transactionTickets.timestamp,
        itemId: transactions.item_id,
        qty: transactions.qty,
      })
      .from(transactionTickets)
      .leftJoin(transactions, eq(transactionTickets.id, transactions.ticket_id))
      .where(
        and(
          eq(transactionTickets.patient_id, patientId),
          eq(transactions.item_id, itemId)
        )
      )
      .orderBy(desc(transactionTickets.timestamp));

    return lastDispense;
  }
);

const departmentsIds = await db
  .select()
  .from(departments)
  .then((deps) => deps.map((dep) => String(dep.id)));

export const postTicket = form(
  v.object({
    patientId: v.pipe(v.string(), v.nonEmpty()),
    department: v.optional(v.picklist(departmentsIds)),

    drugs: v.array(
      v.object({
        drug_id: v.number(),
        drug_name: v.string(),
        stock_id: v.optional(v.number()),
        category: v.string(),
        qty: v.number(),
        unit_price: v.number(),
      })
    ),
  }),
  async (data, issue) => {
    const hasInvalidBoxQt = data.drugs.findIndex((d) =>
      unacceptedAmount(d.drug_id, d.qty)
    );
    if (hasInvalidBoxQt > -1) {
      invalid(issue.drugs[hasInvalidBoxQt]("الصنف يصرف بالعلبة وليس بالوحدة الصغرى"));
    }

    const hasInvalidQt = data.drugs.findIndex((d) => d.qty < 1);
    if (hasInvalidQt > -1) {
      invalid(issue.drugs[hasInvalidQt]("برجاء إدخال كمية صحيحة"));
    }

    const hasNarcotics = data.drugs.some((d) => isNarcotic(d));

    if (hasNarcotics && data.drugs.length > 1) {
      invalid(
        issue(
          "لا يمكن كتابة أصناف أخرى مع المخدرات في نفس الطلبية، أو كتابة أكثر من مخدر في نفس الطلبية"
        )
      );
    }

    const currentUser = getRequestEvent().locals.user;

    const havingStockIds = data.drugs.filter((d) => d.stock_id).map((d) => d.stock_id!);

    if (havingStockIds.length) {
      const stockItems = await db
        .select()
        .from(stockDrugs)
        .where(
          and(
            currentUser?.role === "admin"
              ? undefined
              : eq(stockDrugs.pharmacy_id, currentUser?.affiliation!),
            inArray(stockDrugs.id, havingStockIds)
          )
        );

      if (stockItems.length < havingStockIds.length) {
        invalid(issue.drugs("بعض الأصناف لا تخص جهتك"));
      }
    }

    const {
      ticket: insertedTicket,
      ticketItems: insertedItems,
      stockAdded: affectedStock,
    } = await db.transaction(async (tx) => {
      const [ticket] = await tx
        .insert(transactionTickets)
        .values({
          patient_id: data.patientId,
          store_id:
            currentUser?.role === "admin"
              ? Number(data.department!)
              : currentUser?.affiliation!,
          user_id: currentUser?.id!,
          is_dispense: true,
        })
        .returning();

      const ticketItems = await tx
        .insert(transactions)
        .values(
          data.drugs.map((d) => ({ ...d, ticket_id: ticket.id, item_id: d.drug_id }))
        )
        .returning();

      const stockAdded = await tx
        .insert(stockDrugs)
        .values(
          data.drugs.map((d) => ({
            drug_id: d.drug_id,
            qty: d.qty * -1,
            id: d.stock_id,
            pharmacy_id:
              currentUser?.role === "admin"
                ? Number(data.department!)
                : currentUser?.affiliation!,
          }))
        )
        .onConflictDoUpdate({
          target: stockDrugs.id,
          set: {
            qty: sql`qty + excluded.qty`,
          },
        })
        .returning();

      return { ticket, ticketItems, stockAdded };
    });

    if (hasNarcotics && insertedTicket.id) {
      const sheetPostResult = await saveNarcoticTicketToGoogleSheet(insertedTicket.id, [
        insertedTicket.timestamp!,
        insertedTicket.patient_id!,
        null,
        data.drugs[0].drug_name,
        data.drugs[0].qty,
      ]);

      if (sheetPostResult?.updatedRange) {
        await db
          .update(status)
          .set({ value: sql`${status.value ?? 0} + 1` })
          .where(eq(status.item, "narcotics_dispensed"));
      } else {
        await db.insert(unsyncedNarcotics).values({
          ticket_id: insertedTicket.id,
          ticket_timestamp: insertedTicket.timestamp!,
          patient_id: insertedTicket.patient_id!,
          item_name: data.drugs[0].drug_name,
          qty: insertedItems[0].qty,
        });

        return {
          success: true,
          ticketId: insertedTicket.id,
          message: `لم يتم حفظ التذكرة ${insertedTicket.id} في السجل الأونلاين`,
        };
      }
    }

    return {
      success: true,
      ticketId: insertedTicket.id,
    };
  }
);

export const getTickets = query(
  v.object({
    from: v.date(),
    to: v.date(),
    patient_id: v.optional(v.string()),
  }),
  async (data) => {
    const currentUser = getRequestEvent().locals.user;

    const tickets = await db
      .select({
        id: transactionTickets.id,
        timestamp: transactionTickets.timestamp,
        patient_id: transactionTickets.patient_id,
        patient_name: patients_view.name,
        is_dispense: transactionTickets.is_dispense,
        user_name: user.name,
      })
      .from(transactionTickets)
      .leftJoin(
        patients_view,
        eq(transactionTickets.patient_id, patients_view.file_number)
      )
      .leftJoin(user, eq(transactionTickets.user_id, user.id))
      .where(
        and(
          currentUser?.role === "admin"
            ? isNotNull(transactionTickets.store_id)
            : eq(transactionTickets.store_id, currentUser?.affiliation!),
          gte(transactionTickets.timestamp, data.from),
          lte(transactionTickets.timestamp, data.to),
          data.patient_id
            ? eq(transactionTickets.patient_id, data.patient_id)
            : isNotNull(transactionTickets.patient_id)
        )
      );

    const ticketsItems = await db
      .select({
        ticket_id: transactions.ticket_id,
        item_id: drugs.id,
        item_name: drugs.name_ar,
        item_tradename: drugs.tradename_ar,
        qty: transactions.qty,
        qty_returned: transactions.qty_returned,
      })
      .from(transactions)
      .leftJoin(drugs, eq(transactions.item_id, drugs.id))
      .where(
        and(
          inArray(
            transactions.ticket_id,
            tickets.map((t) => t.id)
          )
        )
      );

    return { tickets, ticketsItems };
  }
);

export const getTicket = query(v.number(), async (ticketId) => {
  const currentUser = getRequestEvent().locals.user;

  const [ticket] = await db
    .select({
      id: transactionTickets.id,
      timestamp: transactionTickets.timestamp,
      patient_id: transactionTickets.patient_id,
      patient_name: patients_view.name,
      is_dispense: transactionTickets.is_dispense,
      user_name: user.name,
      store_id: transactionTickets.store_id,
    })
    .from(transactionTickets)
    .leftJoin(patients_view, eq(transactionTickets.patient_id, patients_view.file_number))
    .leftJoin(user, eq(transactionTickets.user_id, user.id))
    .where(eq(transactionTickets.id, ticketId));

  if (!ticket || !ticket.patient_id) {
    error(404, "التذكرة المطلوبة غير موجودة");
  }

  if (!(currentUser?.role === "admin" || ticket.store_id === currentUser?.affiliation)) {
    error(401, "التذكرة المطلوبة لا تخص جهتك");
  }

  const ticketItems = await db
    .select({
      ticket_id: transactions.ticket_id,
      item_id: drugs.id,
      item_name: drugs.name_ar,
      item_tradename: drugs.tradename_ar,
      qty: transactions.qty,
      qty_returned: transactions.qty_returned,
    })
    .from(transactions)
    .leftJoin(drugs, eq(transactions.item_id, drugs.id))
    .where(eq(transactions.ticket_id, ticketId));

  return { ticket, ticketItems };
});

export const getTicketForReturn = query(v.number(), async (ticketNumber) => {
  const currentUser = getRequestEvent().locals.user;

  const ticket = await db
    .select({
      transaction_id: transactions.id,
      ticket_id: transactionTickets.id,
      timestamp: transactionTickets.timestamp,
      user_name: user.name,
      patient_id: patients_view.file_number,
      patient_name: patients_view.name,
      item_id: drugs.id,
      item_name: drugs.name_ar,
      item_tradename: drugs.tradename_ar,
      item_unit_price: drugs.price,
      qty: transactions.qty,
      qty_returned: transactions.qty_returned,
      stock_id: transactions.stock_id,
      is_dispense: transactionTickets.is_dispense,
    })
    .from(transactionTickets)
    .where(
      and(
        currentUser?.role === "admin"
          ? isNotNull(transactionTickets.store_id)
          : eq(transactionTickets.store_id, currentUser?.affiliation!),
        eq(transactionTickets.is_dispense, true),
        isNull(transactionTickets.return_on_ticket_id),
        gt(transactionTickets.timestamp, new Date(new Date().getDate() - 2)),
        eq(transactionTickets.id, ticketNumber),
        isNotNull(transactionTickets.patient_id)
      )
    )
    .leftJoin(transactions, eq(transactions.ticket_id, transactionTickets.id))
    .leftJoin(patients_view, eq(transactionTickets.patient_id, patients_view.file_number))
    .leftJoin(drugs, eq(transactions.item_id, drugs.id))
    .leftJoin(user, eq(transactionTickets.user_id, user.id));

  return ticket;
});

export const returnItems = form(
  v.object({
    originalTicketId: v.number(),
    items: v.array(
      v.object({
        itemId: v.number(),
        itemUnitPrice: v.number(),
        transactionId: v.number(),
        stockId: v.optional(v.number()),
        returnedAmount: v.optional(v.number()),
      })
    ),
  }),
  async (data, issue) => {
    const [originalTicket] = await db
      .select()
      .from(transactionTickets)
      .where(eq(transactionTickets.id, data.originalTicketId));

    if (!originalTicket) return invalid(issue("رقم التذكرة غير صحيح"));

    if (!isReturnable(originalTicket.timestamp!))
      return invalid(issue("التذكرة غير قابلة للارتجاع"));

    const currentUser = getRequestEvent().locals.user;

    const returnedItems = data.items.filter(
      (item) => item.returnedAmount && item.returnedAmount > 0
    );

    if (!returnedItems.length) invalid(issue("لم تقم بكتابة أي كميات للارتجاع"));

    const result = await db.transaction(async (tx) => {
      try {
        const [newTicket] = await tx
          .insert(transactionTickets)
          .values({
            is_dispense: false,
            user_id: currentUser?.id!,
            store_id: originalTicket.store_id,
            patient_id: originalTicket.patient_id,
            return_on_ticket_id: originalTicket.id,
          })
          .returning();

        await tx.insert(transactions).values(
          returnedItems.map((item) => ({
            ticket_id: newTicket.id,
            item_id: item.itemId,
            unit_price: item.itemUnitPrice,
            qty: item.returnedAmount!,
            stock_id: item.stockId,
          }))
        );

        for (const item of returnedItems) {
          await tx
            .update(transactions)
            .set({
              qty_returned: sql`COALESCE(${transactions.qty_returned}, 0) + ${item.returnedAmount}`,
            })
            .where(eq(transactions.id, item.transactionId));
        }

        await tx
          .insert(stockDrugs)
          .values(
            data.items.map((d) => ({
              id: d.stockId,
              pharmacy_id: originalTicket.store_id,
              drug_id: d.itemId,
              qty: d.returnedAmount,
            }))
          )
          .onConflictDoUpdate({
            target: stockDrugs.id,
            set: {
              qty: sql`qty + excluded.qty`,
            },
          });

        return {
          success: true,
          ticketId: newTicket.id,
        };
      } catch (error) {
        return {
          success: false,
          error,
        };
      }
    });

    return result;
  }
);

export const getUnlinkedTickets = query(async () => {
  const tickets = await db
    .select({
      ...getTableColumns(transactionTickets),
      patient_name: patient.name,
    })
    .from(transactionTickets)
    .leftJoin(
      patientAdmissions,
      eq(transactionTickets.patient_id, patientAdmissions.file_number)
    )
    .leftJoin(patient, eq(patientAdmissions.patient_id, patient.id))
    .where(or(notLike(transactionTickets.patient_id, "%/%"), isNull(patient.name)));

  const patientNames = Array.from(new Set(tickets.map((t) => t.patient_id)));

  return { tickets, patientNames };
});

export const linkTickets = form(
  v.object({
    patient_names: v.pipe(v.array(v.string()), v.minLength(1)),
    link_to_id: v.pipe(v.string(), v.nonEmpty()),
  }),
  async (data) => {
    const [patient] = await db
      .select()
      .from(patients_view)
      .where(eq(patients_view.file_number, data.link_to_id));

    if (!patient) invalid("لا يوجد مريض بالملف المختار");

    const affectedTickets = await db
      .select({ id: transactionTickets.id })
      .from(transactionTickets)
      .where(
        and(
          inArray(transactionTickets.patient_id, data.patient_names),
          gt(transactionTickets.timestamp, patient.admission_date),
          lt(transactionTickets.timestamp, patient.discharge_date ?? new Date())
        )
      );

    if (!affectedTickets.length)
      invalid("لا يمكن ربط تذاكر لمريض في غير مدة إقامته داخل المستشفى");

    await db
      .update(transactionTickets)
      .set({ patient_id: data.link_to_id })
      .where(
        and(
          inArray(transactionTickets.patient_id, data.patient_names),
          inArray(
            transactionTickets.id,
            affectedTickets.map((t) => t.id)
          )
        )
      );
  }
);
