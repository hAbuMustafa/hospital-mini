import { command, form, getRequestEvent, query } from "$app/server";
import { formatDate } from "#lib/date/utils.ts";
import { db } from "#lib/server/db/index.ts";
import {
  drugs,
  invoiceExtraItems,
  invoices,
  patientDischarges,
  patients_view,
  patientTransfers,
  transactions,
  transactionTickets,
  user,
} from "#lib/server/db/schema.ts";
import { error, invalid } from "@sveltejs/kit";
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNotNull,
  lte,
  sql,
  sum,
} from "drizzle-orm";
import * as v from "valibot";
import { getSystemFirstDate } from "../CONSTANTS.remote";
import { searchDriveFiles } from "#lib/server/gcp/drive.ts";

export const getPatient = query(v.string(), async (patientId) => {
  const [patient] = await db
    .select()
    .from(patients_view)
    .where(eq(patients_view.file_number, patientId));

  return patient;
});

export const getPatientWithTransfers = query(v.string(), async (patientId) => {
  const [patient] = await db
    .select()
    .from(patients_view)
    .where(eq(patients_view.file_number, patientId));

  const transfers = await db
    .select({
      id: patientTransfers.id,
      patient_id: patientTransfers.patient_id,
      ward: patientTransfers.to_ward,
      is_admission: patientTransfers.is_admission,
      from: patientTransfers.timestamp,
      to: sql<Date>`COALESCE(LEAD(${patientTransfers.timestamp}) OVER (ORDER BY ${patientTransfers.timestamp}), (SELECT ${patientDischarges.timestamp} FROM ${patientDischarges} WHERE ${patientDischarges.patient_id} = ${patientId}))`
        .mapWith((v) => (v ? new Date(v * 1000) : null))
        .as("to"),
    })
    .from(patientTransfers)
    .where(eq(patientTransfers.patient_id, patientId))
    .orderBy(patientTransfers.timestamp);

  return { ...patient, transfers };
});

export const getInvoiceMetadata = query(v.number(), async (invoiceNumber) => {
  const [invoice] = await db
    .select({ ...getTableColumns(invoices), username: user.name })
    .from(invoices)
    .leftJoin(user, eq(invoices.issued_by, user.id))
    .where(eq(invoices.id, invoiceNumber));

  if (!invoice) error(404, "لا توجد فاتورة بالرقم المطلوب");

  const [patient] = await db
    .select()
    .from(patients_view)
    .where(eq(patients_view.file_number, invoice.patient_id));

  return { ...invoice, patient };
});

export const getInvoice = query(v.number(), async (invoiceNumber) => {
  const invoice = await getInvoiceMetadata(invoiceNumber);
  const systemFirstDate = await getSystemFirstDate();

  // get inverted transactions list so `group by` takes the first price (most recent) as the item price
  const patientTxns = db.$with("pnt_txns").as(
    db
      .select({
        id: drugs.id,
        name_ar: drugs.name_ar,
        smc_code: drugs.smc_code,
        amount: transactions.qty_remaining,
        unit_price: sql<number>`${transactions.unit_price} * 1.07`.as("unit_price"),
        user_name: user.name,
      })
      .from(transactions)
      .leftJoin(transactionTickets, eq(transactions.ticket_id, transactionTickets.id))
      .leftJoin(drugs, eq(transactions.item_id, drugs.id))
      .leftJoin(user, eq(transactionTickets.user_id, user.id))
      .where(
        and(
          eq(transactionTickets.is_dispense, true),
          eq(transactionTickets.patient_id, invoice.patient_id),
          gte(transactionTickets.timestamp, invoice.from),
          lte(transactionTickets.timestamp, invoice.to)
        )
      )
      .orderBy(desc(transactionTickets.timestamp))
  );

  const items = await db
    .with(patientTxns)
    .select({
      id: patientTxns.id,
      name_ar: patientTxns.name_ar,
      smc_code: patientTxns.smc_code,
      user_name: patientTxns.user_name,
      amount: sql<number>`SUM(${patientTxns.amount})`,
      unit_price: patientTxns.unit_price,
      total: sql<number>`SUM(${patientTxns.amount}) * ${patientTxns.unit_price}`,
    })
    .from(patientTxns)
    .groupBy(patientTxns.id)
    .having((thisView) => gt(thisView.amount, 0));

  if (invoice.from < systemFirstDate) {
    const extraItems = await db
      .select({
        id: drugs.id,
        name_ar: drugs.name_ar,
        smc_code: drugs.smc_code,
        user_name: user.name,
        amount: invoiceExtraItems.qty,
        unit_price: invoiceExtraItems.unit_price, // resale price already, no need for adjustment
        total: sql<number>`${invoiceExtraItems.qty} * ${invoiceExtraItems.unit_price}`,
      })
      .from(invoiceExtraItems)
      .where(eq(invoiceExtraItems.invoice_id, invoiceNumber))
      .leftJoin(user, eq(invoiceExtraItems.added_by, user.id))
      .leftJoin(drugs, eq(invoiceExtraItems.item_id, drugs.id));

    if (extraItems.length) {
      for (const xItem of extraItems) {
        const foundDispenseIndex = items.findIndex((drug) => drug.id === xItem.id);

        if (foundDispenseIndex > -1) {
          items[foundDispenseIndex].amount += xItem.amount;
          items[foundDispenseIndex].total =
            items[foundDispenseIndex].amount * items[foundDispenseIndex].unit_price;
        } else {
          items.push(xItem);
        }
      }
    }
  }

  return {
    ...invoice,
    items,
    grandTotal: items.reduce((tally, curr) => tally + curr.total, 0),
  };
});

