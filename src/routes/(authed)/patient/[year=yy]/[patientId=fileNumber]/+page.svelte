<script lang="ts">
  import { page } from "$app/state";
  import Timeline from "#lib/components/Timeline/Timeline.svelte";
  import { formatDate, getDuration, getTermed, getAge } from "#lib/date/utils.ts";
  import { countryMap, getFlagEmoji } from "#lib/utils/countries.ts";
  import {
    getOtherAdmissions,
    getPatientData,
    getPatientTransfers,
  } from "./getPatientHistory.remote";
  import Female from "@lucide/svelte/icons/venus";
  import Male from "@lucide/svelte/icons/mars";
  import { authState } from "#lib/auth-client/auth.svelte.ts";

  const patientId = [page.params.year, page.params.patientId].join("/");

  const patient = await getPatientData(patientId);
  const transfers = await getPatientTransfers(patientId);
  const otherAdmissions = patient.id_number
    ? await getOtherAdmissions({ patientId, patientIdDocNumber: patient.id_number })
    : [];
</script>

<h1 class:insured={patient.insured}>
  {#if typeof patient.gender === "boolean"}
    <span class="patient_gender">
      {#if patient.gender !== false}
        <Male color="royalblue" />
      {:else}
        <Female color="pink"></Female>
      {/if}
    </span>
  {/if}
  <span class="patient_name pii">
    {patient.name}
  </span>
  {#if patient.birthdate}
    <span class="patient_age">
      ({patient.birthdate ? getTermed(getAge(patient.birthdate), "عام", "أعوام") : ""})
    </span>
  {/if}
  {#if patient.nationality !== "EG"}
    <span class="patient_nationality flag" title={countryMap.get(patient.nationality)}>
      {getFlagEmoji(patient.nationality)}
    </span>
  {/if}
</h1>
<table class="patient-data">
  <tbody>
    <tr>
      <th>رقم القيد:</th>
      <td class="pii">{patient.file_number}</td>

      <th>{patient.id_type}:</th>
      <td class="pii">{patient.id_number}</td>
    </tr>
    <tr>
      <th>قسم الدخول:</th>
      <td>{patient.ward_on_admission}</td>

      <th>القسم الحالي:</th>
      <td>{patient.ward_recent ?? patient.ward_on_admission}</td>
    </tr>
    <tr>
      <th>تاريخ الدخول:</th>
      <td>{formatDate(patient.admission_date, "YYYY/MM/DD")}</td>

      <th>تاريخ الخروج:</th>
      <td>
        {#if patient.discharge_date}
          {formatDate(patient.discharge_date, "YYYY/MM/DD")}
        {/if}
      </td>
    </tr>
    <tr>
      <th>التشخيص:</th>
      <td>{patient.diagnosis}</td>

      <th>مدة الإقامة:</th>
      <td>
        {getTermed(
          getDuration(patient.admission_date, patient.discharge_date ?? new Date()) ?? 1,
          "يوم",
          "أيام"
        )}
        {#if !patient.discharge_date}
          حتى اليوم
        {/if}
      </td>
    </tr>
    <tr>
      <td colspan="4">
        <div class="actions-wrapper">
          {#if authState.user?.role === "admin" || authState.user?.role?.includes("-ph-")}
            <a class="btn invoice" href="/invoice/create/{patient.file_number}">
              استخراج فاتورة
            </a>
            <a
              class="btn tickets"
              href="/pharmacy/ticket?f={formatDate(patient.admission_date) +
                'T00:00:00'}&t={formatDate(patient.discharge_date ?? new Date()) +
                'T23:59:59'}&patient_id={patient.file_number}">
              عرض تذاكر الصرف
            </a>
            {#if !patient.discharge_date}
              <a class="btn dispense" href="/dispense/{patient.file_number}">صرف</a>
            {/if}
          {/if}
        </div>
      </td>
    </tr>
  </tbody>
</table>

{#if transfers.length}
  <h2>
    التحويلات الداخلية {#if transfers.length - 1}<small>
        ({transfers.length - 1})
      </small>{/if}
  </h2>
  <Timeline
    events={transfers}
    eventTime_name="timestamp"
    eventTitle_name="to_ward"
    dateTimeFormatter={(dt: Date) =>
      formatDate(dt, "YYYY/MM/DD (hh:mm A)").replace("AM", "ص").replace("PM", "م")}
    endEvent_label="خروج"
    endEvent_time={patient.discharge_date}
    endEvent_subtitle={patient.discharge_reason} />
{:else}
  <h2>التحويلات الداخلية</h2>
  <p>لا توجد تحويلات مسجلة للمريض بين الأقسام</p>
{/if}

{#if otherAdmissions.length}
  <h2>مرات الدخول الأخرى <small>({otherAdmissions.length})</small></h2>
  <table class="other-admissions">
    <thead>
      <tr>
        <th rowspan="2">رقم القيد</th>
        <th colspan="2">فترة الإقامة</th>
        <th rowspan="2">سبب الخروج</th>
      </tr>
      <tr>
        <th>من</th>
        <th>إلى</th>
      </tr>
    </thead>
    <tbody>
      {#each otherAdmissions as p (p.file_number)}
        <tr>
          <td>
            <a href="/patient/{p.file_number}" class="btn pii" data-sveltekit-reload>
              {p.file_number}
            </a>
          </td>
          <td>{formatDate(p.admission_date, "YYYY/MM/DD")}</td>
          <td>
            {#if p.discharge_date}
              {formatDate(p.discharge_date, "YYYY/MM/DD")}
            {/if}
          </td>
          <td>{p.discharge_reason}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{:else}
  <h2>مرات الدخول الأخرى</h2>
  <p>لا توجد مرات دخول أخرى مسجلة</p>
{/if}

<style>
  h1 {
    position: relative;
    margin-block-start: 0;

    &.insured::after {
      content: "مؤمن عليه";
      font-size: 1rem;
      position: absolute;
      inset-inline-start: 100%;
      inset-block-start: 0;
      rotate: -45deg;
      white-space: nowrap;

      background-color: orange;
      color: contrast-color(orange);
      border-radius: 4px;
      padding: 0.25rem 0.2rem;
    }
  }

  table.patient-data {
    th {
      text-align: end;
    }

    td {
      padding-inline: 5vw;
    }
  }

  h2 > small {
    color: gray;
    vertical-align: text-top;
  }

  table.other-admissions {
    border-collapse: collapse;

    th,
    td {
      border: var(--main-border);
      padding: 0.25rem 0.5rem;
    }
  }

  a.btn {
    display: inline-block;
    width: 80%;
  }

  .actions-wrapper {
    padding: 0.5rem;
    display: flex;
    gap: 1rem;

    .invoice {
      --bg: gold;
    }
    .dispense {
      --bg: green;
    }
  }
</style>
