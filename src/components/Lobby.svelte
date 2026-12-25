<!--
  The lobby: the room's code, link and QR code, who's here (bots too), and the host's settings.
  A setting answers the tap at once and the server's echo takes over once it agrees
  (learnings/ui-preferences.md → "A control answers the tap").
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError, type Config, type Settings, type SpiceChoice, type View } from '../lib/api';
  import type { Avatar as AvatarValue } from '../lib/avatar';
  import { errorText, t, type Key } from '../lib/i18n.svelte';
  import type { Room } from '../lib/room.svelte';
  import { saveAvatar, saveCustom, savedCustom } from '../lib/session';
  import { actAt, waitAt } from '../lib/waits';
  import Avatar from './Avatar.svelte';
  import AvatarMaker from './AvatarMaker.svelte';
  import Qr from './Qr.svelte';

  let { room, view, config }: { room: Room; view: View; config: Config | null } = $props();

  const PRESETS: Record<string, Partial<Settings>> = {
    classic: { rounds: 3, seconds: 80, words: 3, hints: 2 },
    blitz: { rounds: 2, seconds: 45, words: 1, hints: 3 },
    forger: { rounds: 3, laps: 2, strokeSeconds: 15 },
    duel: { rounds: 2, seconds: 80, hints: 2 },
    telephone: { seconds: 80 },
  };
  const MODES = ['classic', 'blitz', 'forger', 'duel', 'telephone'] as const;
  const SPICES: SpiceChoice[] = $derived(config?.spices ?? ['off', 'random', 'blind', 'oneline', 'ink', 'three', 'mirror', 'shaky']);
  const TEAMS = $derived(config?.teams ?? [2, 3, 4]);
  const LAPS = $derived(config?.laps ?? [1, 2, 3]);
  const STROKES = $derived(config?.strokeSeconds ?? [10, 15, 20]);
  const ROUNDS = $derived(config?.rounds ?? [2, 3, 4, 5, 6, 8, 10]);
  const SECONDS = $derived(config?.seconds ?? [30, 45, 60, 80, 100, 120, 180, 240]);
  const WORDS = $derived(config?.words ?? [1, 2, 3, 4, 5]);
  const HINTS = $derived(config?.hints ?? [0, 1, 2, 3, 4, 5]);
  const PACKS = $derived(config?.packs ?? ['everyday', 'animals', 'food', 'places', 'jobs', 'office', 'sports', 'nature', 'things', 'travel', 'hobbies', 'fantasy']);

  let pending: Partial<Settings> = $state({});
  let sending: Promise<void> | null = null;
  let error = $state('');
  let more = $state(false);
  let copied = $state(false);
  let avatarOpen = $state(false);
  /** The sheet's content stays until its exit animation is over (its close event). */
  let avatarShown = $state(false);
  $effect(() => {
    if (avatarOpen) avatarShown = true;
  });
  let myAvatar: AvatarValue | null = $state(null);
  let customText = $state('');
  let customTimer = 0;

  const isHost = $derived(view.me === view.host);
  const settings: Settings = $derived({ ...view.settings, ...pending });
  const me = $derived(view.players.find((p) => p.id === view.me));
  const hostName = $derived(view.players.find((p) => p.id === view.host)?.name ?? '');
  const link = $derived(`${location.origin}/${view.code}`);
  const bots = $derived(view.players.filter((p) => p.bot).length);
  const duel = $derived(settings.mode === 'duel');
  const forger = $derived(settings.mode === 'forger');
  const telephone = $derived(settings.mode === 'telephone');
  const minPlayers = $derived(forger || telephone ? 3 : 2);
  const teamLists = $derived(
    Array.from({ length: view.settings.teams }, (_, team) => view.players.filter((p) => p.team === team)),
  );

  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // The server agrees: its value takes over.
  $effect(() => {
    const server = view.settings;
    const left = Object.fromEntries(Object.entries(pending).filter(([k, v]) => !same(server[k as keyof Settings], v)));
    if (Object.keys(left).length !== Object.keys(pending).length) pending = left;
  });

  function change(patch: Partial<Settings>) {
    if (!isHost) return;
    if (patch.mode && patch.mode !== settings.mode) Object.assign(patch, PRESETS[patch.mode]);
    pending = { ...pending, ...patch };
    void flush();
  }

  async function flush() {
    if (sending) return;
    const body = { ...pending };
    if (!Object.keys(body).length) return;
    error = '';
    sending = room.act('settings', body).then(
      () => {},
      (e) => {
        pending = {};
        error = errorText(e instanceof ApiError ? e.code : 'other');
      },
    );
    await sending;
    sending = null;
    if (Object.keys(pending).length && !same(pending, body)) void flush();
  }

  function togglePack(pack: string) {
    const packs = settings.packs.includes(pack as never) ? settings.packs.filter((p) => p !== pack) : [...settings.packs, pack];
    change({ packs: PACKS.filter((p) => packs.includes(p as never)) as Settings['packs'] });
  }

  function typeCustom(text: string) {
    customText = text;
    saveCustom(text);
    clearTimeout(customTimer);
    customTimer = window.setTimeout(() => {
      customTimer = 0;
      change({ custom: text });
    }, 700);
  }

  /** The start waits for the settings on their way, and for own words typed a moment ago. */
  async function start(from: Event) {
    error = '';
    try {
      await waitAt(
        from,
        async (signal) => {
          if (customTimer) {
            clearTimeout(customTimer);
            customTimer = 0;
            change({ custom: customText });
          }
          while (sending) await sending;
          await room.act('start', undefined, signal);
        },
        t('wait_start'),
      );
    } catch (e) {
      error = errorText(e instanceof ApiError ? e.code : 'other');
    }
  }

  onMount(() => {
    // The host's own words from last time come along.
    customText = view.settings.custom;
    const saved = savedCustom();
    if (isHost && !view.settings.custom && saved) {
      customText = saved;
      change({ custom: saved });
    }
  });

  /** A move; with the tapped control, the wait shows there (src/lib/waits.ts). */
  async function act(action: string, body?: unknown, from?: Event) {
    error = '';
    try {
      await actAt(room, action, body, from);
    } catch (e) {
      error = errorText(e instanceof ApiError ? e.code : 'other');
    }
  }

  // Someone leaves the list and the next one's button is under the finger: the second tap of a double tap
  // doesn't remove them too.
  let moved = -Infinity;
  let people = '';
  $effect(() => {
    const now = view.players.map((p) => p.id).join();
    if (people && now !== people) moved = performance.now();
    people = now;
  });
  function kick(player: string, event: Event) {
    if (performance.now() - moved > 600) void act('kick', { player }, event);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch {
      // The link is on the page to select by hand.
    }
  }

  function changeAvatar(next: AvatarValue) {
    myAvatar = next;
    saveAvatar(next);
    void act('avatar', { avatar: next });
  }
