import {
  drugs_spreadsheetId,
  narcotics_spreadsheetId,
  patients_spreadsheetId,
} from "$app/env/private";
import { db } from "#lib/server/db/index.ts";
import {
  getSheetRange,
  getSheetRanges,
  saveNarcoticTicketToGoogleSheetBatch,
} from "#lib/server/gcp/sheets.ts";
import {
  drugs,
  patient,
  patientAdmissions,
  patientDischarges,
  patientTransfers,
  status,
  transactions,
  transactionTickets,
  unsyncedNarcotics,
} from "#lib/server/db/schema.ts";
import {
  admissionRowToObject,
  transferRowToObject,
  dischargeRowToObject,
  drugRowToObject,
  narcoticDispenseRowToObject,
} from "#lib/server/gcp/utils.ts";
import { eq, sql } from "drizzle-orm";
import { reportSheetMultiFetch, reportSheetFetch } from "./utils";
import { formatDate } from "#lib/date/utils.ts";

export async function syncPatients() {
  // 0. Check if can fetch?
  const canFetch = await getSheetRange(patients_spreadsheetId, "Changelog!E1");

  if (canFetch.values?.[0]?.[0]?.toUpperCase() !== "TRUE") {
    throw new Error("لا يمكن تحديث البيانات الآن.");
  }

  const lastFetch = await db
    .select()
    .from(status)
    .where(eq(status.item, "last_patient_fetch"));

  if (
    lastFetch.length &&
    new Date().getTime() - lastFetch[0].value_timestamp!.getTime() < 60000
  ) // one minute
  {
    throw new Error("تم تحديث البيانات بالفعل.");
  }

  // 1. Get your numbers ready
  const latestRows = await db
    .select({ item: status.item, value: status.value })
    .from(status);

  const latestAdmissionCount = latestRows.find((r) => r.item === "admissions")?.value;
  const latestTransferCount = latestRows.find((r) => r.item === "transfers")?.value;
  const latestDischargeCount = latestRows.find((r) => r.item === "discharges")?.value;
  const latestNarcoticsDispensedCount = latestRows.find(
    (r) => r.item === "narcotics_dispensed"
  )?.value;
  const latestUpdatesCount = latestRows.find((r) => r.item === "updates")?.value ?? 0;

  if (
    !latestAdmissionCount ||
    !latestTransferCount ||
    !latestDischargeCount ||
    !latestNarcoticsDispensedCount
  ) {
    console.error(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "⚠️ DATABASE is out of sync. Probably not initialized."
    );
    for (const { item, value } of latestRows) {
      console.info(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), item + ":", value);
    }
    return;
  }

  // 2. FETCH Only what you need
  const fetchedPatientsData = await getSheetRanges(patients_spreadsheetId, [
    `Admissions!C${latestAdmissionCount + 1}:T`,
    `Transfers!B${latestTransferCount + 1}:E`,
    `Discharges!B${latestDischargeCount + 1}:E`,
    `Changelog!B${latestUpdatesCount + 1}:A`,
  ]);

  reportSheetMultiFetch(fetchedPatientsData);

  const fetchedNarcoticsDispensed = await getSheetRange(
    narcotics_spreadsheetId,
    `Dispensed!A${latestNarcoticsDispensedCount + 1}:E`
  );

  reportSheetFetch(fetchedNarcoticsDispensed);

  // 3. PARSE AND INSERT new data
  await db.transaction(async (tx) => {
    if (fetchedPatientsData.Admissions.values) {
      const seedableAdmissions = fetchedPatientsData.Admissions.values.map((item) =>
        admissionRowToObject(item)
      );

      for (const admission of seedableAdmissions) {
        await tx.transaction(async (tx2) => {
          await tx2.insert(patientTransfers).values({
            patient_id: admission.admission.file_number as string,
            timestamp: admission.admission.admission_date as Date,
            to_ward: admission.admission.ward_on_admission as string,
            is_admission: true,
          });

          let [patientRecord] = admission.patient.id_number
            ? await tx2
                .select()
                .from(patient)
                .where(eq(patient.id_number, admission.patient.id_number))
            : await tx2
                .select()
                .from(patient)
                .where(eq(patient.name, admission.patient.name!));

          if (!patientRecord) {
            patientRecord = await tx2
              .insert(patient)
              .values(admission.patient)
              .returning()
              .then(([record]) => record);
          }

          await tx2.insert(patientAdmissions).values({
            file_number: admission.admission.file_number,
            patient_id: patientRecord.id,
            diagnosis: admission.admission.diagnosis,
            admission_date: admission.admission.admission_date,
            admission_notes: admission.admission.admission_notes,
            insured: admission.admission.insured,
            referred_from: admission.admission.referred_from,
          });
        });
      }

      const [newCount] = await tx
        .insert(status)
        .values({
          item: "admissions",
          value: latestAdmissionCount + fetchedPatientsData.Admissions.values.length,
        })
        .onConflictDoUpdate({ target: status.item, set: { value: sql`excluded.value` } })
        .returning();

      console.log(
        formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
        "♻️✔️ Synced",
        fetchedPatientsData.Admissions.values.length,
        "Admissions. Current count is",
        newCount.value
      );
    }
  });

  await db.transaction(async (tx) => {
    if (fetchedPatientsData.Transfers.values) {
      const seedableTransfers = fetchedPatientsData.Transfers.values.map((item) =>
        transferRowToObject(item)
      );

      await tx.insert(patientTransfers).values(seedableTransfers);

      const [newCount] = await tx
        .insert(status)
        .values({
          item: "transfers",
          value: latestTransferCount + fetchedPatientsData.Transfers.values.length,
        })
        .onConflictDoUpdate({ target: status.item, set: { value: sql`excluded.value` } })
        .returning();

      console.log(
        formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
        "♻️✔️ Synced",
        fetchedPatientsData.Transfers.values.length,
        "Transfers. Current count is",
        newCount.value
      );
    }
  });

  await db.transaction(async (tx) => {
    if (fetchedPatientsData.Discharges.values) {
      const seedableDischarges = fetchedPatientsData.Discharges.values.map((item) =>
        dischargeRowToObject(item)
      );

      await tx.insert(patientDischarges).values(seedableDischarges);

      const [newCount] = await tx
        .insert(status)
        .values({
          item: "discharges",
          value: latestDischargeCount + fetchedPatientsData.Discharges.values.length,
        })
        .onConflictDoUpdate({ target: status.item, set: { value: sql`excluded.value` } })
        .returning();

      console.log(
        formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
        "♻️✔️ Synced",
        fetchedPatientsData.Discharges.values.length,
        "Discharges. Current count is",
        newCount.value
      );
    }
  });

  await db.transaction(async (tx) => {
    if (fetchedPatientsData.Changelog.values) {
      for (const update of fetchedPatientsData.Changelog.values) {
        try {
          await tx.run(update[0]);
        } catch (err) {
          console.error("Error in EXECUTING IMPORTED UPDATES\n", update[0], "\n", err);
        }
      }

      const [newCount] = await tx
        .insert(status)
        .values({
          item: "updates",
          value: latestUpdatesCount + fetchedPatientsData.Changelog.values.length,
        })
        .onConflictDoUpdate({ target: status.item, set: { value: sql`excluded.value` } })
        .returning();

      console.log(
        formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
        "♻️✔️ Synced",
        fetchedPatientsData.Changelog.values.length,
        "IMPORTED UPDATES. Current count is",
        newCount.value
      );
    }
  });

  await db.transaction(async (tx) => {
    if (fetchedNarcoticsDispensed.values) {
      const seedableNarcoticsDispensed = fetchedNarcoticsDispensed.values.map((item) =>
        narcoticDispenseRowToObject(item)
      );

      for (const narcoticDispense of seedableNarcoticsDispensed) {
        const [dispTicket] = await tx
          .insert(transactionTickets)
          .values({
            timestamp: narcoticDispense.timestamp,
            patient_id: narcoticDispense.patient_id,
            store_id: 1,
            user_id: "",
            is_dispense: true,
          })
          .returning();

        await tx.insert(transactions).values({
          ticket_id: dispTicket.id,
          item_id: narcoticDispense.item_id,
          qty: narcoticDispense.qty,
          unit_price: narcoticDispense.unit_price,
        });
      }

      const [newCount] = await tx
        .insert(status)
        .values({
          item: "narcotics_dispensed",
          value: latestNarcoticsDispensedCount + fetchedNarcoticsDispensed.values.length,
        })
        .onConflictDoUpdate({ target: status.item, set: { value: sql`excluded.value` } })
        .returning();

      console.log(
        formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
        "♻️✔️ Synced",
        fetchedNarcoticsDispensed.values.length,
        "narcotic dispenses. Current count is",
        newCount.value
      );
    }
  });

  const unsyncedNarcoticDispenses = await db.select().from(unsyncedNarcotics);

  if (unsyncedNarcoticDispenses.length) {
    console.log(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "⏫ UPLOADING",
      unsyncedNarcoticDispenses.length,
      "narcotic dispenses"
    );

    const appendResult = await saveNarcoticTicketToGoogleSheetBatch(
      unsyncedNarcoticDispenses.map((nd) => [
        nd.ticket_timestamp,
        nd.patient_id,
        null,
        nd.item_name,
        nd.qty,
      ])
    );

    if (!appendResult) return;

    await db.delete(unsyncedNarcotics);
    await db
      .update(status)
      .set({ value: sql`${status.value} + ${unsyncedNarcoticDispenses.length}` })
      .where(eq(status.item, "narcotics_dispensed"));
  }

  await db
    .insert(status)
    .values({ item: "last_patient_fetch", value_timestamp: new Date() })
    .onConflictDoUpdate({
      target: status.item,
      set: {
        value_timestamp: sql`excluded.value_timestamp`,
      },
    });
}

