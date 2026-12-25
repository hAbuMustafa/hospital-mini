import {
  drugs_spreadsheetId,
  narcotics_spreadsheetId,
  patients_spreadsheetId,
} from "$app/env/private";
import { db } from "#lib/server/db/index.ts";
import {
  drugs,
  patient,
  patientAdmissions,
  patientDischarges,
  patientTransfers,
  status,
  transactions,
  transactionTickets,
} from "#lib/server/db/schema.ts";
import { getSheetRange, getSheetRanges } from "#lib/server/gcp/sheets.ts";
import {
  admissionRowToObject,
  transferRowToObject,
  dischargeRowToObject,
  drugRowToObject,
  narcoticDispenseRowToObject,
} from "#lib/server/gcp/utils.ts";
import { eq, ne, sql } from "drizzle-orm";
import { reportSheetFetch, reportSheetMultiFetch } from "./utils";
import { formatDate } from "#lib/date/utils.ts";

export async function initialize() {
  // 0. Check if can fetch?
  const canFetch = await getSheetRange(patients_spreadsheetId, "Changelog!E1");

  if (canFetch.values?.[0]?.[0]?.toUpperCase() !== "TRUE") {
    throw new Error("لا يمكن تحديث البيانات الآن.");
  }

  // 1. FETCH
  const fetchedPatient = await getSheetRanges(patients_spreadsheetId, [
    "Admissions!C:T",
    "Transfers!B:E",
    "Discharges!B:E",
    "Changelog!A:A",
  ]);

  reportSheetMultiFetch(fetchedPatient);

  const fetchedNarcoticsDispensed = await getSheetRange(
    narcotics_spreadsheetId,
    "Dispensed!A:E"
  );

  reportSheetFetch(fetchedNarcoticsDispensed);

  const fetchedDrugs = await getSheetRange(drugs_spreadsheetId, "الأدوية!A:P");

  reportSheetFetch(fetchedDrugs);

  if (
    !fetchedPatient.Admissions.values ||
    !fetchedPatient.Transfers.values ||
    !fetchedPatient.Discharges.values ||
    !fetchedPatient.Changelog.values ||
    !fetchedNarcoticsDispensed.values ||
    !fetchedDrugs.values
  ) {
    console.error(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "⚠️⏬ Database initialization Error. No data could be fetched."
    );
    process.exit(1);
  }

  // 2. TRUNCATE Old data
  await db.delete(drugs);
  await db.delete(patientAdmissions);
  await db.delete(patientTransfers);
  await db.delete(patientDischarges);
  await db.delete(transactionTickets).where(eq(transactionTickets.user_id, ""));
  await db.update(status).set({ value: 0 }).where(ne(status.item, "first_date"));

  // reset sequences
  await db.run("UPDATE sqlite_sequence set seq = 0 where name = 'patientTransfers'");

  console.info(
    formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
    "🧹 Tables Truncated Successfully"
  );

  // 3. PARSE new data
  const seedableDrugs = fetchedDrugs.values.slice(1).map((item) => drugRowToObject(item));

  const seedableAdmissions = fetchedPatient.Admissions.values
    .slice(1)
    .map((item) => admissionRowToObject(item));
  const seedableDischarges = fetchedPatient.Discharges.values
    .slice(1)
    .map((item) => dischargeRowToObject(item));
  const seedableTransfers = fetchedPatient.Transfers.values
    .slice(1)
    .map((item) => transferRowToObject(item));
  const seedableNarcoticsDispensed = fetchedNarcoticsDispensed.values
    .slice(1)
    .map((item) => narcoticDispenseRowToObject(item));

  console.info(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), "🧮 Processed values");

  // 4. INSERT New data
  try {
    await db.insert(drugs).values(seedableDrugs);

    console.info(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "💊✔️ Drugs Inserted Successfully"
    );

    for (const admission of seedableAdmissions) {
      await db.transaction(async (tx) => {
        await tx.insert(patientTransfers).values({
          patient_id: admission.admission.file_number as string,
          timestamp: admission.admission.admission_date as Date,
          to_ward: admission.admission.ward_on_admission as string,
          is_admission: true,
        });

        let [patientRecord] = admission.patient.id_number
          ? await tx
              .select()
              .from(patient)
              .where(eq(patient.id_number, admission.patient.id_number))
          : await tx
              .select()
              .from(patient)
              .where(eq(patient.name, admission.patient.name!));

        if (!patientRecord) {
          patientRecord = await tx
            .insert(patient)
            .values(admission.patient)
            .returning()
            .then(([record]) => record);
        }

        await tx.insert(patientAdmissions).values({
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

    console.info(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "🏥✔️ Admissions Inserted Successfully"
    );

    for (const transfer of seedableTransfers) {
      await db.insert(patientTransfers).values(transfer);
    }

    console.info(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "🛌🏻✔️ Ward Transfers Inserted Successfully"
    );

    for (const discharge of seedableDischarges) {
      await db.insert(patientDischarges).values(discharge);
    }

    console.info(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "👋🏻✔️ Patient Discharges Inserted Successfully"
    );

    for (const narcoticDispense of seedableNarcoticsDispensed) {
      await db.transaction(async (tx) => {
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
      });
    }

    console.info(
      formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"),
      "⚕️✔️ Dispensed Narcotics Replaced Successfully"
    );
  } catch (e) {
    console.error(formatDate(new Date(), "YYYY-MM-DD (HH:mm:ss)"), "INSERT FAILED::", e);
    process.exit(1);
  }

  // 5. UPDATE status numbers
  await db
    .insert(status)
    .values([
      { item: "admissions", value: fetchedPatient.Admissions.values.length },
      { item: "transfers", value: fetchedPatient.Transfers.values.length },
      { item: "discharges", value: fetchedPatient.Discharges.values.length },
      { item: "updates", value: fetchedPatient.Changelog.values.length },
      { item: "narcotics_dispensed", value: fetchedNarcoticsDispensed.values.length },
      { item: "last_patient_fetch", value_timestamp: new Date() },
      { item: "last_drug_fetch", value_timestamp: new Date() },
    ])
    .onConflictDoUpdate({
      target: status.item,
      set: {
        value: sql`excluded.value`,
        value_timestamp: sql`excluded.value_timestamp`,
      },
    });
}