</script>

{#snippet choice(label: string, on: boolean, pick: () => void, disabled = false)}
  <button class="chip" type="button" aria-pressed={on} disabled={!isHost || disabled} onclick={pick}>{label}</button>
{/snippet}

<div class="lobby">
  <section class="box room">
    <div class="code-side">
      <span class="label">{t('code')}</span>
      <span class="code display">{view.code}</span>
      <span class="url">{link.replace(/^https?:\/\//, '')}</span>
      <div class="links">
        <button class="btn small" type="button" onclick={copy}>{copied ? t('copied') : t('copyLink')}</button>
        <a class="btn small quiet screen-link" href="/{view.code}/screen" target="_blank" rel="noopener" title={t('bigScreenHint')}>{t('bigScreen')}</a>
      </div>
    </div>
    <div class="qr"><Qr url={link} /></div>
  </section>

  <section class="players">
    <h2 class="head"><span>{t('players')}</span><span class="label">{t('playersCount', { n: view.players.length, max: 20 })}</span></h2>
    <ul>
      {#each view.players as p (p.id)}
        <li class:off={!p.online}>
          {#if p.id === view.me}
            <button class="face" type="button" aria-label={t('changeAvatar')} onclick={() => (avatarOpen = true)}>
              <Avatar avatar={myAvatar ?? p.avatar} size={52} />
              <span class="edit" aria-hidden="true">✎</span>
            </button>
          {:else}
            <span class="face"><Avatar avatar={p.avatar} size={52} /></span>
          {/if}
          <span class="name">{p.name}</span>
          <span class="tags">
            {#if p.id === view.host}<span class="tag lead">{t('leads')}</span>{/if}
            {#if p.id === view.me}<span class="tag">{t('you')}</span>{/if}
            {#if p.bot}<span class="tag bot">{t('bot')}</span>{/if}
          </span>
          {#if isHost && p.id !== view.me && !p.bot}
            <button class="kick" type="button" aria-label={t('kick', { name: p.name })} onclick={(e) => kick(p.id, e)}>×</button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if duel}
      <div class="teams">
        {#each teamLists as members, team (team)}
          <div class="team box alt">
            <span class="team-tag t{team}">{t('teamName', { name: t(`team_${team}` as Key) })}</span>
            <span class="faces">
              {#each members as p (p.id)}<Avatar avatar={p.avatar} size={28} />{/each}
              {#if !members.length}<span class="hint">{t('nobodyYet')}</span>{/if}
            </span>
            {#if me && me.team !== team}
              <button class="chip small" type="button" onclick={(e) => act('team', { team }, e)}>{t('joinTeam')}</button>
            {/if}
          </div>
        {/each}
        {#if isHost}<button class="chip" type="button" onclick={(e) => act('shuffle', undefined, e)}>{t('shuffleTeams')}</button>{/if}
      </div>
    {/if}
    {#if isHost}
      <div class="bots">
        <button class="chip" type="button" onclick={(e) => act('bot', { add: true }, e)} disabled={bots >= 8}>+ {t('addBot')}</button>
        {#if bots}<button class="chip" type="button" onclick={(e) => act('bot', { add: false }, e)}>− {t('removeBot')}</button>{/if}
        <span class="hint">{t('botsHint')}</span>
      </div>
    {/if}
  </section>

  <section class="box settings" aria-labelledby="game-h">
    <h2 class="head" id="game-h"><span>{t('game')}</span>{#if !isHost}<span class="label">{t('hostSets', { name: hostName })}</span>{/if}</h2>

    <div class="row">
      <span class="name">{t('mode')}</span>
      <div class="chips">
        {#each MODES as mode (mode)}
          {@render choice(t(`mode_${mode}`), settings.mode === mode, () => change({ mode }))}
        {/each}
      </div>
      <p class="hint wide">{t(`mode_${settings.mode}_hint`)}</p>
    </div>
    {#if !telephone}
    <div class="row">
      <span class="name">{t('rounds')}</span>
      <div class="chips">
        {#each ROUNDS as n (n)}{@render choice(String(n), settings.rounds === n, () => change({ rounds: n }))}{/each}
      </div>
    </div>
    {/if}
    {#if forger}
      <div class="row">
        <span class="name">{t('laps')}</span>
        <div class="chips">
          {#each LAPS as n (n)}{@render choice(String(n), settings.laps === n, () => change({ laps: n }))}{/each}
        </div>
      </div>
      <div class="row">
        <span class="name">{t('strokeTime')}</span>
        <div class="chips">
          {#each STROKES as n (n)}{@render choice(t('secondsUnit', { n }), settings.strokeSeconds === n, () => change({ strokeSeconds: n }))}{/each}
        </div>
      </div>
    {:else}
      <div class="row">
        <span class="name">{t('seconds')}</span>
        <div class="chips">
          {#each SECONDS as n (n)}{@render choice(t('secondsUnit', { n }), settings.seconds === n, () => change({ seconds: n }))}{/each}
        </div>
      </div>
      {#if !duel && !telephone}
        <div class="row">
          <span class="name">{t('words')}</span>
          <div class="chips">
            {#each WORDS as n (n)}{@render choice(String(n), settings.words === n, () => change({ words: n }))}{/each}
          </div>
        </div>
      {/if}
      {#if !telephone}
      <div class="row">
        <span class="name">{t('hints')}</span>
        <div class="chips">
          {#each HINTS as n (n)}{@render choice(String(n), settings.hints === n, () => change({ hints: n }))}{/each}
        </div>
      </div>
      {/if}
      {#if duel}
        <div class="row">
          <span class="name">{t('teams')}</span>
          <div class="chips">
            {#each TEAMS as n (n)}{@render choice(String(n), settings.teams === n, () => change({ teams: n }))}{/each}
          </div>
        </div>
      {/if}
      {#if !telephone}
      <div class="row">
        <span class="name">{t('spice')}</span>
        <div class="chips">
          {#each SPICES as sp (sp)}{@render choice(t(`spice_${sp}` as Key), settings.spice === sp, () => change({ spice: sp }))}{/each}
        </div>
        <p class="hint wide">{t(`spice_${settings.spice}_hint` as Key)}</p>
      </div>
      {/if}
    {/if}

    {#if more}
      {#if !forger && !telephone}
      <div class="row">
        <span class="name">{t('wordMode')}</span>
        <div class="chips">
          {#each ['normal', 'hidden', 'combo'] as const as m (m)}
            {@render choice(t(`wordMode_${m}`), settings.wordMode === m, () => change({ wordMode: m }))}
          {/each}
        </div>
        <p class="hint wide">{t(`wordMode_${settings.wordMode}_hint`)}</p>
      </div>
      {/if}
      <div class="row">
        <span class="name">{t('wordLang')}</span>
        <div class="chips">
          {#each ['de', 'en'] as const as lang (lang)}
            {@render choice(t(`lang_${lang}`), settings.lang === lang, () => change({ lang }))}
          {/each}
        </div>
      </div>
      <div class="row">
        <span class="name">{t('difficulty')}</span>
        <div class="chips">
          {#each ['mixed', 'easy', 'medium', 'hard'] as const as d (d)}
            {@render choice(t(`difficulty_${d}`), settings.difficulty === d, () => change({ difficulty: d }))}
          {/each}
        </div>
      </div>
      <div class="row">
        <span class="name">{t('packs')}</span>
        <div class="chips">
          {@render choice(t('allPacks'), settings.packs.length === PACKS.length, () => change({ packs: (settings.packs.length === PACKS.length ? [] : [...PACKS]) as Settings['packs'] }))}
          {#each PACKS as pack (pack)}
            {@render choice(t(`pack_${pack}` as Key), settings.packs.includes(pack as never), () => togglePack(pack), settings.onlyCustom)}
          {/each}
        </div>
      </div>
      <div class="row">
        <span class="name">{t('custom')}</span>
        {#if isHost}
          <div class="custom">
            <textarea class="input area" rows="3" placeholder={t('customPlaceholder')} value={customText} oninput={(e) => typeCustom(e.currentTarget.value)}></textarea>
            <p class="hint">{t('customHint')} {t('customCount', { n: settings.customCount })}</p>
            <div class="switch">
              <ewo-switch checked={settings.onlyCustom} aria-label={t('onlyCustom')} onchange={(e) => change({ onlyCustom: e.detail.checked })}></ewo-switch>
              <span aria-hidden="true">{t('onlyCustom')}</span>
            </div>
          </div>
        {:else}
          <p class="hint">{settings.customCount ? t('customSecret', { name: hostName, n: settings.customCount }) : '–'}</p>
        {/if}
      </div>
      <div class="row">
        <span class="name">{t('nearMiss')}</span>
        <ewo-switch checked={settings.nearMiss} disabled={!isHost} aria-label={t('nearMiss')} onchange={(e) => change({ nearMiss: e.detail.checked })}></ewo-switch>
      </div>
    {/if}
    <button class="btn small more" type="button" aria-expanded={more} onclick={() => (more = !more)}>
      {more ? t('less') : t('more')}
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </button>
  </section>

  <div class="go">
    {#if isHost}
      <button class="btn primary block" type="button" disabled={view.players.length < minPlayers} onclick={start}>{t('start')}</button>
      {#if view.players.length < minPlayers}<p class="hint center">{minPlayers === 3 ? t('startNeedsThree') : t('startNeeds')}</p>{/if}
    {:else}
      <p class="waiting display">{t('waitingFor', { name: hostName })}</p>
    {/if}
    {#if error}<p class="error center" role="alert">{error}</p>{/if}
  </div>
</div>

{#if me}
  <ewo-sheet
    open={avatarOpen}
    label={t('changeAvatar')}
    oncancel={() => (avatarOpen = false)}
    onclose={() => {
      avatarOpen = false;
      avatarShown = false;
    }}
  >
    <span slot="heading">{t('changeAvatar')}</span>
    {#if avatarShown}
      <div class="sheet-maker">
        <AvatarMaker avatar={myAvatar ?? me.avatar} onchange={changeAvatar} />
        <button class="btn primary block" type="button" onclick={() => (avatarOpen = false)}>{t('done')}</button>
      </div>
    {/if}
  </ewo-sheet>
{/if}

<style>
  .lobby {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 22px;
    max-width: 980px;
    margin: 12px auto 0;
  }
  @media (min-width: 900px) {
    .lobby {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
      align-items: start;
    }
    .room,
    .players {
      grid-column: 1;
    }
    .settings {
      grid-column: 2;
      grid-row: 1 / span 3;
    }
    .go {
      grid-column: 1;
    }
  }
  .room {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 16px;
  }
  .code-side {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .code {
    font-size: 54px;
    line-height: 0.95;
    letter-spacing: 0.06em;
  }
  .url {
    font: 500 12px/1.3 var(--ewo-mono);
    color: var(--mute);
    overflow-wrap: anywhere;
    user-select: all;
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  /* A phone is never the big screen (and the big screen looks broken on one): no link there, upright
     or sideways. Tablets and laptops keep it. */
  @media (max-width: 699px), (max-height: 499px) {
    .screen-link {
      display: none;
    }
  }
  .qr {
    flex: none;
    width: 110px;
    margin-left: auto;
    padding: 6px;
    background: #ffffff;
    border: 2px solid var(--ink);
    border-radius: 6px;
  }
  @media (max-width: 400px) {
    .qr {
      width: 84px;
    }
    .code {
      font-size: 46px;
    }
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
    margin: 0 0 10px;
    font: 700 15px/1.2 var(--ewo-sans);
  }
  .players ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(86px, 1fr));
    gap: 14px 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .players li {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    text-align: center;
  }
  .players li.off {
    opacity: 0.5;
  }
  .face {
    position: relative;
    display: inline-grid;
    padding: 0;
    border: 0;
    background: none;
    border-radius: 50%;
  }
  button.face:focus-visible {
    outline: 3px solid var(--tape-2);
    outline-offset: 3px;
  }
  .edit {
    position: absolute;
    right: -6px;
    bottom: -2px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--hi);
    box-shadow: 0 0 0 1.5px var(--ink);
    font-size: 12px;
  }
  .name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font: 600 13px/1.2 var(--ewo-sans);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 3px;
    min-height: 16px;
  }
  .tag {
    padding: 1px 6px;
    border-radius: 6px;
    background: rgb(43 45 51 / 0.08);
    font: 600 10.5px/1.4 var(--ewo-sans);
    color: var(--ink-2);
  }
  .tag.lead {
    background: var(--hi);
    color: var(--hi-ink);
  }
  .tag.bot {
    background: rgb(79 195 185 / 0.3);
  }
  .kick {
    position: absolute;
    top: -6px;
    right: calc(50% - 38px);
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1.5px solid var(--ink);
    border-radius: 50%;
    background: var(--card);
    font: 700 15px/1 var(--ewo-sans);
  }
  .teams {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 16px;
  }
  .team {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 10px;
  }
  .team-tag {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    color: #ffffff;
    font: 700 13px/1.3 var(--ewo-sans);
  }
  .t0 { background: #c9341f; }
  .t1 { background: #2d5bd8; }
  .t2 { background: #8a6d00; }
  .t3 { background: #1f7a45; }
  .faces {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    flex: 1;
    min-width: 0;
  }
  .chip.small {
    min-height: 30px;
    font-size: 13px;
  }
  .bots {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
  }
  .hint {
    margin: 0;
    font-size: 13px;
    color: var(--mute);
  }
  .hint.center,
  .error.center {
    text-align: center;
  }
  .settings {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px;
  }
  .row {
    display: grid;
    grid-template-columns: 112px minmax(0, 1fr);
    gap: 6px 12px;
    align-items: center;
  }
  .row .name {
    font: 600 14px/1.2 var(--ewo-sans);
    white-space: normal;
    text-align: left;
  }
  .row .wide {
    grid-column: 2;
  }
  @media (max-width: 520px) {
    .row {
      grid-template-columns: 1fr;
    }
    .row .wide {
      grid-column: 1;
    }
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .custom {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .area {
    min-height: 84px;
    padding: 10px 12px;
    resize: vertical;
    font-weight: 500;
  }
  .switch {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 14px;
  }
  /* A disclosure, not a caption: an outline and a chevron that turns when open (the user, 2026-12-07). */
  .more {
    align-self: flex-start;
    border-width: 1.5px;
    border-color: rgb(43 45 51 / 0.35);
    padding-inline: 14px 10px;
  }
  .more svg {
    flex: none;
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform var(--ewo-dur-2, 200ms) var(--ewo-ease);
  }
  .more[aria-expanded='true'] svg {
    transform: rotate(180deg);
  }
  @media (prefers-reduced-motion: reduce) {
    .more svg {
      transition: none;
    }
  }
  .go {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .waiting {
    margin: 0;
    text-align: center;
    font-size: 26px;
  }
  .sheet-maker {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding-top: 12px;
  }
</style>
