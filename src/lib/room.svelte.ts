// The live room: the server's view of it, the drawing and the chat, pushed over Server-Sent
// Events, and the moves you send (the drawer's ink in small batches).
//
// EventSource gives up for good after one error page (Cloudflare's 502 during a deploy), so it
// reconnects itself, with backoff, and right away when the tab comes back or the network returns
// (learnings/node-server.md).

import { api, persist, type ChatLine, type Seat, type View } from './api';
import type { Op } from './ink';

const BACKOFF = [1000, 2000, 4000, 8000, 15000];
/** A live stream that sends nothing for this long has died without an error (plans/live-connection.md). */
const STALE = 45_000;
/** The drawer's ink goes up this often while the pen moves. */
const INK_EVERY = 50;
/** An ink batch without an answer for this long is sent again. */
const INK_WAIT = 6000;
const CHAT_KEEP = 200;

type InkListener = (event: { kind: 'canvas' | 'ink'; turn: number; team: number | null; ops: Op[] }) => void;
type Drawing = { turn: number; ops: Op[] };
/** A team duel has a drawing per team; every other turn one, under 'main'. */
const keyOf = (team: number | null | undefined) => (team === null || team === undefined ? 'main' : String(team));
type ReactListener = (event: { player: string; e: number }) => void;

/** One stream, either a player's (with a seat) or the big screen's (code only). */
export class Room {
  /** Replaced whole on every message, so it stays raw (no deep proxy to compare against). */
  view: View | null = $state.raw(null);
  chat: ChatLine[] = $state.raw([]);
  /** The stream is open. */
  live = $state(false);
  /** It has been open before: a closed stream now is a reconnect, not the first connect. */
  wasLive = $state(false);
  /** Server clock minus ours, for the countdown. */
  offset = $state(0);
  /** The current drawings as ops, by team ('main' outside a duel): what a canvas mounting now starts from. */
  drawings: Record<string, Drawing> = {};

  #source: EventSource | null = null;
  #attempt = 0;
  #timer = 0;
  #closed = false;
  /** The last sign of life on the stream: a view, any event, or the server's heartbeat. */
  #last = 0;
  #watch = 0;
  /** The last few clock readings; the largest has the least network delay in it. */
  #samples: number[] = [];
  #ink = new Set<InkListener>();
  #react = new Set<ReactListener>();
  #pending: Op[] = [];
  #pendingTurn = 0;
  #pendingTeam: number | null = null;
  /** The batch on its way, kept until the server has it: sent again when the answer doesn't come. */
  #flight: { turn: number; batch: number; ops: Op[] } | null = null;
  #batch = 0;
  /** Names this page's batches, so a second tab of the same player isn't taken for a repeat. */
  #page = Math.random().toString(36).slice(2, 12);
  #sending = false;
  #sendTimer = 0;
  #ready = new Set<() => void>();

  constructor(
    readonly code: string,
    readonly seat: Seat | null = null,
  ) {}

