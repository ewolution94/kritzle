// Every mode played at random while people drop out, come back and send nonsense. Whatever happens, the
// rooms may only ever refuse (a GameError): any other error would take the whole server down, because
// most of the game runs on timers. Not in CI; run it with `npm run test:sim`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameError, createGames } from '../server/game.mjs';
import { fakeClock, seededInt, watch, withIds } from './helpers.mjs';

const MODES = ['classic', 'blitz', 'forger', 'duel', 'telephone'];
const JUNK = [undefined, null, -1, 0, 1, 2, 99, 1.5, '', 'boat', 'x'.repeat(300), [], [1, 2, 3], {}, true];

test('chaos: nothing but a refusal ever comes out of a room', () => {
  const met = {};
  for (let seed = 1; seed <= 600; seed++) {
    const dice = seededInt(seed);
    const any = (list) => list[dice(list.length)];
    const clock = fakeClock();
    const broken = [];
    const games = withIds(createGames({ clock, randomInt: seededInt(seed + 5000), report: (e) => broken.push(e) }));
    const mode = MODES[seed % MODES.length];
    const allowed = (run) => {
      try {
        return run();
      } catch (error) {
        assert.ok(error instanceof GameError, `seed ${seed}, ${mode}: ${error.stack}`);
      }
    };
    const host = games.create({ name: 'Anna' });
    const seats = [host];
    const pages = [watch(games, host.code, host.player)];
    const act = (seat, action, body) => allowed(() => games.act(host.code, seat.token, action, body));
    for (let i = 0; i < 1 + dice(5); i++) {
      seats.push(games.join(host.code, { name: `P${i}` }));
      pages.push(watch(games, host.code, seats.at(-1).player));
    }
    for (let i = dice(3); i > 0; i--) act(host, 'bot', { add: true });
    act(host, 'settings', { mode, rounds: any([2, 3]), seconds: 30, words: any([1, 3, 5]), spice: any(['off', 'random']), wordMode: any(['normal', 'hidden', 'combo']), teams: any([2, 3, 4]) });
    act(host, 'start');
    for (let step = 0; step < 250; step++) {
      const i = dice(seats.length);
      const seat = seats[i];
      const turn = pages.find((p) => p?.view?.turn)?.view.turn;
      switch (dice(12)) {
        case 0: // a page closes, or comes back
          if (pages[i]) (pages[i].close(), (pages[i] = null));
          else pages[i] = allowed(() => watch(games, host.code, seat.player)) ?? null;
          break;
        case 1: // everyone's page closes at once
          if (dice(12) === 0) for (const k of pages.keys()) (pages[k]?.close(), (pages[k] = null));
          break;
        case 2:
          if (dice(8) === 0) act(seat, any(['leave', 'end', 'kick']), { player: any(seats).id });
          break;
        case 3:
          act(seat, 'choose', { index: any([0, 1, ...JUNK]) });
          break;
        case 4:
          act(seat, 'ink', { turn: turn?.n, page: any(['a', ...JUNK]), batch: any([1, 2, step, ...JUNK]), ops: any([[['s', step, 0, 1, 5, 5, 0], ['p', step, 9, 9, 5]], [['u'], ['x', 5]], [JUNK], JUNK, null]) });
          break;
        case 5:
          act(seat, any(['chat', 'tell', 'unmask']), { text: any(['boat', ...JUNK]) });
          break;
        case 6:
          act(seat, any(['done', 'pass', 'next', 'prev']));
          break;
        case 7:
          act(seat, 'vote', { player: any([any(seats).id, ...JUNK]) });
          break;
        case 8:
          act(seat, any(['like', 'react', 'team', 'avatar']), { value: any(JUNK), e: any(JUNK), team: any(JUNK), avatar: any(JUNK) });
          break;
        case 9:
          act(seat, any(['skip', 'rematch', 'start', 'shuffle', 'bot']), { add: any([true, false]) });
          break;
        case 10:
          act(seat, 'settings', { mode: any([mode, ...JUNK]), rounds: any(JUNK), custom: any(JUNK), packs: any(JUNK), teams: any(JUNK) });
          break;
        default:
          clock.advance(any([100, 700, 3000, 16_000, 31_000]));
          allowed(() => games.tick());
      }
      assert.deepEqual(broken.map((e) => e.stack), [], `seed ${seed}, ${mode}`);
      const phase = pages.find((p) => p?.view)?.view.phase;
      if (phase) met[`${mode} ${phase}`] = (met[`${mode} ${phase}`] ?? 0) + 1;
      if (phase === 'gone') break;
    }
  }
  // It got everywhere, or it proves little.
  for (const key of ['classic reveal', 'classic final', 'duel reveal', 'duel final', 'forger vote', 'forger reveal', 'forger final', 'telephone showcase', 'telephone final']) assert.ok(met[key], `never met ${key}: ${JSON.stringify(met)}`);
});
