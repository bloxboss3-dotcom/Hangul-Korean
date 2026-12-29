/* The middle step of tools/chess-setup.py: read two-move puzzles with the
   app's own code and say how each was set up.

     node tools/chess-setup.mjs classify two.jsonl > classified.jsonl
     node tools/chess-setup.mjs stories data/chess-setups.json > stories.jsonl   (for the audit)

   It loads Chess and the PLAY-CORE block straight out of index.html, the
   same way tools/check.mjs does, so the kind decided here is the one the
   app will put into words on the phone. */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const body = readFileSync(root + 'index.html', 'utf8');
const eng = body.match(/const Chess = \(\(\) => \{[\s\S]*?\n\}\)\(\);/);
const core = body.match(/PLAY-CORE-BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* PLAY-CORE-END \*\//);
const c = { Math, console };
vm.runInNewContext(eng[0] + core[1] + ';Object.assign(this, { Chess, PLAY_VAL, setupStory, strikeWant, setupStops, setupTold, SETUP_KINDS, setupDrawable });', c);
const { Chess, PLAY_VAL, setupStory, strikeWant, setupStops, setupTold, SETUP_KINDS, setupDrawable } = c;

/* Which lesson a kind belongs to: the four things that can stand in the way. */
const GROUP = { lure: 1, chase: 1, block: 1, remove: 2, deflect: 2, clear: 3, unblock: 3, two: 4 };
const flat = st => ({
  kind: st.kind, strike: st.strike.k, by: st.strike.by, a: st.strike.a || '', b: st.strike.b || '', hit: st.strike.sq.map(Chess.name),
  piece: st.piece || '', from: st.from != null ? Chess.name(st.from) : '', sq: st.sq != null ? Chess.name(st.sq) : '', only: !!st.only, same: st.same, paid: st.paid,
  other: st.other ? { u: Chess.uci(st.other.m), mate: st.other.mate } : null, mine: st.mine ? { u: Chess.uci(st.mine.m), mate: st.mine.mate } : null,
  san: st.san
});

function classify(file) {
  let seen = 0, kept = 0; const kinds = {};
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue;
    const p = JSON.parse(l); seen++;
    const st = setupStory(Chess.parse(p.fen + ' 0 1'), p.line);
    if (!st) continue;
    kinds[st.kind || '-'] = (kinds[st.kind || '-'] || 0) + 1;
    if (!setupDrawable(st)) continue;
    kept++;
    // a capture that is neither clean nor a plain one-for-one: true, but the sentence says less, so the chooser passes those over
    const S = st.strike, vague = S.k === 'take' && !S.clean && S.see !== PLAY_VAL[S.a] - PLAY_VAL[S.by];
    console.log(JSON.stringify({ id: p.id, fen: p.fen, pre: p.pre, line: p.line, r: p.r, pop: p.pop, plays: p.plays, mate: p.mate, g: GROUP[st.kind], kind: st.kind, strike: st.strike.k, paid: st.paid, vague }));
  }
  console.error(`${seen} two-move puzzles, ${kept} with a set-up the app can draw and put into words`, JSON.stringify(kinds));
}

function stories(file) {
  const pools = JSON.parse(readFileSync(file, 'utf8')).pools;
  for (const [pool, rows] of Object.entries(pools)) for (const row of rows) {
    const f = row.split('|'), line = f[2].split(' ');
    if (line.length !== 3) continue;
    const st = setupStory(Chess.parse(f[0] + ' 0 1'), line);
    if (!st || !st.kind) continue;
    console.log(JSON.stringify(Object.assign({ pool, id: f[5], fen: f[0], line, g: f[6] ? +f[6] : 0, want: setupDrawable(st) ? strikeWant(st) : '', stops: setupStops(st), told: setupTold(st) }, flat(st))));
  }
}

const [cmd, file] = process.argv.slice(2);
if (cmd === 'classify') classify(file);
else if (cmd === 'stories') stories(file);
else console.error('usage: chess-setup.mjs classify <two.jsonl> | stories <pool.json>');
