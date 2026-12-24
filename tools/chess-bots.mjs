/* Measure how strong the bots really are.
   ------------------------------------------------------------
   A bot's rating in the app is not a label somebody picked. The bots
   play each other here, and they play Stockfish held to its own strength
   settings (UCI_Elo), which are the anchors; a rating is then fitted to
   every result at once. Run it again whenever a bot's depth or looseness
   changes, and copy the numbers it prints into BOTS in index.html.

     node tools/chess-bots.mjs --games 20 --anchor-games 40 --jobs 4 --out bots.json

   It loads the bot code straight out of index.html (the block between
   PLAY-CORE-BEGIN and PLAY-CORE-END) and the same engine the app ships,
   so what is measured is what plays. Each side gets its own engine
   process: a weak bot must not read a strong one's notes out of the
   shared memory. Games are played out to a real end; nothing is
   adjudicated, because a bot that cannot finish a won game is weaker
   for it and the number should say so.

   The scale is the engine's. It will not line up exactly with any
   website's ladder, and the app says so. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = new URL('..', import.meta.url).pathname;
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i === -1 ? d : process.argv[i + 1]; };
const GAMES = +arg('games', 24), JOBS = +arg('jobs', 4), OUT = arg('out', ''), ONLY = arg('worker', '');
const AGAMES = +arg('anchor-games', GAMES);     // the anchors carry the whole scale: give them more
const ANCHORS = (arg('anchors', '1320,1500,1700,1900')).split(',').filter(Boolean).map(Number);
const MAXPLY = +arg('maxply', 400);

function loadCore() {
  const html = readFileSync(root + 'index.html', 'utf8');
  const eng = html.match(/const Chess = \(\(\) => \{[\s\S]*?\n\}\)\(\);/)[0];
  const core = html.match(/PLAY-CORE-BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* PLAY-CORE-END \*\//)[1];
  const ctx = { Math, console };
  vm.runInNewContext(eng + core + ';Object.assign(this, { Chess, BOTS, botPick, gameOver });', ctx);
  return ctx;
}

class Engine {
  constructor() {
    this.p = spawn(process.execPath, [root + 'engine/stockfish-19-lite-single.js'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.buf = ''; this.wait = null; this.lines = [];
    this.p.stdout.on('data', d => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) !== -1) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        this.lines.push(line);
        if (this.wait && this.wait.re.test(line)) { const w = this.wait; this.wait = null; w.res(line); }
      }
    });
  }
  send(c) { this.p.stdin.write(c + '\n'); }
  until(re) { return new Promise(res => { this.wait = { re, res }; }); }
  async init() { this.send('uci'); await this.until(/^uciok/); this.send('setoption name Hash value 16'); this.send('isready'); await this.until(/^readyok/); }
  async newGame() { this.send('ucinewgame'); this.send('isready'); await this.until(/^readyok/); }
  /* Candidate moves, best first: [{ move, cp | mate }] and the engine's own choice. */
  async search(moves, o) {
    this.lines = [];
    this.send('setoption name MultiPV value ' + (o.multipv || 1));
    this.send('setoption name UCI_LimitStrength value ' + (o.elo ? 'true' : 'false'));
    if (o.elo) this.send('setoption name UCI_Elo value ' + o.elo);
    this.send('position startpos' + (moves.length ? ' moves ' + moves.join(' ') : ''));
    this.send('go' + (o.depth ? ' depth ' + o.depth : '') + (o.movetime ? ' movetime ' + o.movetime : ''));
    const bm = await this.until(/^bestmove/);
    const by = {};
    for (const l of this.lines) {
      if (!l.startsWith('info ') || !/ pv /.test(l) || /bound/.test(l)) continue;
      const k = +(l.match(/ multipv (\d+)/) || [0, 1])[1], sc = l.match(/ score (cp|mate) (-?\d+)/);
      if (!sc) continue;
      by[k] = { move: l.match(/ pv (\S+)/)[1], [sc[1]]: +sc[2] };
    }
    return { best: bm.split(' ')[1], lines: Object.keys(by).sort((a, b) => a - b).map(k => by[k]) };
  }
  quit() { try { this.send('quit'); } catch (e) {} this.p.kill(); }
}

/* A player is a bot from the app or an anchor: { id, bot } | { id, elo }. */
async function move(C, eng, pl, moves, pos) {
  if (pl.elo) return (await eng.search(moves, { elo: pl.elo, movetime: 100 })).best;
  const n = C.Chess.legal(pos).length;
  const r = await eng.search(moves, { depth: pl.bot.depth, multipv: pl.bot.tau > 0 || moves.length < 8 ? Math.min(n, pl.bot.width) : 1, movetime: 4000 });
  return C.botPick(r.lines, pl.bot, Math.random, moves.length) || r.best;
}

async function playGame(C, engs, white, black) {
  let pos = C.Chess.parse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const moves = [], keys = {}; let half = 0;
  keys[C.Chess.key(pos)] = 1;
  await engs[0].newGame(); await engs[1].newGame();
  for (;;) {
    const over = C.gameOver(pos, keys, half);
    if (over) return { res: over.res, why: over.why, plies: moves.length };
    if (moves.length >= MAXPLY) return { res: 'd', why: 'length', plies: moves.length };
    const w = pos.turn === 'w', u = await move(C, engs[w ? 0 : 1], w ? white : black, moves, pos);
    const m = C.Chess.find(pos, u);
    if (!m) throw new Error('illegal move ' + u + ' after ' + moves.join(' '));
    half = (pos.b[m.from].toLowerCase() === 'p' || pos.b[m.to] !== '' || m.ep) ? 0 : half + 1;
    pos = C.Chess.make(pos, m); moves.push(u);
    const k = C.Chess.key(pos); keys[k] = (keys[k] || 0) + 1;
  }
}