export async function syncDrugs() {
  // 0. Check if can fetch?
  const lastFetch = await db
    .select()
    .from(status)
    .where(eq(status.item, "last_drug_fetch"));

  if (
    lastFetch.length &&
    new Date().getTime() - lastFetch[0].value_timestamp!.getTime() < 60000
  ) // one minute
  {
    throw new Error("تم تحديث البيانات بالفعل.");
  }

  // 1. FETCH
  const fetchedDrugs = await getSheetRange(drugs_spreadsheetId, "الأدوية!A:P");

  reportSheetFetch(fetchedDrugs);

  if (!fetchedDrugs.values) {
    console.error(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "⚠️♻️ Database Sync Error. Couldn't fetch drugs."
    );
    return;
  }

  // 2. Truncate
  await db.delete(drugs);

  // 3. PARSE new data
  console.info(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), "🧮 Processing Drugs");
  const seedableDrugs = fetchedDrugs.values.slice(1).map((item) => drugRowToObject(item));

  // 4. INSERT New data
  await db.insert(drugs).values(seedableDrugs);

  console.info(
    formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
    "♻️✔️ Synced",
    fetchedDrugs.values.length,
    "drugs."
  );

  await db
    .insert(status)
    .values({ item: "last_drug_fetch", value_timestamp: new Date() })
    .onConflictDoUpdate({
      target: status.item,
      set: {
        value_timestamp: sql`excluded.value_timestamp`,
      },
    });
}