export const getInvoiceExtraItems = query(v.number(), async (invoiceNumber) => {
  return await db
    .select({
      ...getTableColumns(invoiceExtraItems),
      user_name: user.displayUsername,
      item_name: drugs.name_ar,
      item_tradename: drugs.tradename_ar,
      item_unit: drugs.unit,
    })
    .from(invoiceExtraItems)
    .where(eq(invoiceExtraItems.invoice_id, invoiceNumber))
    .leftJoin(user, eq(invoiceExtraItems.added_by, user.id))
    .leftJoin(drugs, eq(invoiceExtraItems.item_id, drugs.id));
});

export const getPeriodExtraItems = query(
  v.object({
    patientId: v.string(),
    from: v.date(),
    to: v.date(),
  }),
  async (data) => {
    return await db
      .select({
        id: drugs.id,
        name: drugs.name_ar,
        amount: sum(transactions.qty_remaining),
        total: sql<number>`SUM(${transactions.qty_remaining}) * ${transactions.unit_price}`,
      })
      .from(transactions)
      .leftJoin(transactionTickets, eq(transactions.ticket_id, transactionTickets.id))
      .leftJoin(drugs, eq(transactions.item_id, drugs.id))
      .where(
        and(
          eq(transactionTickets.patient_id, data.patientId),
          gte(transactionTickets.timestamp, data.from),
          lte(transactionTickets.timestamp, data.to)
        )
      )
      .groupBy(transactions.item_id);
  }
);

export const getDischargesByPeriod = query(
  v.object({
    from: v.date(),
    to: v.date(),
  }),
  async (data) => {
    return await db
      .select({
        id: patients_view.file_number,
        name: patients_view.name,
        insured: patients_view.insured,
        ward_on_admission: patients_view.ward_on_admission,
        admission_date: patients_view.admission_date,
        discharge_date: patients_view.discharge_date,
        wards:
          sql<string>`(SELECT string_agg(${patientTransfers.to_ward}, ' - ') FROM ${patientTransfers} WHERE ${patientTransfers}.${patientTransfers.patient_id} = ${patients_view}.${patients_view.file_number} GROUP BY ${patientTransfers}.${patientTransfers.patient_id})`.as(
            "wards"
          ),
        narcotic_tickets:
          sql<number>`(SELECT SUM(${transactions.qty_remaining}) FROM ${transactions} INNER JOIN ${transactionTickets} ON ${transactions.ticket_id} = ${transactionTickets}.${transactionTickets.id} INNER JOIN ${drugs} ON ${transactions.item_id} = ${drugs}.${drugs.id} WHERE ${patients_view}.${patients_view.file_number} = ${transactionTickets}.${transactionTickets.patient_id} AND ${drugs.category} = 'مخدرات' GROUP BY ${transactionTickets}.${transactionTickets.patient_id})`.as(
            "narcotic_tickets"
          ),
      })
      .from(patients_view)
      .where(
        and(
          gte(patients_view.discharge_date, data.from),
          lte(patients_view.discharge_date, data.to)
        )
      )
      .orderBy(patients_view.admission_date);
  }
);