/* ---- one worker: play the pairings it was handed, print a line per game ---- */
if (ONLY) {
  const C = loadCore(), job = JSON.parse(readFileSync(ONLY, 'utf8'));
  const engs = [new Engine(), new Engine()];
  await engs[0].init(); await engs[1].init();
  const who = id => id[0] === 'a' ? { id, elo: +id.slice(1) } : { id, bot: Object.assign({}, C.BOTS.find(b => b.id === id), (job.tweak || {})[id] || {}) };
  for (const [a, b, n] of job.pairs) {
    let sa = 0;
    for (let g = 0; g < n; g++) {
      const flip = g % 2 === 1, r = await playGame(C, engs, who(flip ? b : a), who(flip ? a : b));
      const pa = r.res === 'd' ? 0.5 : (r.res === 'w') !== flip ? 1 : 0;
      sa += pa;
      console.log(JSON.stringify({ a, b, pa, why: r.why, plies: r.plies }));
      // a whitewash teaches nothing more: stop early
      if (g === 7 && (sa === 0 || sa === 8)) break;
    }
  }
  engs.forEach(e => e.quit());
  process.exit(0);
}

/* ---- the master: hand out pairings, gather results, fit ratings ---- */
const C = loadCore();
const bots = C.BOTS.map(b => b.id), anchors = ANCHORS.map(e => 'a' + e);
const pairs = [];
bots.forEach((b, i) => { for (const d of [1, 2]) if (bots[i + d]) pairs.push([b, bots[i + d], GAMES]); });
bots.forEach(b => anchors.forEach(a => pairs.push([b, a, AGAMES])));
const tweak = existsSync(arg('tweak', '')) ? JSON.parse(readFileSync(arg('tweak', ''), 'utf8')) : {};
const tmp = arg('tmp', '/tmp') + '/chess-bots-' + process.pid;
const results = [];
// longest pairings first, dealt round-robin, so the jobs finish together
const order = pairs.slice().sort((x, y) => (y[0][0] === 'b' ? +y[0].slice(1) : 0) - (x[0][0] === 'b' ? +x[0].slice(1) : 0));
await Promise.all(Array.from({ length: JOBS }, (_, j) => new Promise(done => {
  const mine = order.filter((_, i) => i % JOBS === j), f = `${tmp}-${j}.json`;
  writeFileSync(f, JSON.stringify({ pairs: mine, tweak }));
  const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', f, '--maxply', String(MAXPLY)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let buf = '';
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) !== -1) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { results.push(JSON.parse(l)); } catch (e) {} if (results.length % 50 === 0) console.error(results.length + ' games'); } });
  p.on('exit', done);
})));

/* Fit: every player's rating moves until expected scores match the
   real ones (logistic, 400-point scale). Anchors do not move. */
const ids = [...new Set(results.flatMap(r => [r.a, r.b]))];
const R = Object.fromEntries(ids.map(id => [id, id[0] === 'a' ? +id.slice(1) : 1000]));
for (let it = 0; it < 4000; it++) {
  const got = {}, exp = {};
  for (const r of results) {
    const e = 1 / (1 + Math.pow(10, (R[r.b] - R[r.a]) / 400));
    got[r.a] = (got[r.a] || 0) + r.pa; exp[r.a] = (exp[r.a] || 0) + e;
    got[r.b] = (got[r.b] || 0) + 1 - r.pa; exp[r.b] = (exp[r.b] || 0) + 1 - e;
  }
  for (const id of ids) if (id[0] !== 'a') R[id] += 6 * ((got[id] || 0) - (exp[id] || 0)) / Math.sqrt(results.filter(r => r.a === id || r.b === id).length || 1);
}
const table = {};
for (const r of results) { const k = r.a + ' v ' + r.b; table[k] = table[k] || { n: 0, s: 0, why: {}, plies: 0 }; table[k].n++; table[k].s += r.pa; table[k].plies += r.plies; table[k].why[r.why] = (table[k].why[r.why] || 0) + 1; }
console.log('\npairing            games  score   avg plies  endings');
Object.entries(table).forEach(([k, v]) => console.log(k.padEnd(18), String(v.n).padStart(5), (v.s / v.n * 100).toFixed(0).padStart(5) + '%', String(Math.round(v.plies / v.n)).padStart(10), ' ', JSON.stringify(v.why)));
console.log('\nmeasured ratings (anchors fixed):');
bots.forEach(id => { const b = C.BOTS.find(x => x.id === id); console.log(id.padEnd(5), b.name.padEnd(6), 'depth', String(b.depth).padStart(2), 'tau', String(b.tau).padStart(3), ' in the app:', String(b.r).padStart(4), ' measured:', Math.round(R[id])); });
if (OUT) writeFileSync(OUT, JSON.stringify({ ratings: R, table, results }, null, 1));
