<script lang="ts">
  import { getUnlinkedTickets } from "./(authed)/pharmacy/ticket.remote";

  const unlinked = await getUnlinkedTickets();
</script>

{#if unlinked.tickets.length}
  <p class="warning message">
    لديك {unlinked.tickets.length} تذكرة لم يتم ربطها بمرضى الأقسام. يرجى
    <a href="/pharmacy/link-tickets" class="btn">ربطها الآن</a>.
  </p>
{/if}