export const addInvoiceExtraItem = command(
  v.object({
    invoiceId: v.number(),
    drugId: v.number(),
    drugUnitPrice: v.number(),
  }),
  async (data) => {
    await db.insert(invoiceExtraItems).values({
      invoice_id: data.invoiceId,
      item_id: data.drugId,
      added_by: getRequestEvent().locals.user?.id!,
      unit_price: data.drugUnitPrice,
    });

    void getInvoiceExtraItems(data.invoiceId).refresh();
  }
);

export const updateInvoiceExtraItem = form(
  v.object({ invoiceId: v.number(), itemId: v.number(), amount: v.number() }),
  async (data) => {
    await db
      .update(invoiceExtraItems)
      .set({ qty: data.amount })
      .where(
        and(
          eq(invoiceExtraItems.invoice_id, data.invoiceId),
          eq(invoiceExtraItems.id, data.itemId)
        )
      );

    void getInvoiceExtraItems(data.invoiceId).refresh();
  }
);

export const updateInvoiceExtraItemAmount = command(
  v.object({ invoiceId: v.number(), itemId: v.number(), amount: v.number() }),
  async (data) => {
    await db
      .update(invoiceExtraItems)
      .set({ qty: data.amount })
      .where(
        and(
          eq(invoiceExtraItems.invoice_id, data.invoiceId),
          eq(invoiceExtraItems.id, data.itemId)
        )
      );

    void getInvoiceExtraItems(data.invoiceId).refresh();
  }
);

export const deleteInvoiceExtraItem = command(
  v.object({
    itemId: v.number(),
    invoiceId: v.number(),
  }),
  async (data) => {
    await db
      .delete(invoiceExtraItems)
      .where(
        and(
          eq(invoiceExtraItems.invoice_id, data.invoiceId),
          eq(invoiceExtraItems.id, data.itemId)
        )
      );

    void getInvoiceExtraItems(data.invoiceId).refresh();
  }
);

export const getDispenses = query(
  v.object({
    patientId: v.string(),
    fromDate: v.date(),
    toDate: v.date(),
  }),
  async (data) => {
    const [patient] = await db
      .select()
      .from(patients_view)
      .where(eq(patients_view.file_number, data.patientId));

    try {
      const [periodWard] = await db
        .select()
        .from(patientTransfers)
        .where(
          and(
            eq(patientTransfers.patient_id, data.patientId),
            lte(patientTransfers.timestamp, data.fromDate)
          )
        )
        .orderBy(desc(patientTransfers.timestamp))
        .limit(1);

      const dispenses = await db
        .select({
          ...getTableColumns(drugs),
          amount: transactions.qty_remaining,
          total: sql<number>`${transactions.qty_remaining} * ${drugs.price_resale}`,
        })
        .from(transactions)
        .innerJoin(drugs, eq(transactions.item_id, drugs.id))
        .innerJoin(transactionTickets, eq(transactions.ticket_id, transactionTickets.id))
        .where(
          and(
            eq(transactionTickets.is_dispense, true),
            eq(transactionTickets.patient_id, data.patientId),
            gte(transactionTickets.timestamp, data.fromDate),
            lte(transactionTickets.timestamp, data.toDate),
            gt(transactions.qty_remaining, 0)
          )
        )
        .groupBy(transactions.item_id);

      return {
        ward: periodWard.to_ward ?? patient.ward_on_admission,
        dispenses,
      };
    } catch (err) {
      console.error(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), err);

      return {
        ward: patient.ward_on_admission,
        dispenses: [],
        error: err,
      };
    }
  }
);

