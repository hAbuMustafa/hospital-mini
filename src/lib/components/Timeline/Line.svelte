<script lang="ts">
  import { getTermed } from "$lib/date/utils";

  type PropsT = {
    indefinite?: boolean;
    length?: number;
    unifiedSeparators?: boolean;
  };

  let {
    indefinite = false,
    length = 4,
    unifiedSeparators = $bindable(true),
  }: PropsT = $props();
</script>

<div class="line-wrapper">
  <span
    class="line"
    class:fading={indefinite}
    style:--period-line-height={unifiedSeparators ? 4 : length}>
  </span>
  {#if length}
    <span class="duration">
      ({getTermed(length, "يوم", "أيام")})
    </span>
  {/if}
</div>

<style>
  .line-wrapper {
    display: grid;
    grid-template-columns: subgrid;

    grid-column: g-start / g-end;

    align-items: center;
    justify-items: center;
  }

  .line {
    width: 2px;
    background: light-dark(gray, #bdbdbd);
    height: calc(var(--period-line-height) * 10px);

    grid-column: separator-start / separator-end;

    &.fading {
      background: linear-gradient(light-dark(gray, #bdbdbd), 30%, transparent 99% 1%);
      height: 80px;
    }
  }

  .duration {
    margin-inline-start: 1rem;
    direction: rtl;
    vertical-align: middle;

    white-space: nowrap;

    grid-column: separator-end / g-end;
    justify-self: start;
  }
</style>
