// The game over HTTP, on Folio's shared room API (vendor/ewo/server/room-api.mjs): the routes, body
// limits, errors and the event stream are there; here is what's Kritzle's.
//
// The actions a page posts to /api/rooms/:code/<action>, with its token in `x-kritzle-token`: settings,
// start, choose, chat, ink, like, react, skip, rematch, bot, avatar, kick, leave; team, shuffle (duel);
// pass, vote, unmask (Fälscher); tell, done, next, prev (Stille Post).
//
// The stream's events: `view` (the room as this page may see it, on every change), `canvas` (the whole
// drawing, on connect and at a new turn), `ink` (what the drawer added), `chat` (lines this page may read)
// and `react` (an emoji floating up).
//
// The drawer's ink goes up as small POSTs every ~50 ms while the pen is down, over the connection the
// page already has.

import {
  GameError,
  DEFAULT_SETTINGS,
  DIFFICULTY_CHOICES,
  HINT_CHOICES,
  MODES,
  LAP_CHOICES,
  REACTIONS,
  ROUND_CHOICES,
  SECOND_CHOICES,
  SPICE_CHOICES,
  STROKE_CHOICES,
  TEAM_CHOICES,
  WORD_CHOICES,
  WORD_MODES,
} from './game.mjs';
import { CUSTOM_LIMITS, LANGS, PACKS, counts } from './words/index.mjs';
import { createRoomApi } from '../vendor/ewo/server/room-api.mjs';

/** A batch of ink with a fill's region in it. */
const MAX_INK = 192 * 1024;

/**
 * @param {{ games: ReturnType<typeof import('./game.mjs').createGames> }} options
 */
export function createApi({ games }) {
  return createRoomApi({
    games,
    token: 'x-kritzle-token',
    errors: [GameError],
    limits: { ink: MAX_INK },
    gets: {
      // Stille Post: the drawing you're to describe (with your token)
      prompt: (code, token) => games.prompt(code, token),
      // Stille Post: every chain, from the showcase on
      chains: (code) => ({ chains: games.chains(code) }),
      // the finished game's drawings (once it's over)
      gallery: (code) => ({ drawings: games.gallery(code) }),
    },
    config: () => ({
      modes: MODES,
      rounds: ROUND_CHOICES,
      seconds: SECOND_CHOICES,
      words: WORD_CHOICES,
      hints: HINT_CHOICES,
      wordModes: WORD_MODES,
      difficulties: DIFFICULTY_CHOICES,
      langs: LANGS,
      packs: PACKS,
      counts,
      custom: CUSTOM_LIMITS,
      reactions: REACTIONS,
      spices: SPICE_CHOICES,
      teams: TEAM_CHOICES,
      laps: LAP_CHOICES,
      strokeSeconds: STROKE_CHOICES,
      defaults: DEFAULT_SETTINGS,
    }),
  });
}
