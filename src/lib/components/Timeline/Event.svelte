<script lang="ts">
  import { getTermed } from "$lib/date/utils";

  type PropsT = {
    eventTitle: string;
    eventSubtitle?: string | null;
    eventTime: Date;

    direction: boolean;

    isEndEvent?: boolean;

    duration?: number;

    dateTimeFormatter?: Function;
  };

  let {
    eventTitle,
    eventSubtitle,
    eventTime,
    direction = true,
    isEndEvent = false,
    duration,
    dateTimeFormatter,
  }: PropsT = $props();
</script>

<div class="event-wrapper">
  {#if !direction}
    {@render eventTitleSegment()}
  {:else}
    {@render eventTimeSegment()}
  {/if}
  <span class="dot" class:end={isEndEvent}></span>
  {#if !direction}
    {@render eventTimeSegment()}
  {:else}
    {@render eventTitleSegment()}
  {/if}
</div>

{#snippet eventTitleSegment()}
  <span
    class="event-title event-{direction ? 'left' : 'right'}"
    title={duration ? `المدة ${getTermed(duration, "يوم", "أيام")}` : null}>
    {eventTitle}
    {#if eventSubtitle}
      <span class="event-subtitle">({eventSubtitle})</span>
    {/if}
  </span>
{/snippet}

{#snippet eventTimeSegment()}
  <small class="event-time event-{direction ? 'right' : 'left'}">
    {dateTimeFormatter?.(eventTime) ?? eventTime}
  </small>
{/snippet}

<style>
  .event-wrapper {
    width: 100%;
    gap: 1rem;
    align-items: center;

    display: grid;
    grid-template-columns: subgrid;
    grid-column: g-start / g-end;
  }

  .event-title {
    font-weight: bolder;
    font-size: 1.25rem;
  }

  .event-right {
    justify-self: end;
    grid-column: g-start / separator-start;
  }

  span,
  small {
    white-space: nowrap;
  }

  small {
    color: gray;
  }

  .dot {
    background-color: #7cd5e2;
    width: 12px;
    height: 12px;
    border: var(--main-border);
    border-radius: 50%;

    grid-column: separator-start / separator-end;

    &.end {
      background-color: red;
    }
  }

  .event-left {
    justify-self: start;
    grid-column: separator-end / g-end;
  }
</style>