export const createInvoice = form(
  v.object({
    patientId: v.string(),
    fromTransferId: v.number(),
    toTransferId: v.number(),
    keepOpen: v.optional(v.boolean()),
    department: v.optional(v.number()),
  }),
  async (data, issue) => {
    const currentUser = getRequestEvent().locals.user!;

    const { transfers, ...patient } = await getPatientWithTransfers(data.patientId);

    if (!patient) invalid(issue.patientId("لا يوجد مريض مسجل برقم الملف المطلوب"));

    const endTransferIndex = transfers.findIndex((t) => t.id === data.toTransferId);

    const from = transfers.find((t) => t.id === data.fromTransferId)?.from!;
    const to = transfers.find((t) => t.id === data.toTransferId)?.to ?? new Date();

    const issued_by = currentUser.id;
    const issuing_department =
      currentUser.role === "admin" ? data.department : currentUser.affiliation!;

    if (!issuing_department)
      invalid(issue("أنت غير تابع لأي جهة. لا يمكنك تسجيل فواتير"));

    try {
      const [newInvoice] = await db
        .insert(invoices)
        .values({
          patient_id: data.patientId,
          from,
          to,
          period_ward:
            transfers.length > 1
              ? transfers
                  .filter((t) => t.id >= data.fromTransferId && t.id <= data.toTransferId)
                  .map((p) => p.ward)
                  .join(" - ")
              : transfers[0].ward!,
          issued_by,
          issuing_department,
          is_closed: !data.keepOpen,
        })
        .returning();

      return {
        success: true,
        invoiceId: newInvoice.id,
        addItems: !newInvoice.is_closed,
      };
    } catch (error) {
      console.error(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), error);
      invalid(issue((error as { message: string }).message));
    }
  }
);

export const getPatientInvoices = query(v.string(), async (patientId) => {
  return await db
    .select({
      ...getTableColumns(invoices),
      user_name: user.displayUsername,
    })
    .from(invoices)
    .leftJoin(user, eq(invoices.issued_by, user.id))
    .where(
      and(
        eq(invoices.patient_id, patientId),
        getRequestEvent().locals.user?.role === "admin"
          ? isNotNull(invoices.id)
          : eq(invoices.issuing_department, getRequestEvent().locals.user?.affiliation!)
      )
    );
});

export const copyInvoice = form(
  v.object({
    invoiceId: v.number(),
  }),
  async (data, issue) => {
    const [oldInvoice] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, data.invoiceId));

    const oldInvoiceItems = await db
      .select()
      .from(invoiceExtraItems)
      .where(eq(invoiceExtraItems.invoice_id, data.invoiceId));

    if (!oldInvoiceItems.length) invalid(issue.invoiceId("لا يوجد أصناف بالفاتورة..."));

    const [newInvoice] = await db
      .insert(invoices)
      .values({
        ...oldInvoice,
        id: undefined,
        is_closed: undefined,
        is_cancelled: undefined,
        issued_at: undefined,
        issued_by: getRequestEvent().locals.user?.id!,
      })
      .returning();

    await db.insert(invoiceExtraItems).values(
      oldInvoiceItems.map((item) => ({
        ...item,
        id: undefined,
        invoice_id: newInvoice.id,
        added_by: newInvoice.issued_by,
        added_at: newInvoice.issued_at,
      }))
    );

    return { newInvoiceId: newInvoice.id };
  }
);

export const closeInvoice = command(v.number(), async (invoiceNumber) => {
  const [invoice] = await db
    .update(invoices)
    .set({ is_closed: true })
    .where(eq(invoices.id, invoiceNumber))
    .returning();

  void getPatientInvoices(invoice.patient_id).refresh();
});

export const cancelInvoice = command(v.number(), async (invoiceNumber) => {
  const [invoice] = await db
    .update(invoices)
    .set({ is_cancelled: true, is_closed: true })
    .where(eq(invoices.id, invoiceNumber))
    .returning();

  void getPatientInvoices(invoice.patient_id).refresh();
});

export const getDriveInvoices = query(v.string(), async (patientId) => {
  try {
    return await searchDriveFiles(patientId);
  } catch (err) {
    console.error(err);
  }
});
