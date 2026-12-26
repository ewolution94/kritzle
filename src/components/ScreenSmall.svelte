<!--
  The big screen's link opened on a phone: it's laid out for a projector or a shared window and falls
  apart here, so the page says where it belongs and leads back to the game (the user, 2026-12-26).
-->
<script lang="ts">
  import { t } from '../lib/i18n.svelte';

  let { code, onback }: { code: string; onback: () => void } = $props();
  const address = $derived(`${location.host}/${code}/screen`);
</script>

<div class="small">
  <div class="box card">
    <span class="label">{t('bigScreen')}</span>
    <b class="code display">{code}</b>
    <h1 class="display">{t('screenSmall')}</h1>
    <p class="hint">{t('screenSmallHint')}</p>
    <span class="url">{address}</span>
    <button class="btn primary block" type="button" onclick={onback}>{t('screenSmallBack')}</button>
  </div>
</div>

<style>
  .small {
    max-width: 440px;
    margin: 14px auto 0;
  }
  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 22px 16px 18px;
    text-align: center;
  }
  .code {
    font-size: 56px;
    line-height: 1;
    letter-spacing: 0.08em;
    margin-right: -0.08em;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    line-height: 1.1;
    text-wrap: balance;
  }
  .hint {
    margin: 0;
    color: var(--mute);
    text-wrap: balance;
  }
  .url {
    font-weight: 600;
    overflow-wrap: anywhere;
    user-select: all;
  }
</style>
