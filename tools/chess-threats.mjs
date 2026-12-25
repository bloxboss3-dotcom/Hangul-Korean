/* The middle step of tools/chess-threats.py: run the app's own one-move look
   over candidate positions.

     node tools/chess-threats.mjs classify cand.jsonl > classified.jsonl
     node tools/chess-threats.mjs games games.jsonl          (how real games are lost, for the record)

   It loads Chess and the PLAY-CORE block straight out of index.html, the
   same way tools/check.mjs does, so what decides here is exactly what the
   app will run when a learner plays a move. */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const body = readFileSync(root + 'index.html', 'utf8');
const eng = body.match(/const Chess = \(\(\) => \{[\s\S]*?\n\}\)\(\);/);
const core = body.match(/PLAY-CORE-BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* PLAY-CORE-END \*\//);
const c = { Math, console };
vm.runInNewContext(eng[0] + core[1] + ';Object.assign(this, { Chess, seeMove, moveRisk, moveSlip, moveMiss, replayGame, threatOf });', c);
const { Chess, seeMove, moveRisk, moveSlip, moveMiss, replayGame, threatOf } = c;
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const lines = f => readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

function classify(file) {
  let seen = 0, kept = 0;
  for (const cand of lines(file)) {
    seen++;
    const pos = Chess.parse(cand.fen + ' 0 1');
    const t = threatOf(pos);
    if (!t) continue;
    // the last move has to be what made it: before it, the same blow was not there
    const before = Chess.parse(cand.fen0 + ' 0 1');
    const was = Chess.legal(before).some(x => {
      if (t.mate) { const B = Chess.make(before, x); return Chess.inCheck(B, B.turn) && Chess.legal(B).length === 0; }
      return x.to === t.m.to && before.b[x.to] !== '' && seeMove(before, x) >= 2;
    });
    if (was) continue;
    const legal = Chess.legal(pos);
    const moves = legal.map(m => { const r = moveRisk(pos, m); return { u: Chess.uci(m), sev: r ? r.sev : 0 }; });
    const risky = moves.filter(m => m.sev >= 2).length;
    if (legal.length < 8 || risky < 0.5 * legal.length || risky === legal.length) continue;
    const pre = { from: Chess.idx(cand.pre.slice(0, 2)), to: Chess.idx(cand.pre.slice(2, 4)) };
    const dist = Math.max(Math.abs((t.m.from >> 3) - (t.m.to >> 3)), Math.abs((t.m.from & 7) - (t.m.to & 7)));
    const victim = t.mate ? 'k' : pos.b[t.m.to].toLowerCase();
    // does simply moving the attacked piece away hold?
    const away = !t.mate && moves.some((m, i) => legal[i].from === t.m.to && m.sev < 2);
    kept++;
    console.log(JSON.stringify({
      id: cand.id, fen: cand.fen, pre: cand.pre, reply: cand.reply, elo: cand.elo, moves, away,
      threat: { u: Chess.uci(t.m), mate: !!t.mate, direct: t.m.from === pre.to, dist, pawn: pos.b[t.m.from].toLowerCase() === 'p', val: t.mate ? 9 : VAL[victim] }
    }));
  }
  console.error(`${seen} candidates, ${kept} with a new one-move threat that most moves walk into`);
}

/* How weaker players' games actually go: per player per game, the moves a
   one-move look would have stopped, split into "gave something away" and
   "left something untaken". */
function games(file) {
  let n = 0, give = 0, miss = 0, plies = 0, gamesWith = 0;
  for (const g of lines(file)) {
    const G = replayGame(g.moves);
    for (const color of ['w', 'b']) {
      let a = 0, b = 0;
      G.ms.forEach((m, i) => {
        if (G.pos[i].turn !== color) return;
        plies++;
        if (moveSlip(G.pos[i], m)) a++; else if (moveMiss(G.pos[i], m)) b++;
      });
      n++; give += a; miss += b; if (a) gamesWith++;
    }
  }
  console.log(JSON.stringify({ players: n, movesEach: +(plies / n).toFixed(1), gaveAwayEach: +(give / n).toFixed(2), leftUntakenEach: +(miss / n).toFixed(2), shareWithAGiveaway: +(gamesWith / n).toFixed(3) }));
}

const [cmd, file] = process.argv.slice(2);
if (cmd === 'classify') classify(file);
else if (cmd === 'games') games(file);
else console.error('usage: node tools/chess-threats.mjs classify|games <file.jsonl>');