  connect() {
    this.#closed = false;
    addEventListener('online', this.#wake);
    document.addEventListener('visibilitychange', this.#wake);
    // EventSource only notices a dead stream when an error comes, which a phone changing networks may
    // never send: one that stays quiet past two heartbeats is reopened.
    clearInterval(this.#watch);
    this.#watch = window.setInterval(() => {
      if (!this.#closed && this.live && Date.now() - this.#last > STALE) this.#revive();
    }, 10_000);
    this.#open();
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    clearInterval(this.#watch);
    this.#source?.close();
    this.#source = null;
    this.live = false;
    removeEventListener('online', this.#wake);
    document.removeEventListener('visibilitychange', this.#wake);
  }

  /** A move; throws ApiError with the server's reason. `signal`: from track(), which may give up. */
  act(action: string, body?: unknown, signal?: AbortSignal) {
    if (!this.seat) return Promise.reject(new Error('no seat'));
    return api.act(this.seat, action, body, signal);
  }

  /** Resolves with the first view (the room is ready to show); rejects when `signal` gives up. */
  ready(signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.view) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        this.#ready.delete(done);
        resolve();
      };
      this.#ready.add(done);
      signal?.addEventListener(
        'abort',
        () => {
          this.#ready.delete(done);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  }

  /** Milliseconds left until a server timestamp. */
  left(at: number, now = Date.now()) {
    return Math.max(0, at - (now + this.offset));
  }

  onInk(fn: InkListener) {
    this.#ink.add(fn);
    return () => this.#ink.delete(fn);
  }

  onReact(fn: ReactListener) {
    this.#react.add(fn);
    return () => this.#react.delete(fn);
  }

  /** The drawing so far for a team (or the only one), if it belongs to this turn. */
  drawingFor(turn: number, team: number | null = null): Op[] {
    const d = this.drawings[keyOf(team)];
    return d && d.turn === turn ? d.ops : [];
  }

  /**
   * The drawer's own ops: kept as the drawing (they're already painted) and sent in batches, one
   * request at a time, with whatever piled up in between merged in.
   */
  ink(turn: number, ops: Op[], team: number | null = null) {
    const key = keyOf(team);
    if (this.drawings[key]?.turn !== turn) this.drawings[key] = { turn, ops: [] };
    this.drawings[key].ops.push(...ops.map((op) => [...op]));
    if (turn !== this.#pendingTurn) {
      this.#pending = [];
      this.#pendingTurn = turn;
    }
    this.#pendingTeam = team;
    for (const op of ops) {
      const last = this.#pending.at(-1);
      // More points of the stroke that's already waiting join its op.
      if (op[0] === 'p' && last?.[0] === 'p' && last[1] === op[1]) last.push(...op.slice(2));
      else this.#pending.push([...op]);
    }
    if (!this.#sending && !this.#sendTimer) this.#sendTimer = window.setTimeout(this.#flush, INK_EVERY);
  }

  /** Resolves once every ink batch is out (Fälscher passes the pen only after its stroke has gone). */
  async settle(limit = 2000) {
    const until = Date.now() + limit;
    while ((this.#pending.length || this.#sending || this.#sendTimer) && Date.now() < until) {
      if (this.#sendTimer && !this.#sending) {
        clearTimeout(this.#sendTimer);
        void this.#flush();
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  #flush = async () => {
    this.#sendTimer = 0;
    if (!this.#pending.length || !this.seat) return;
    const seat = this.seat;
    const flight = { turn: this.#pendingTurn, batch: ++this.#batch, ops: this.#pending.splice(0, 400) };
    this.#flight = flight;
    this.#sending = true;
    try {
      // Lost on the way, it goes again (the server knows a batch it has by its number), as long as the
      // turn is on; refused, it's dropped: the server's drawing is what counts.
      await persist(
        () => api.act(seat, 'ink', { turn: flight.turn, ops: flight.ops, page: this.#page, batch: flight.batch }, AbortSignal.timeout(INK_WAIT)),
        () => !this.#closed && this.view?.turn?.n === flight.turn && this.view.phase !== 'reveal',
      );
    } catch {
      // see above
    } finally {
      this.#flight = null;
      this.#sending = false;
      if (this.#pending.length) this.#sendTimer = window.setTimeout(this.#flush, INK_EVERY);
    }
  };

  #open() {
    clearTimeout(this.#timer);
    this.#source?.close();
    const query = this.seat ? `?p=${encodeURIComponent(this.seat.player)}` : '';
    const source = new EventSource(`/api/rooms/${this.code}/events${query}`);
    this.#source = source;
    this.#last = Date.now();
    source.addEventListener('ping', () => (this.#last = Date.now()));
    source.onopen = () => {
      this.#attempt = 0;
      this.#last = Date.now();
      this.live = true;
      this.wasLive = true;
    };
    source.addEventListener('view', (event) => {
      this.#last = Date.now();
      const view = parse<View>(event);
      if (!view) return;
      if (typeof view.now === 'number') {
        // The largest of the last few readings (the least delay in it), so countdowns don't jitter.
        this.#samples.push(view.now - Date.now());
        if (this.#samples.length > 8) this.#samples.shift();
        this.offset = Math.max(...this.#samples);
      }
      this.view = view;
      for (const done of [...this.#ready]) done();
      if (view.phase === 'gone') this.close();
    });
    source.addEventListener('canvas', (event) => {
      this.#last = Date.now();
      const body = parse<{ turn: number; team: number | null; ops: Op[]; seen?: { page: string; batch: number } }>(event);
      if (!body) return;
      // Coming back mid-drawing: what the server doesn't have yet stays on the drawer's sheet.
      if (body.turn === this.#pendingTurn && (body.team ?? null) === this.#pendingTeam) {
        const flight = this.#flight?.turn === body.turn && !(body.seen?.page === this.#page && body.seen.batch >= this.#flight.batch) ? this.#flight.ops : [];
        body.ops = [...body.ops, ...flight, ...this.#pending].map((op) => [...op]);
      }
      this.drawings[keyOf(body.team)] = { turn: body.turn, ops: body.ops };
      for (const fn of this.#ink) fn({ kind: 'canvas', turn: body.turn, team: body.team ?? null, ops: body.ops });
    });
    source.addEventListener('ink', (event) => {
      this.#last = Date.now();
      const body = parse<{ turn: number; team: number | null; ops: Op[] }>(event);
      if (!body) return;
      const key = keyOf(body.team);
      if (this.drawings[key]?.turn !== body.turn) this.drawings[key] = { turn: body.turn, ops: [] };
      this.drawings[key].ops.push(...body.ops);
      for (const fn of this.#ink) fn({ kind: 'ink', turn: body.turn, team: body.team ?? null, ops: body.ops });
    });
    source.addEventListener('chat', (event) => {
      this.#last = Date.now();
      const body = parse<{ lines: ChatLine[]; backlog?: boolean }>(event);
      if (!body) return;
      const known = new Set(this.chat.map((l) => l.id));
      const fresh = body.lines.filter((l) => !known.has(l.id));
      if (fresh.length) this.chat = [...this.chat, ...fresh].sort((a, b) => a.id - b.id).slice(-CHAT_KEEP);
    });
    source.addEventListener('react', (event) => {
      this.#last = Date.now();
      const body = parse<{ player: string; e: number }>(event);
      if (body) for (const fn of this.#react) fn(body);
    });
    source.onerror = () => {
      source.close();
      if (this.#source !== source) return;
      this.#source = null;
      this.live = false;
      if (this.#closed) return;
      const wait = BACKOFF[Math.min(this.#attempt++, BACKOFF.length - 1)];
      this.#timer = window.setTimeout(() => this.#open(), wait);
    };
  }

  /** A stream that went quiet without an error: reopen it, and show the reconnect meanwhile. */
  #revive() {
    this.live = false;
    this.#attempt = 0;
    this.#open();
  }

  #wake = () => {
    if (this.#closed || document.visibilityState === 'hidden') return;
    // A live stream stays, unless it has been quiet longer than a heartbeat (back from the background).
    if (this.live && Date.now() - this.#last < 25_000) return;
    this.#attempt = 0;
    this.#open();
  };
}

function parse<T>(event: Event): T | null {
  try {
    return JSON.parse((event as MessageEvent).data) as T;
  } catch {
    return null;
  }
}
