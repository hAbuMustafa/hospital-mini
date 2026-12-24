<script lang="ts">
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import PersonIcon from "@lucide/svelte/icons/user-pen";
  import DrugIcon from "@lucide/svelte/icons/pill";
  import SyncButton from "./SyncButton.svelte";
  import Filter from "../AuthzFilter.svelte";
  import {
    startDrugSync,
    startPatientsSync,
    startSync,
  } from "../../../routes/(authed)/sync.remote";

  let AllIsLoading = $state(false);
  let patientsIsLoading = $state(false);
  let drugsIsLoading = $state(false);

  let loading = $derived(AllIsLoading || patientsIsLoading || drugsIsLoading);
</script>

<div class="sync-buttons-wrapper">
  <Filter allowRole={["*-ph-*"]}>
    <SyncButton
      bind:loading={AllIsLoading}
      endpoint={startSync}
      aria-label="تحديث جميع البيانات"
      title="تحديث جميع البيانات"
      disabled={loading}>
      <RefreshCwIcon class="refresh-icon" />
    </SyncButton>
  </Filter>

  <SyncButton
    bind:loading={patientsIsLoading}
    endpoint={startPatientsSync}
    aria-label="تحديث بيانات المرضى"
    title="تحديث بيانات المرضى"
    disabled={loading}>
    <PersonIcon color="lightgreen" />
    <span class="refresh-indicator">
      <RefreshCwIcon size="16px" class="refresh-icon" />
    </span>
  </SyncButton>

  <Filter allowRole={["*-ph-*"]}>
    <SyncButton
      bind:loading={drugsIsLoading}
      endpoint={startDrugSync}
      aria-label="تحديث بيانات الأدوية"
      title="تحديث بيانات الأدوية"
      disabled={loading}>
      <DrugIcon color="light-dark(maroon, salmon)" />
      <span class="refresh-indicator">
        <RefreshCwIcon size="16px" class="refresh-icon" />
      </span>
    </SyncButton>
  </Filter>
</div>

<style>
  .refresh-indicator {
    position: absolute;
    inset-inline-start: 0;
    inset-block-end: 0;
    display: flex;
  }
</style>
