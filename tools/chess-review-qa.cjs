/* Does the game review tell the truth? Part one of two.
   ------------------------------------------------------------
   Plays whole games in the real page (a blundering stand-in for the
   learner against the app's own bots), runs the app's own review on each
   and writes out every verdict, sentence and retry puzzle it produced.
   tools/chess-review-check.py then checks them against native Stockfish.

     npx http-server -p 8899 -s -c-1 .          # the app, served locally
     node tools/chess-review-qa.cjs out.json 24
     python3 tools/chess-review-check.py out.json

   The same games are then read a second time by the coach (coachJudge,
   as a coached game does it, one move at a time), and those verdicts
   and sentences are written out and checked too.

   Run both after any change to judgeGame, secondLook, explainMove,
   moveAims, coachNote, fixFrom or the depth either searches to. See
   CLAUDE.md for the numbers of the last run. */
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }
const fs = require('fs');
const OUT = process.argv[2], GAMES = +(process.argv[3] || 12), SKIP = +(process.argv[4] || 0);      // SKIP: where in the list of pairings to start
(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto((process.env.HANBIT_URL || 'http://localhost:8899/') + '?lang=chess');
  await page.waitForFunction(() => typeof pzDbState !== 'undefined' && pzDbState === 'ready', null, { timeout: 15000 });
  await page.evaluate(() => { S = structuredCloneSafe(DEFAULTS); S.settings.fxLevel = 'off'; view = 'play'; render(); });
  const all = [];
  // the stand-in learner: [bot to face, how deep it looks, how loosely it plays]
  const plan = [['b2', 1, 200], ['b3', 2, 150], ['b4', 2, 110], ['b5', 3, 120], ['b6', 3, 90], ['b7', 4, 90], ['b8', 4, 60], ['b9', 5, 60]];
  for (let g = 0; g < GAMES; g++) {
    const [botId, depth, tau] = plan[(g + SKIP) % plan.length], color = (g + SKIP) % 2 ? 'b' : 'w';
    const r = await page.evaluate(async ([botId, depth, tau, color]) => {
      const ucis = [], keys = {}; let pos = Chess.parse(PLAY_START), half = 0, over = null;
      keys[Chess.key(pos)] = 1;
      while (!(over = gameOver(pos, keys, half)) && ucis.length < 140) {
        const mine = pos.turn === color, n = Chess.legal(pos).length, bb = mine ? { depth, tau, width: 60 } : botById(botId);
        const r = await Engine.search({ pos: playMovesCmd(ucis), depth: bb.depth, movetime: 4000, multipv: Math.min(n, bb.width) });
        const u = botPick(r.lines, bb, Math.random, ucis.length) || r.best, m = Chess.find(pos, u);
        half = (pos.b[m.from].toLowerCase() === 'p' || pos.b[m.to] !== '' || m.ep) ? 0 : half + 1;
        pos = Chess.make(pos, m); ucis.push(u);
        const k = Chess.key(pos); keys[k] = (keys[k] || 0) + 1;
      }
      const rec = { id: 'qa' + Math.random().toString(36).slice(2, 8), t: Date.now(), bot: botId, br: botById(botId).r, color,
        res: over ? over.res : playOther(color), why: over ? over.why : 'resign', moves: ucis.join(' '), r0: 600, r1: 600, rev: null };
      playState().games.unshift(rec);
      const t0 = Date.now();
      reviewStart(rec);
      await new Promise(res => { const t = setInterval(() => { if (!rvJob && ((rec.rev && rec.rev.w) || rec.revErr)) { clearInterval(t); res(); } }, 100); });
      const G = replayGame(ucis, PLAY_START), R = rec.rev || { mo: [], n: {}, k: '' };
      const fx = playState().fix.filter(f => f.id.split(':')[0] === rec.id);
      // every move of the player's that was NOT flagged, for the missed-blunder count
      const quiet = [];
      G.ms.forEach((m, i) => { if (G.pos[i].turn === color && 'bg'.includes(R.k[i])) quiet.push({ i, fen: Chess.fen(G.pos[i]), uci: Chess.uci(m) }); });
      /* The coach, on the same game: every move of the player's read the
         way a coached game reads it (the position searched first, as it
         is while you think; the table cleared before each, as the bot's
         own search leaves it), and every verdict and sentence kept. */
      const coach = [], t1 = Date.now();
      for (let i = 0; i < G.ms.length; i++) {
        if (G.pos[i].turn !== color) continue;
        const at = playMovesCmd(ucis.slice(0, i));
        const ahead = Engine.search({ pos: at, depth: COACH.depth, movetime: COACH.time, multipv: Math.min(COACH.width, Chess.legal(G.pos[i]).length), tag: 'coach', fresh: true }).then(r2 => r2.lines);
        const n = await coachJudge({ pos: G.pos.slice(0, i + 2), ms: G.ms.slice(0, i + 1), sans: G.sans.slice(0, i + 1) }, ucis, i, ahead);
        coach.push({ i, k: n.kind, k0: n.first || n.kind, clear: n.clear, line: n.line, sure: n.sure, hold: n.hold, d: n.drop, why: n.why, better: n.better, does: n.does, aims: n.aims || {}, fen: Chess.fen(G.pos[i]), played: n.u, playedSan: n.san, best: n.best, bestSan: n.bestSan, fix: n.fix, depth: (n.lines[0] || {}).d || 0,
          read: (n.read || []).map(l => Object.assign({}, l, { pv: l.pv.slice(0, 8) })), pair: n.pair ? n.pair.map(l => Object.assign({}, l, { pv: l.pv.slice(0, 8) })) : null });
      }
      const coachMs = Date.now() - t1;
      return { id: rec.id, bot: botId, color, plies: ucis.length, res: rec.res, why: rec.why, ms: Date.now() - t0, err: rec.revErr || '', acc: R.acc, n: R.n, coach, coachMs,
        mo: (R.mo || []).map(m => ({ i: m.i, k: m.k, d: m.d, t: m.t, why: m.why, better: m.better, fen: Chess.fen(G.pos[m.i]), played: Chess.uci(G.ms[m.i]), playedSan: G.sans[m.i], best: m.best,
          fix: (fx.find(f => f.id === rec.id + ':' + m.i) || null) })),
        quiet };
    }, [botId, depth, tau, color]);
    console.error(`game ${g + 1}: ${r.plies} plies vs ${botId}, review ${((r.ms - r.coachMs) / 1000).toFixed(1)}s, ${r.mo.length} moments, acc ${r.acc}; coach ${(r.coachMs / r.coach.length / 1000).toFixed(2)}s a move, stopped ${r.coach.filter(c => c.hold).length} of ${r.coach.length}`);
    all.push(r);
    fs.writeFileSync(OUT, JSON.stringify({ games: all, errors }));      // after every game: a run that is cut short keeps what it has
  }
  console.error('page errors:', errors.length, errors.slice(0, 3));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
