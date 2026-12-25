// Production server: the game (server/api.mjs) on Folio's shared server
// (vendor/ewo/server), which brings the built page from ../dist, the headers, the Census and feedback
// forwarders and Dashboard's defaults (the manifest is public/ewo.config.json). No dependencies.
//
//   PORT=8080 HOST=0.0.0.0 node server/server.mjs
//
// The environment variables are in the README.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApi } from './api.mjs';
import { createGames } from './game.mjs';
import { serve } from '../vendor/ewo/server/serve.mjs';

const games = createGames();
const api = createApi({ games });

// The build writes the pre-paint script (public/boot.js) into the page; the policy names it by its hash.
const page = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);

await serve({
  name: 'Kritzle',
  slug: 'kritzle',
  root: new URL('..', import.meta.url),
  census: process.env.KRITZLE_CENSUS,
  // The gallery's downloads are drawn on a canvas and saved as blob: URLs.
  csp: { 'img-src': ['blob:'] },
  handlers: [api.handle],
  csp: { 'script-src': inline },
  // Hands the host's seat on, ends a gone drawer's turn, clears out empty rooms (server/game.mjs → tick).
  tick: () => games.tick(),
  // The open event streams first: they'd hold the shutdown up.
  close: () => {
    api.close();
    games.close();
  },
});
