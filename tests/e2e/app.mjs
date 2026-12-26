// What Folio's browser-test runner needs to know about Kritzle (folio/e2e/README.md). From development/:
//   node folio/e2e/run.mjs kritzle         [--grep words] [--browser webkit]
// Local only, never in CI. The rules, the rooms and the bots are tested in tests/*.mjs; here is what only
// shows in a browser.
import assert from 'node:assert/strict';

const json = { 'content-type': 'application/json' };
const api = async (base, path, body, token) => {
  const r = await fetch(`${base}/api/rooms${path}`, { method: 'POST', headers: { ...json, ...(token ? { 'x-kritzle-token': token } : {}) }, body: JSON.stringify(body ?? {}) });
  const answer = r.status === 204 ? null : await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${answer?.error}`);
  return answer;
};
const FACE = [1, 2, 3, 4, 5];

async function table(base, { people = ['Anna'], start = false, settings } = {}) {
  const host = await api(base, '', { name: people[0], avatar: FACE });
  const seats = [host];
  const act = (action, body, seat = host) => api(base, `/${host.code}/${action}`, body, seat.token);
  for (const name of people.slice(1)) seats.push(await api(base, `/${host.code}/join`, { name, avatar: FACE }));
  await act('settings', { lang: 'en', seconds: 240, ...settings });
  if (start) await act('start');
  return { code: host.code, seats, act };
}
/** Everyone's own view, kept open (`.inks`: the ink each of them got), so everybody is online. */
async function sit(base, tb) {
  const views = [];
  const inks = (views.inks = []);
  await Promise.all(
    tb.seats.map(async (seat, i) => {
      const r = await fetch(`${base}/api/rooms/${tb.code}/events?p=${encodeURIComponent(seat.player)}`);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      const read = async () => {
        const { done, value } = await reader.read();
        if (done) return false;
        text += value;
        for (let end; (end = text.indexOf('\n\n')) >= 0; text = text.slice(end + 2)) {
          const data = /^event: view\ndata: (.*)$/m.exec(text.slice(0, end));
          if (data) views[i] = JSON.parse(data[1]);
          const ink = /^event: (ink|canvas)\ndata: (.*)$/m.exec(text.slice(0, end));
          if (ink) {
            const body = JSON.parse(ink[2]);
            inks[i] = ink[1] === 'canvas' ? [...body.ops] : [...(inks[i] ?? []), ...body.ops];
          }
        }
        return true;
      };
      while (!views[i]) await read();
      void (async () => { while (await read()); })().catch(() => {});
    }),
  );
  return views;
}
/** What a page keeps to come back to its seat. */
const seatOf = (seat) => ({ [`kritzle:seat:${seat.code}`]: JSON.stringify({ player: seat.player, token: seat.token, at: Date.now() }) });
const PEOPLE = ['Anna', 'Ben', 'Cem'];
/** A started game; `drawer` is the index of who draws first, `guesser` of someone who doesn't. */
async function game(t, { choose = true, ...more } = {}) {
  const tb = await table(t.base, { people: PEOPLE, start: true, ...more });
  const views = await sit(t.base, tb);
  const index = (id) => views.findIndex((v) => v.me === id); // the seat's key is private, `me` is the public id
  const drawer = index(views[0].turn.drawer);
  const guesser = [0, 1, 2].find((i) => i !== drawer);
  if (choose && views[0].phase === 'choose') {
    await tb.act('choose', { index: 0 }, tb.seats[drawer]);
    await t.until(() => views.every((v) => v.phase === 'draw'), 'the drawing');
  }
  return { tb, views, drawer, guesser, index };
}
const telephone = (t, more) => game(t, { settings: { mode: 'telephone' }, ...more });
const kept = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), key);
/** A page of someone with a seat, at its table. */
async function at(t, tb, i = 0, options = {}) {
  const page = await t.page({ storage: seatOf(tb.seats[i]), ...options });
  await page.goto(`${options.base ?? t.base}/${tb.code}`);
  return page;
}
const NAME = { 'kritzle:name': 'Anna' };
const settings = (page) => page.locator('ewo-settings-button button').first();
/** Two taps on the same spot, as a finger does by accident on a phone. */
const tapTwice = async (page, locator) => { const b = await locator.boundingBox(); await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2, { delay: 30 }); };
const CARD = '.stage .top .what';
const SHEET = '.stage .sheet canvas';
const pen = async (page, points, { up = true } = {}) => {
  const b = await page.locator(SHEET).first().boundingBox();
  const to = ([x, y]) => [b.x + (b.width * x) / 800, b.y + (b.height * y) / 600];
  await page.mouse.move(...to(points[0]));
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...to(p), { steps: 4 });
  if (up) await page.mouse.up();
};
const drawing = async (page) => { await page.locator('.sheet.drawing').waitFor(); await page.waitForTimeout(500); };
const strokes = (ops) => (ops ?? []).filter((op) => op[0] === 's').length;
/** A pointer event of a finger, by its id. */
const finger = (page, type, id, x, y) => page.locator(SHEET).first().evaluate((c, [type, id, x, y]) => {
  const b = c.getBoundingClientRect();
  c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', button: type === 'pointermove' ? -1 : 0, bubbles: true, cancelable: true, clientX: b.x + (b.width * x) / 800, clientY: b.y + (b.height * y) / 600 }));
}, [type, id, x, y]);

export default {
  seed: { ...NAME },
  themes: ['light'],
  async setup({ base }) {
    const people = ['Anna', 'Benedikt der Gro', 'Christiane-Marie', 'Wilhelmine Weiß', 'Ben'];
    const make = (settings, start = true, who = people) => table(base, { people: who, start, settings });
    const all = Object.fromEntries(await Promise.all(Object.entries({
      lobby: make({ mode: 'duel' }, false), empty: make({}, false, ['Anna']), choose: make({ words: 3 }), draw: make({}), guess: make({}), forger: make({ mode: 'forger' }), write: make({ mode: 'telephone' }), end: make({}), screen: make({}),
    }).map(async ([k, tb]) => [k, await tb])));
    const views = Object.fromEntries(await Promise.all(Object.entries(all).map(async ([k, tb]) => [k, await sit(base, tb)])));
    const at = (k, id) => views[k].findIndex((v) => v.me === id);
    const drawer = (k) => at(k, views[k][0].turn.drawer);
    const seat = { lobby: 0, choose: drawer('choose'), draw: drawer('draw'), guess: [0, 1].find((i) => i !== drawer('guess')), forger: 0, write: 0, end: 0 };
    for (const [k, i] of Object.entries(seat)) Object.assign(this.seed, seatOf(all[k].seats[i]));
    for (const k of ['draw', 'guess', 'end', 'screen']) {
      const s = all[k].seats[drawer(k)];
      await all[k].act('choose', { index: 0 }, s);
      const n = views[k][0].turn.n;
      await all[k].act('ink', { turn: n, ops: [['s', 1, 5, 2, 200, 200, 100], ['p', 1, 400, 150, 200, 600, 420, 400], ['s', 2, 8, 1, 100, 500, 600], ['p', 2, 700, 480, 900]] }, s);
    }
    await all.guess.act('chat', { text: 'Is it a boat?' }, all.guess.seats[seat.guess]);
    await all.end.act('skip');
    await all.end.act('end');
    return all;
  },
  align: ['.bar', 'main'],
  pages: [
    { name: 'home', path: '/', ready: '.home h1' },
    { name: 'join', path: (d) => `/${d.empty.code}`, ready: '.join h1', offline: false },
    { name: 'lobby', path: (d) => `/${d.lobby.code}`, ready: '.lobby .players li', offline: false },
    { name: 'the words', align: 'the drawing and its columns are one group, with a head of its own', path: (d) => `/${d.choose.code}`, ready: '.choices .choice', offline: false },
    { name: 'the drawer', align: 'the drawing and its columns are one group, with a head of its own', path: (d) => `/${d.draw.code}`, ready: '.dock .swatch', offline: false },
    { name: 'guessing', align: 'the drawing and its columns are one group, with a head of its own', path: (d) => `/${d.guess.code}`, ready: '.stage .chat li', offline: false },
    { name: 'Fälscher', align: 'the drawing and its columns are one group, with a head of its own', path: (d) => `/${d.forger.code}`, ready: '.stage .order li', offline: false },
    { name: 'Stille Post', align: 'the drawing and its columns are one group, with a head of its own', path: (d) => `/${d.write.code}`, ready: '.stage .tell input', offline: false },
    { name: 'the end', path: (d) => `/${d.end.code}`, ready: '.final .gallery img', offline: false },
    { name: 'the big screen', align: 'a big screen, read from across the room', path: (d) => `/${d.screen.code}/screen`, ready: '.screen canvas, .small .code', offline: false },
  ],
  storage: [
    { key: 'kritzle:avatar', value: [3, 4, 5, 1, 2], id: () => 'a face' },
    { key: 'kritzle:custom', value: 'Stammtisch\nKantine\nBeamer', precious: true },
  ],
  sheets: [
    { name: 'settings', opener: settings },
    { name: 'your face', page: 'lobby', opener: (page) => page.locator('button.face') },
    { name: 'settings in the game', page: 'guessing', opener: settings },
    { name: 'a drawing', page: 'the end', opener: (page) => page.locator('.gallery .thumb').first() },
  ],
  // The big screen is made for 1280 × 720 to 1920 × 1080: a projector, or a window shared in a call.
  layoutSkip: ['.screen *'],
  skip: { 'blocked storage': 'a seat lives in the storage, so rooms ask for a name again; own test below' },
  tests: {
    'the big screen on a phone says where it belongs, and leads back': async (t) => {
      const page = await t.page({ viewport: { width: 390, height: 844 } });
      const asked = [];
      page.on('request', (r) => r.url().includes('/events') && asked.push(r.url()));
      await page.goto(`${t.base}/${t.data.screen.code}/screen`);
      await page.locator('.small .code').waitFor();
      assert.equal(await page.locator('.small .code').innerText(), t.data.screen.code);
      assert.equal(await page.locator('.screen').count(), 0);
      assert.deepEqual(asked, [], 'no live connection for a page that only points elsewhere');
      // On a bigger window it's the big screen again, and the other way round.
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.locator('.screen canvas').first().waitFor();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.locator('.small .btn').click();
      await page.locator('.join h1, .lobby, .stage').first().waitFor();
      assert.equal(new URL(page.url()).pathname, `/${t.data.screen.code}`);
    },
    'what you draw arrives: strokes, a fill, undo, clear held': async (t) => {
      const { tb, views, drawer, guesser } = await game(t);
      const page = await at(t, tb, drawer);
      await drawing(page);
      await pen(page, [[100, 100], [700, 100], [700, 500], [100, 500], [100, 100]]);
      await pen(page, [[300, 300], [500, 300]]);
      await t.until(() => strokes(views.inks[guesser]) === 2, 'two strokes');
      await page.keyboard.press('f');
      await pen(page, [[200, 200]]);
      await t.until(() => views.inks[guesser].some((op) => op[0] === 'f'), 'the fill');
      await page.keyboard.press('Control+z');
      await t.until(() => views.inks[guesser].at(-1)[0] === 'u', 'the undo');
      const clear = await page.locator('.tool.clear').boundingBox();
      await page.mouse.move(clear.x + 10, clear.y + 10);
      await page.mouse.down();
      await page.waitForTimeout(200);
      await page.mouse.up();
      await page.waitForTimeout(700);
      assert.equal(views.inks[guesser].at(-1)[0], 'u', 'a tap cleared the sheet');
      await page.mouse.down();
      await page.waitForTimeout(800);
      await page.mouse.up();
      await t.until(() => views.inks[guesser].at(-1)[0] === 'x', 'cleared');
    },
    'a second finger or the palm draws nothing': async (t) => {
      const { tb, views, drawer, guesser } = await game(t);
      const page = await at(t, tb, drawer);
      await drawing(page);
      await finger(page, 'pointerdown', 11, 100, 100);
      await finger(page, 'pointermove', 11, 200, 100);
      await finger(page, 'pointerdown', 12, 700, 500);
      await finger(page, 'pointermove', 12, 720, 520);
      await finger(page, 'pointermove', 11, 300, 100);
      await finger(page, 'pointerup', 12, 720, 520);
      await finger(page, 'pointermove', 11, 400, 100);
      await finger(page, 'pointerup', 11, 400, 100);
      await page.waitForTimeout(600);
      assert.equal(strokes(views.inks[guesser]), 1);
      const pts = views.inks[guesser].flatMap((op) => (op[0] === 's' ? [op[4]] : op.slice(2).filter((_, i) => i % 3 === 0)));
      assert.ok(Math.max(...pts) >= 395 && Math.max(...pts) <= 405, String(pts));
    },
    'a double tap on a word draws nothing on the sheet': async (t) => {
      const { tb, views, drawer, guesser } = await game(t, { choose: false, settings: { spice: 'oneline' } });
      const page = await at(t, tb, drawer);
      await page.locator('.choices .choice').first().waitFor();
      await page.waitForTimeout(400);
      const b = await page.locator('.choices .choice').first().boundingBox();
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.locator('.choices').waitFor({ state: 'detached' });
      await page.waitForTimeout(60);
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.waitForTimeout(500);
      assert.equal(strokes(views.inks[guesser]), 0);
      await pen(page, [[100, 100], [600, 400]]);
      await t.until(() => strokes(views.inks[guesser]) === 1, 'the one stroke');
    },
    'ink the network lost is sent again, once': async (t) => {
      const { tb, views, drawer, guesser } = await game(t);
      const page = await at(t, tb, drawer);
      await drawing(page);
      let n = 0;
      await page.route('**/ink', async (route) => {
        n++;
        if (n === 1) return route.abort('connectionreset'); // lost on the way there
        if (n === 3) { await route.fetch(); return route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' }); } // on the way back
        return route.continue();
      });
      t.quiet(/ink|502|Failed to load/);
      await pen(page, [[100, 100], [300, 100]]);
      await page.waitForTimeout(1500);
      await pen(page, [[100, 300], [300, 300]]);
      await pen(page, [[100, 500], [300, 500]]);
      await t.until(() => strokes(views.inks[guesser]) >= 3, 'all three strokes');
      await page.waitForTimeout(1500);
      assert.equal(strokes(views.inks[guesser]), 3);
    },
    'the drawer’s connection drops mid-drawing: nothing drawn is lost': async (t) => {
      const { tb, views, drawer, guesser } = await game(t);
      const gate = await t.gate();
      t.quiet(/Failed to load resource|ERR_|ink/);
      const page = await at(t, tb, drawer, { base: gate.base });
      await drawing(page);
      await pen(page, [[100, 100], [300, 100]]);
      await t.until(() => strokes(views.inks[guesser]) === 1, 'the first stroke');
      gate.cut();
      await page.waitForTimeout(300);
      await pen(page, [[100, 300], [300, 300]]);
      await page.waitForTimeout(700);
      gate.restore();
      await page.locator('ewo-connection[state=online]').waitFor({ state: 'attached', timeout: 20_000 });
      await t.until(() => strokes(views.inks[guesser]) === 2, 'the stroke drawn meanwhile', 12_000);
      const dark = await page.locator(SHEET).first().evaluate((c) => { const x = c.width / 800; const d = c.getContext('2d').getImageData(Math.round(200 * x), Math.round(300 * x), 1, 1).data; return d[0]; });
      assert.ok(dark < 90, `the drawer’s own sheet lost it: ${dark}`);
    },
    'the time is up with the pen down: the line ends there': async (t) => {
      const { tb, views, drawer } = await game(t);
      const page = await at(t, tb, drawer);
      await drawing(page);
      await pen(page, [[100, 100], [300, 100]], { up: false });
      await page.waitForTimeout(300);
      await tb.act('skip');
      await t.until(() => views[0].phase === 'reveal', 'the reveal');
      await page.locator('.reveal').waitFor();
      const refused = [];
      page.on('response', (r) => r.status() >= 400 && refused.push(r.url()));
      t.quiet(/409|403/);
      await page.mouse.move(300, 300, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      assert.deepEqual(refused, []);
    },
    'a guess that didn’t go out comes back, without taking the next one’s place': async (t) => {
      const { tb, guesser } = await game(t);
      const page = await at(t, tb, guesser);
      const field = page.locator('.talk input');
      await field.waitFor();
      await page.route('**/chat', async (route) => { await new Promise((r) => setTimeout(r, 500)); await route.abort(); });
      t.quiet(/chat|Failed to load/);
      await field.fill('boat');
      await field.press('Enter');
      await field.fill('ship');
      await page.locator('.talk .error').waitFor();
      assert.equal(await field.inputValue(), 'ship');
      await field.press('Enter');
      await t.until(async () => (await field.inputValue()) === 'ship', 'the guess back in the field');
    },
    'Stille Post: what you’re typing stays while the others finish': async (t) => {
      const { tb, views } = await telephone(t);
      const page = await at(t, tb, 0);
      const field = page.locator('.tell input');
      await field.fill('A cat on a bicy');
      await tb.act('tell', { text: 'Ben wrote this' }, tb.seats[1]);
      await t.until(() => views[0].turn.done.length === 1, 'Ben done');
      await page.waitForTimeout(400);
      assert.equal(await field.inputValue(), 'A cat on a bicy');
    },
    'Stille Post: a half-typed sentence counts when the time runs out': async (t) => {
      const { tb, views } = await telephone(t);
      const page = await at(t, tb, 0);
      await page.locator('.tell input').fill('A cat on a bicy');
      // Only the page's clock jumps; the next view (Ben is done) sets its timer by it.
      await page.evaluate((ahead) => { const now = Date.now; Date.now = () => now() + ahead; }, 600_000);
      await tb.act('tell', { text: 'Ben wrote this' }, tb.seats[1]);
      await page.locator('.sent').waitFor();
      assert.match(await page.locator('.sent').textContent(), /A cat on a bicy/);
      assert.equal(views[0].turn.done.length, 2);
    },
    'Stille Post: a double tap on skip skips one step': async (t) => {
      const { tb, views } = await telephone(t);
      const page = await at(t, tb, 0);
      const skip = page.locator('.end button.icon');
      await skip.waitFor();
      // Where it stands right now: on a wide screen it moves with the step's sheet.
      const press = async () => { const b = await skip.boundingBox(); await page.mouse.click(b.x + 15, b.y + 15); };
      await press();
      await t.until(() => views[0].turn.step === 1, 'the next step');
      await page.waitForTimeout(150);
      await press();
      await page.waitForTimeout(500);
      assert.equal(views[0].turn.step, 1);
      await page.waitForTimeout(700);
      await press();
      await t.until(() => views[0].turn.step === 2, 'a later skip');
    },
    'Stille Post: the keyboard’s room is given back for the drawing, and a slow server still shows it': async (t) => {
      const { tb, views } = await telephone(t);
      const page = await at(t, tb, 0, { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
      await page.locator('.tell input').tap();
      await page.locator('.stage.typing').waitFor();
      await page.locator('.tell input').fill('A cat');
      await page.locator('.tell input').press('Enter');
      for (const i of [1, 2]) await tb.act('tell', { text: `Satz ${i}` }, tb.seats[i]);
      await page.locator('.sheet.drawing').waitFor();
      assert.equal(await page.locator('.stage.typing').count(), 0);
      const n = views[0].turn.n;
      for (const [i, s] of tb.seats.entries()) await tb.act('ink', { turn: n, ops: [['s', 1, 4, 4, 100, 100 + i * 50, 0], ['p', 1, 700, 500, 300]] }, s);
      let times = 0;
      await page.route('**/prompt', (route) => (++times <= 1 ? route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' }) : route.continue()));
      t.quiet(/502/);
      for (const s of tb.seats) await tb.act('done', undefined, s);
      await t.until(() => views[0].turn.stepKind === 'describe', 'the next step');
      await page.locator('.sheet-box canvas, .sheet-box img').first().waitFor();
      await page.waitForTimeout(1500);
      assert.ok(times >= 2, `asked ${times}×`);
    },
    'own words typed right before the start are in the game': async (t) => {
      const tb = await table(t.base, { people: ['Anna', 'Ben'], settings: { onlyCustom: false } });
      const views = await sit(t.base, tb);
      const page = await at(t, tb);
      await page.locator('.more').click();
      await page.locator('.custom ewo-switch').click();
      await t.until(() => views[0].settings.onlyCustom, 'only own words');
      await page.locator('.custom textarea').fill(Array.from({ length: 30 }, (_, i) => `Kantine${String.fromCharCode(97 + (i % 26))}${i < 26 ? 'x' : 'y'}`).join('\n'));
      await page.locator('.go .btn.primary').click();
      await t.until(() => views[0].phase !== 'lobby', 'the game');
      const words = views.flatMap((v) => v.turn?.choices ?? []).map((c) => c.word);
      assert.ok(words.length && words.every((w) => w.startsWith('Kantine')), String(words));
    },
    'the gallery comes even when the server coughs at the end': async (t) => {
      const { tb, views, drawer } = await game(t);
      await tb.act('ink', { turn: views[0].turn.n, ops: [['s', 1, 4, 4, 100, 100, 0], ['p', 1, 700, 500, 300]] }, tb.seats[drawer]);
      const page = await at(t, tb, 0);
      await page.locator(CARD).waitFor();
      let times = 0;
      await page.route('**/gallery', (route) => (++times <= 2 ? route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' }) : route.continue()));
      t.quiet(/502/);
      await tb.act('skip');
      await tb.act('end');
      await page.locator('.gallery img').first().waitFor({ timeout: 8000 });
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.gallery > .btn').click()]);
      assert.match(file.suggestedFilename(), /^kritzle-.*\.png$/);
    },
    'a double tap on “×” removes one person': async (t) => {
      const tb = await table(t.base, { people: ['Anna', 'Ben', 'Cem', 'Dora'] });
      const views = await sit(t.base, tb);
      const page = await at(t, tb, 0, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const kick = page.locator('.lobby .players .kick').first();
      await kick.waitFor();
      await kick.scrollIntoViewIfNeeded();
      const b = await kick.boundingBox();
      const tap = () => page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await tap();
      await page.waitForTimeout(250);
      await tap();
      await page.waitForTimeout(500);
      assert.deepEqual(views[0].players.map((p) => p.name), ['Anna', 'Cem', 'Dora']);
      await page.waitForTimeout(300);
      await kick.click();
      await t.until(() => views[0].players.length === 2, 'the next one, later');
    },
    'a slow server doesn’t cost you your seat': async (t) => {
      const { tb } = await game(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      let times = 0;
      await page.route('**/join', (route) => (++times <= 2 ? route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' }) : route.continue()));
      t.quiet(/502/);
      await page.goto(`${t.base}/${tb.code}`);
      await page.locator(CARD).first().waitFor({ timeout: 12_000 });
    },
    'Back while a table opens stays on the page before': async (t) => {
      const { tb } = await game(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      await page.goto(t.base);
      await page.locator('.home h1').waitFor();
      await page.route('**/join', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); });
      await page.locator('.input.code').fill(tb.code);
      await page.locator('.join .btn').click();
      await page.waitForTimeout(300);
      await page.goBack();
      await page.locator('.home h1').waitFor();
      await page.waitForTimeout(2600);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.ok(await page.locator('.home h1').isVisible());
    },
    'Back, Forward and a reload at a table': async (t) => {
      const { tb } = await game(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      await page.goto(t.base);
      await page.locator('.input.code').fill(tb.code);
      await page.locator('.join .btn').click();
      await page.locator(CARD).first().waitFor();
      await page.goBack();
      await page.locator('.home h1').waitFor();
      await page.goForward();
      await page.locator(CARD).first().waitFor();
      await page.reload();
      await page.locator(CARD).first().waitFor();
    },
    'the connection drops and comes back': async (t) => {
      const { tb } = await game(t);
      const gate = await t.gate();
      t.quiet(/^console: Failed to load resource/); // the cut stream itself
      const page = await at(t, tb, 0, { base: gate.base });
      await page.locator(CARD).first().waitFor();
      const card = await page.locator(CARD).first().textContent();
      gate.cut();
      await page.locator('ewo-connection[state=reconnecting]').waitFor({ state: 'attached', timeout: 8000 });
      gate.restore();
      await page.locator('ewo-connection[state=online]').waitFor({ state: 'attached', timeout: 20_000 });
      assert.equal(await page.locator(CARD).first().textContent(), card);
    },
    'a table with the storage blocked': async (t) => {
      const page = await t.page({ prefs: false });
      await page.addInitScript(() => {
        for (const name of ['localStorage', 'sessionStorage', 'indexedDB']) Object.defineProperty(window, name, { get: () => { throw new DOMException('e2e', 'SecurityError'); } });
      });
      await page.goto(t.base);
      await page.locator('input[autocomplete=nickname]').fill('Anna');
      await page.locator('.home .btn.primary').click();
      await page.locator('.lobby').waitFor();
      await page.locator('.lobby .players li').first().waitFor();
    },
    'the host leaves, the game goes on; the next host ends it': async (t) => {
      const { tb } = await game(t);
      const [anna, ben] = [await at(t, tb, 0, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), await at(t, tb, 1)];
      await ben.locator(CARD).waitFor();
      await anna.locator(CARD).waitFor();
      await settings(anna).click();
      // "Yes, end it" comes up where "End the game" was: a double tap only asks.
      await anna.waitForTimeout(600);
      await tapTwice(anna, anna.locator('ewo-sheet[open] .game .pair button').first());
      await anna.waitForTimeout(700);
      await anna.getByRole('button', { name: 'Keep playing' }).click();
      await anna.locator('ewo-sheet[open]').getByRole('button', { name: /Leave/ }).first().click();
      await anna.waitForTimeout(600);
      await anna.locator('ewo-sheet[open] .btn.danger').click();
      await anna.locator('.home h1').waitFor();
      assert.equal(await kept(anna, `kritzle:seat:${tb.code}`), null);
      await settings(ben).click();
      await ben.locator('ewo-sheet[open]').getByRole('button', { name: /End/ }).first().click();
      await ben.waitForTimeout(600);
      await ben.locator('ewo-sheet[open] .btn.danger').click();
      await ben.locator('.final').waitFor();
    },
    'a room that is gone says so': async (t) => {
      const page = await t.page({ storage: seatOf({ code: 'BCDF', player: 'x', token: 'y' }) });
      t.quiet(/404/);
      await page.goto(`${t.base}/BCDF`);
      await page.locator('.gone .btn').click();
      await page.locator('.home h1').waitFor();
    },
  },
};
