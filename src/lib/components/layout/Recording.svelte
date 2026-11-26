<script lang="ts">
  import { browser } from "$app/env";
  import Eye from "@lucide/svelte/icons/eye";
  import EyeOff from "@lucide/svelte/icons/eye-off";

  let recording = $state(Boolean(browser ? localStorage.getItem("recording") : false));

  $effect(() => {
    document.body.classList.toggle("recording", recording);

    if (browser) {
      localStorage.setItem("recording", recording ? "true" : "");
    }
  });
</script>

<label>
  <input type="checkbox" bind:checked={recording} />
  {#if recording}
    <EyeOff color="maroon" />
  {:else}
    <Eye color="salmon" />
  {/if}
</label>

<style>
  input {
    display: none;
  }
</style>
