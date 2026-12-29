/* Smoke test for a single-file app: pull the <script> out of index.html and
   make sure it actually parses, then assert the handful of invariants that,
   if broken, would leave the page blank. Cheap, no dependencies, and it runs
   in CI before anything is ever deployed. */

import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('..', import.meta.url).pathname;
const html = readFileSync(root + 'index.html', 'utf8');
const fail = [];
const ok = m => console.log('  ok   ' + m);
const bad = m => { fail.push(m); console.log('  FAIL ' + m); };

/* ---- 1. the script block parses ---- */
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
if (!scripts.length) bad('no inline <script> found in index.html');
scripts.forEach((src, i) => {
  try {
    new vm.Script(src, { filename: `index.html:script[${i}]` });
    ok(`script block ${i} parses (${src.split('\n').length} lines)`);
  } catch (e) {
    bad(`script block ${i} is not valid JavaScript — ${e.message}`);
  }
});

/* ---- 2. the data tables are well formed ---- */
const body = scripts.join('\n');
const sandbox = {
  window: { AudioContext: null, addEventListener() {}, matchMedia: () => ({ matches: false }) },
  document: { documentElement: { classList: { toggle() {}, add() {}, remove() {} } } },
  console
};
for (const name of ['KO_SOUNDS', 'KO_UNITS_A', 'KO_UNITS_B', 'KO_CONVERSATIONS', 'ES_SOUNDS', 'ES_UNITS_A', 'ES_UNITS_B', 'ES_CONVERSATIONS']) {
  const m = body.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\n\\];)`));
  if (!m) { bad(`${name} not found`); continue; }
  try {
    const val = vm.runInNewContext('(' + m[1].replace(/;$/, '') + ')', { ...sandbox });
    if (!Array.isArray(val) || !val.length) bad(`${name} is empty`);
    else ok(`${name} — ${val.length} entries`);
    sandbox[name] = val;
  } catch (e) {
    bad(`${name} does not evaluate — ${e.message}`);
  }
}

/* ---- 3. conversations reference real units and are internally consistent ----
   Runs once per course now that the app carries two. */
for (const CO of ['KO', 'ES']) {
  sandbox.HANGUL_UNITS = sandbox[CO + '_SOUNDS'];
  sandbox.UNITS_A = sandbox[CO + '_UNITS_A'];
  sandbox.UNITS_B = sandbox[CO + '_UNITS_B'];
  sandbox.CONVERSATIONS = sandbox[CO + '_CONVERSATIONS'];
  courseCheck(CO);
}
// The remaining checks (branches, recorded audio) are Korean-only.
sandbox.CONVERSATIONS = sandbox.KO_CONVERSATIONS;
sandbox.HANGUL_UNITS = sandbox.KO_SOUNDS;

function courseCheck(CO) {
if (sandbox.CONVERSATIONS && sandbox.UNITS_A && sandbox.UNITS_B) {
  const unitIds = new Set([...sandbox.UNITS_A, ...sandbox.UNITS_B].map(u => u.id));
  let lines = 0, chunkProblems = 0, missingUnits = 0;
  for (const c of sandbox.CONVERSATIONS) {
    if (!unitIds.has(c.unit)) { missingUnits++; console.log(`       ${c.id} points at unknown unit ${c.unit}`); }
    for (const l of c.lines) {
      lines++;
      if (!l.ko || !l.en || !l.rom || !l.lit) {
        chunkProblems++;
        console.log(`       ${c.id} has a line missing ko/rom/en/lit`);
        continue;
      }
      // Joined in order, the chunks must reassemble the line they belong to.
      // A chunk that does not line up renders as nothing at all, so this is
      // the one invariant the colour mapping cannot survive without.
      const flat = s => s.replace(/[\s.,!?~…'"‘’“”-]/g, '');
      const joined = (l.c || []).map(ch => ch[0]).join('');
      if (flat(joined) !== flat(l.ko)) {
        chunkProblems++;
        console.log(`       ${c.id}: chunks do not reassemble the line`);
        console.log(`         line   "${l.ko}"`);
        console.log(`         chunks "${joined}"`);
      }
    }
  }
  if (missingUnits) bad(`${missingUnits} conversation(s) point at a unit that does not exist`);
  if (chunkProblems) bad(`${chunkProblems} conversation line(s) are malformed`);
  else ok(`${CO} conversations — ${lines} lines, chunk mapping reassembles every line`);
}

/* ---- 3z. no two letters answer the same question ----
   ㅐ and ㅔ are the same sound, and so are ㅙ ㅚ ㅞ. Any exercise that asks
   "which letter is <sound>" over a set containing both has two right answers
   and marks one wrong. The app handles the known groups by asking about
   spelling instead; this catches a NEW collision arriving in the data, where
   two letters would share a sound with nothing declaring them twins. */
if (sandbox.HANGUL_UNITS) {
  const declared = new Set();
  const dm = body.match(new RegExp(`const ${CO}_SAME_SOUND = (\\[[\\s\\S]*?\\n?\\]);`));
  const groups = dm ? vm.runInNewContext('(' + dm[1].replace(/;$/, '') + ')', {}) : [];
  for (const g of groups)
    for (const a of g) for (const b of g) if (a !== b) declared.add(a + '|' + b);

  const letters = sandbox.HANGUL_UNITS.flatMap(u => u.letters || []);
  // Grouped by type: ㄴ and ㄴ(받침) are the same phoneme in different
  // positions, which the romanisation already separates ("n" vs "-n"), and
  // the exercise pools prefer same-type distractors. Two VOWELS sharing a
  // sound is the case with no way out.
  const bySound = new Map(), byRom = new Map();
  for (const l of letters) {
    const k = l.type + '\u0000' + l.sound;
    if (!bySound.has(k)) bySound.set(k, []);
    bySound.get(k).push(l.ch);
    if (!byRom.has(l.rom)) byRom.set(l.rom, []);
    byRom.get(l.rom).push(l.ch);
  }
  let undeclared = 0, romClash = 0;
  for (const [k, chs] of bySound) {
    if (chs.length < 2) continue;
    const sound = k.split('\u0000')[1];
    for (const a of chs) for (const b of chs) {
      if (a !== b && !declared.has(a + '|' + b)) {
        bad(`${a} and ${b} are both ${k.split('\u0000')[0]}s sounding "${sound}" but are not declared in SAME_SOUND`);
        undeclared++;
      }
    }
  }
  // The escape hatch for twins is romanisation, so that at least must differ.
  for (const [rom, chs] of byRom) if (chs.length > 1) { bad(`${chs.join(' and ')} share the romanisation "${rom}" — nothing can tell them apart`); romClash++; }
  if (!undeclared && !romClash)
    ok(`${CO} letters — ${letters.length} letters, every same-sound pair declared and separable by spelling`);
}
}

/* ---- 3y. no course speaks or celebrates in another course's language ----
   Every string in COURSE_LINES is either shown next to the mascot or handed
   straight to speechSynthesis, so a Korean line surviving in the Spanish or
   chess table means an es-ES voice reading Hangul — which comes out as
   silence. It happened once (the whole table used to be Korean-only), so it
   is checked rather than remembered. */
{
  const m = body.match(/const COURSE_LINES = (\{[\s\S]*?\n\});/);
  if (!m) bad('COURSE_LINES not found');
  else {
    let lines = null;
    try { lines = vm.runInNewContext('(' + m[1] + ')', {}); }
    catch (e) { bad(`COURSE_LINES does not evaluate — ${e.message}`); }
    if (lines) {
      const hangul = /[ᄀ-ᇿ㄰-㆏가-힯]/;
      const flat = o => typeof o === 'string' ? [o]
        : Array.isArray(o) ? o.flatMap(flat)
          : o && typeof o === 'object' ? Object.values(o).flatMap(flat) : [];
      let strays = 0, counted = 0;
      for (const [id, tbl] of Object.entries(lines)) {
        // Every course needs the full set — a missing key is a blank bubble.
        for (const k of ['spoken', 'mascot', 'done', 'head', 'blitz']) {
          if (!tbl[k]) { bad(`COURSE_LINES.${id} is missing "${k}"`); strays++; }
        }
        if (tbl.mascot) for (const mood of ['happy', 'wow', 'oops', 'think']) {
          if (!(tbl.mascot[mood] || []).length) { bad(`COURSE_LINES.${id}.mascot.${mood} is empty`); strays++; }
        }
        if (!(tbl.spoken || []).length) { bad(`COURSE_LINES.${id}.spoken is empty — praise would be silent`); strays++; }
        if (id === 'ko') continue;
        for (const s of flat(tbl)) {
          counted++;
          if (hangul.test(s)) { bad(`COURSE_LINES.${id} still says "${s}" — a ${id} voice cannot read that`); strays++; }
        }
      }
      if (!strays) ok(`course lines — ${Object.keys(lines).length} courses, ${counted} non-Korean strings, none carrying Hangul`);
    }
  }
}

/* ---- 3x. a course claiming portraits has one for every character ----
   `portraits: true` swaps the drawn rig for <img src="icons/chars/<id>.webp">
   with no fallback, so one missing file is a broken image in the collection
   grid and a blank egg reveal — and eggs are random, so it would not show up
   reliably in a manual pass. */
{
  const casts = [...body.matchAll(/const (KO|ES|CH)_CHARACTERS = (\[[\s\S]*?\n\]);/g)];
  const owner = { KO: 'ko', ES: 'es', CH: 'chess' };
  // Which courses actually ask for portraits, read from the registry itself.
  // Split the registry into one chunk per course rather than regexing across
  // the whole file, where "the nearest id: above" is not a safe assumption.
  const wants = new Set();
  const reg = body.match(/const COURSES = \{([\s\S]*?)\n\};/);
  if (!reg) bad('COURSES registry not found');
  else {
    const chunks = reg[1].split(/\n  (?=\w+: \{)/);
    for (const chunk of chunks) {
      const id = (chunk.match(/id: '(\w+)'/) || [])[1];
      if (id && /portraits: true/.test(chunk)) wants.add(id);
    }
    if (!wants.size) bad('no course declares portraits — the collection would show rigs everywhere');
  }
  if (!casts.length) bad('no character casts found');
  let missing = 0, seen = 0;
  for (const [, tag, src] of casts) {
    const course = owner[tag];
    if (!wants.has(course)) continue;
    let cast = null;
    try { cast = vm.runInNewContext('(' + src + ')', {}); }
    catch (e) { bad(`${tag}_CHARACTERS does not evaluate — ${e.message}`); continue; }
    for (const c of cast) {
      seen++;
      if (!existsSync(`${root}icons/chars/${c.id}.webp`)) {
        bad(`${course} declares portraits but icons/chars/${c.id}.webp is missing`);
        missing++;
      }
    }
  }
  if (!missing && seen) ok(`portraits — ${seen} characters across ${wants.size} course(s), every one has an image`);
}

/* ---- 3a. branch points sit on your lines, and nobody repeats themselves ----
   A branch inserts the chosen option's reply and then resumes the script, so
   a reply that says what the next scripted line is about to say makes the
   other speaker say it twice. That reads as a bug and is easy to reintroduce
   while editing dialogue, so it is checked rather than remembered. */
{
  const m = body.match(/const KO_BRANCHES = (\{[\s\S]*?\n\});/);
  if (!m) bad('BRANCHES not found');
  else if (sandbox.CONVERSATIONS) {
    let branches = null;
    try { branches = vm.runInNewContext('(' + m[1] + ')', { ...sandbox }); }
    catch (e) { bad(`BRANCHES does not evaluate — ${e.message}`); }
    if (branches) {
      const byId = Object.fromEntries(sandbox.CONVERSATIONS.map(c => [c.id, c]));
      let points = 0, options = 0, problems = 0;
      for (const [id, list] of Object.entries(branches)) {
        const c = byId[id];
        if (!c) { bad(`BRANCHES.${id} has no conversation`); problems++; continue; }
        for (const b of list) {
          points++;
          const line = c.lines[b.at];
          if (!line) { bad(`${id}@${b.at} is past the end`); problems++; continue; }
          if (line.w !== c.you) { bad(`${id}@${b.at} is not your line`); problems++; }
          if (!b.why) { bad(`${id}@${b.at} has no prompt`); problems++; }
          if (!Array.isArray(b.options) || b.options.length < 2) { bad(`${id}@${b.at} needs at least two options`); problems++; continue; }
          const seen = new Set();
          const next = c.lines[b.at + 1];
          for (const [i, o] of b.options.entries()) {
            options++;
            if (!o.ko || !o.rom || !o.en) { bad(`${id}@${b.at}[${i}] is missing a field`); problems++; }
            if (!o.reply || !o.reply.ko || !o.reply.rom || !o.reply.en) { bad(`${id}@${b.at}[${i}] is missing its reply`); problems++; }
            if (seen.has(o.ko)) { bad(`${id}@${b.at}[${i}] repeats another option`); problems++; }
            seen.add(o.ko);
            // the reply must not pre-empt the scripted line that follows it
            if (next && o.reply) {
              const r = o.reply.ko.replace(/[^가-힣]/g, ''), n = next.ko.replace(/[^가-힣]/g, '');
              let shared = '';
              for (let a = 0; a < r.length; a++) {
                for (let len = 4; a + len <= r.length; len++) {
                  const s = r.slice(a, a + len);
                  if (n.includes(s) && s.length > shared.length) shared = s;
                }
              }
              if (shared) { bad(`${id}@${b.at}[${i}] reply repeats "${shared}" from the next line`); problems++; }
            }
          }
        }
      }
      if (!problems) ok(`branches — ${points} points, ${options} options, none pre-empting the script`);
    }
  }
}

/* ---- 3c. the build tiles can say what they sound like ----
   A build card prints the romanisation under each tile by lining the
   hand-written romanisation of a sentence up with its words, so every
   grammar example has to romanise word for word. The jamo romaniser is only
   the fallback for a tile the lookup misses, and it is checked here too. */
{
  let examples = 0, misaligned = 0;
  for (const name of ['KO_UNITS_A', 'KO_UNITS_B']) {
    const m = body.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\n\\];)`));
    if (!m) continue;
    let units;
    try { units = vm.runInNewContext('(' + m[1].replace(/;$/, '') + ')', { ...sandbox }); } catch (e) { continue; }
    for (const u of units) for (const g of (u.grammar || [])) for (const e of (g.examples || [])) {
      examples++;
      const ko = e.ko.replace(/[.!?]$/, '').split(/\s+/), rom = String(e.rom || '').replace(/[.!?]$/, '').split(/\s+/);
      if (ko.length !== rom.length) { bad(`${g.id}: "${e.ko}" has ${ko.length} words but its romanisation has ${rom.length}`); misaligned++; }
    }
  }
  if (!misaligned) ok(`build tiles — ${examples} grammar examples romanise word for word`);

  const pieces = ['CHO', 'JUNG', 'JONG', 'CHO_ROM', 'JUNG_ROM', 'JONG_ROM', 'JONG_LIAISON']
    .map(n => body.match(new RegExp(`const ${n} = [^\\n]*\\n`)));
  const fn = body.match(/function romanizeHangul\([\s\S]*?\n\}\n/);
  if (pieces.some(x => !x) || !fn) bad('romanizeHangul or its tables not found');
  else {
    const ctx = {};
    vm.runInNewContext(pieces.map(x => x[0]).join('') + fn[0] + ';this.romanizeHangul = romanizeHangul;', ctx);
    const cases = { '한국': 'han-guk', '사람이에요': 'sa-ra-mi-e-yo', '몰라요': 'mol-la-yo', '학생이에요': 'hak-saeng-i-e-yo',
      '좋아요': 'jo-a-yo', '재미있어요': 'jae-mi-i-sseo-yo', '어느': 'eo-neu', '뭐예요?': 'mwo-ye-yo?' };
    const wrong = Object.entries(cases).filter(([k, v]) => ctx.romanizeHangul(k) !== v);
    if (wrong.length) wrong.forEach(([k, v]) => bad(`romanizeHangul("${k}") gave "${ctx.romanizeHangul(k)}", wanted "${v}"`));
    else ok(`romaniser — ${Object.keys(cases).length} words, liaison and ㄹㄹ handled`);
  }
}

/* ---- 3d. a take is measured from first sound to last ----
   The speaking card times and draws only the speech inside a recording.
   If the trim is wrong, the pace line and the waveform are both wrong. */
{
  const fn = body.match(/function speechSpan\([\s\S]*?\n\}\n/);
  if (!fn) bad('speechSpan not found');
  else {
    const ctx = {};
    vm.runInNewContext(fn[0] + ';this.f = speechSpan;', ctx);
    const quiet = ctx.f(new Array(120).fill(0.003));
    const take = ctx.f([].concat(new Array(40).fill(0.004), new Array(50).fill(0.2), new Array(60).fill(0.004)));
    if (quiet.voiced) bad('speechSpan found speech in silence');
    else if (!take.voiced || take.from < 36 || take.from > 40 || take.to < 90 || take.to > 94) bad(`speechSpan trimmed to ${take.from}..${take.to}, wanted about 38..93`);
    else ok('speaking — a take is trimmed to the speech inside it, and silence is not speech');
  }
}

/* ---- 3e. a phrase is cut into the blocks it is said in ----
   The writing card builds its tiles from these. 말해 must stay whole, a
   long word must give up its ending, and the top level must be one block. */
{
  const consts = ['KO_ENDINGS', 'KO_PARTICLES'].map(n => body.match(new RegExp(`const ${n} = \\[[\\s\\S]*?\\];`)));
  const fn = body.match(/function chunkKo\([\s\S]*?\n\}\n/);
  if (consts.some(x => !x) || !fn) bad('chunkKo or its ending tables not found');
  else {
    const ctx = {};
    vm.runInNewContext(consts.map(x => x[0]).join('\n') + '\n' + fn[0] + ';this.f = chunkKo;', ctx);
    const want = [
      ['죄송합니다', 0, '죄송|합니다'], ['안녕하세요', 0, '안녕|하세요'], ['다시 말해 주세요.', 0, '다시|말해|주세요'],
      ['한국어로 뭐예요?', 0, '한국어|로|뭐예요'], ['한국어로 뭐예요?', 1, '한국어로|뭐예요'],
      ['다시 말해 주세요.', 2, '다시 말해|주세요'], ['다시 말해 주세요.', 3, '다시 말해 주세요'], ['이름', 0, '이름']
    ];
    const wrong = want.filter(([a, l, w]) => ctx.f(a, l).join('|') !== w);
    if (wrong.length) wrong.forEach(([a, l, w]) => bad(`chunkKo("${a}", ${l}) gave "${ctx.f(a, l).join('|')}", wanted "${w}"`));
    else ok(`chunks — ${want.length} phrases cut into stems, endings and words, growing to one block`);
  }
}

/* ---- 3b. recorded audio, if any, matches the conversations ---- */
if (existsSync(root + 'audio/manifest.json') && sandbox.KO_CONVERSATIONS) {
  const man = JSON.parse(readFileSync(root + 'audio/manifest.json', 'utf8'));
  if (man.lines.length && man.course !== 'ko') bad('audio/manifest.json does not say which course its clips belong to');
  const valid = new Set();
  for (const c of sandbox.KO_CONVERSATIONS) {
    c.lines.forEach((_, i) => valid.add(`${c.id}-${String(i).padStart(2, '0')}`));
  }
  // A clip naming a line that does not exist means the dialogue was edited
  // after recording, and that clip would now play against the wrong text.
  const orphans = man.lines.filter(id => !valid.has(id));
  const missingFiles = man.lines.filter(id => !existsSync(`${root}audio/lines/${id}.mp3`));
  if (orphans.length) bad(`manifest lists ${orphans.length} clip(s) with no matching line: ${orphans.slice(0, 5).join(', ')}`);
  else if (missingFiles.length) bad(`manifest lists ${missingFiles.length} clip(s) whose file is missing: ${missingFiles.slice(0, 5).join(', ')}`);
  else ok(`recorded audio — ${man.lines.length}/${valid.size} lines, every clip maps to a real line`);

  for (const id of man.complete || []) {
    const c = sandbox.KO_CONVERSATIONS.find(x => x.id === id);
    const all = c && c.lines.every((_, i) => man.lines.includes(`${id}-${String(i).padStart(2, '0')}`));
    if (!all) bad(`${id} is marked complete but is missing clips`);
  }
}

/* ---- taps reach their handlers ----
   Clicks are routed by one closest() selector listing every data-* attribute
   a tap can carry. A new button whose attribute is missing from that list
   renders fine and does nothing on tap — the matching-pairs round shipped
   that way. Every t.dataset.x the click handler reads must be in it. */
{
  const h = body.indexOf("document.addEventListener('click'");
  const sel = h === -1 ? null : body.slice(h).match(/const t = e\.target\.closest\('([^']+)'\)/);
  if (!sel) bad('click router selector not found');
  else {
    const listed = new Set([...sel[1].matchAll(/\[data-([a-z-]+)\]/g)].map(m => m[1]));
    const end = body.indexOf('\n});', h);
    // A routing key is one the handler branches on; extras such as
    // data-kind riding along on a data-act button are not.
    const used = new Set([...body.slice(h, end).matchAll(/if \(t\.dataset\.([a-zA-Z]+)(?:\)| != null\))/g)]
      .map(m => m[1].replace(/[A-Z]/g, c => '-' + c.toLowerCase())));
    const missing = [...used].filter(a => !listed.has(a));
    if (missing.length) bad(`click handler reads data-${missing.join(', data-')} but the router's closest() selector does not list it, so those taps do nothing`);
    else ok(`every tap target the click handler reads (${used.size}) is routed`);
  }
}

/* ---- the chess puzzles replay through the app's own rules ----
   The board trusts two things: the legal-move code and the puzzle table.
   Every puzzle is replayed here move by move with that code. A move that
   is not legal, a line that claims mate and is not, an alternative that
   cannot be played — any of them would be a puzzle that cannot be solved
   on a phone, so any of them fails the build. */
{
  const eng = body.match(/const Chess = \(\(\) => \{[\s\S]*?\n\}\)\(\);/);
  const tbl = body.match(/const CH_PUZZLES = \{[\s\S]*?\n\};/);
  const chUnits = ['CH_UNITS_A', 'CH_UNITS_B'].map(n => body.match(new RegExp(`const ${n} = (\\[[\\s\\S]*?\\n\\];)`)));
  if (!eng || !tbl || chUnits.some(x => !x)) bad('chess rules, puzzle table or chess units not found');
  else {
    const ctx = {};
    vm.runInNewContext(eng[0] + tbl[0] + ';this.Chess = Chess; this.CH_PUZZLES = CH_PUZZLES;'
      + `this.CH = (${chUnits[0][1].replace(/;$/, '')}).concat(${chUnits[1][1].replace(/;$/, '')});`, ctx);
    const { Chess, CH_PUZZLES, CH } = ctx;
    const concepts = new Set(CH.flatMap(u => u.grammar.map(g => g.id)));
    let n = 0, problems = 0;
    const flunk = m => { problems++; bad(m); };
    for (const [gid, list] of Object.entries(CH_PUZZLES)) {
      if (!concepts.has(gid)) flunk(`puzzles for "${gid}", which is not a chess concept`);
      list.forEach((z, i) => {
        const tag = `${gid} #${i + 1}`;
        n++;
        let pos = Chess.parse(z.fen);
        if (z.moves.length % 2 !== 1) flunk(`${tag}: a line must end on your move`);
        if (z.say.length !== (z.moves.length + 1) / 2) flunk(`${tag}: one coach line per move of yours`);
        if (z.san.length !== z.moves.length) flunk(`${tag}: notation and moves differ in length`);
        if (z.alt && z.moves.length > 1) flunk(`${tag}: alternatives are only for one-move puzzles`);
        (z.alt || []).forEach(a => { if (!Chess.find(pos, a)) flunk(`${tag}: alternative ${a} is not legal`); });
        for (let k = 0; k < z.moves.length; k++) {
          ((z.soft || {})[k] || []).forEach(a => { if (!Chess.find(pos, a)) flunk(`${tag}: soft move ${a} is not legal at move ${k}`); });
          const m = Chess.find(pos, z.moves[k]);
          if (!m) { flunk(`${tag}: ${z.san[k]} (${z.moves[k]}) is not legal`); return; }
          pos = Chess.make(pos, m);
        }
        if (!!z.mate !== Chess.isMate(pos)) flunk(`${tag}: ${z.mate ? 'says mate but is not' : 'ends in mate but is not marked'}`);
      });
    }
    if (!problems) ok(`${n} chess puzzles replay legally through the app's rules`);

    /* The pools: nine thousand positions from the Lichess database, in a
       file the app fetches. Each idea that names a pool must find it there,
       each row must replay legally, end in mate exactly when it says so, and
       sit in rating order, since lessons are cut from a pool by position. */
    const poolTbl = body.match(/const CH_POOL = \{[\s\S]*?\n\};/);
    if (!existsSync(root + 'data/chess-puzzles.json') || !poolTbl) bad('data/chess-puzzles.json or CH_POOL is missing');
    else {
      const db = JSON.parse(readFileSync(root + 'data/chess-puzzles.json', 'utf8')).pools;
      // the threat positions are a second file with three more fields a row (checked further down)
      if (existsSync(root + 'data/chess-threats.json')) Object.assign(db, JSON.parse(readFileSync(root + 'data/chess-threats.json', 'utf8')).pools);
      else bad('data/chess-threats.json is missing');
      // and the setup positions a third, with one more field: which of the four lessons a row belongs to
      if (existsSync(root + 'data/chess-setups.json')) Object.assign(db, JSON.parse(readFileSync(root + 'data/chess-setups.json', 'utf8')).pools);
      else bad('data/chess-setups.json is missing');
      const pctx = {};
      vm.runInNewContext(poolTbl[0] + ';this.CH_POOL = CH_POOL;', pctx);
      let rows = 0, wrong = 0;
      const flunk2 = m => { if (wrong++ < 12) bad(m); };
      for (const [gid, [key]] of Object.entries(pctx.CH_POOL)) {
        if (!concepts.has(gid)) flunk2(`pool mapped to "${gid}", which is not a chess concept`);
        if (!db[key] || db[key].length < 40) { flunk2(`pool "${key}" for ${gid} is missing or too small to cut into lessons`); continue; }
        let last = 0;
        db[key].forEach((row, i) => {
          const f = row.split('|'); rows++;
          if (f.length !== (key === 'threat' ? 9 : key === 'setup' ? 7 : 6)) return flunk2(`${key} row ${i}: malformed`);
          if (+f[3] < last) flunk2(`${key} row ${i}: not in rating order`);
          last = +f[3];
          let pos = Chess.parse(f[0] + ' 0 1');
          const line = f[2].split(' ');
          if (line.length % 2 !== 1) flunk2(`${key} ${f[5]}: a line must end on your move`);
          for (const u of line) {
            const m = Chess.find(pos, u);
            if (!m) return flunk2(`${key} ${f[5]}: ${u} is not legal`);
            pos = Chess.make(pos, m);
          }
          if (Chess.isMate(pos) !== (f[4] === '1')) flunk2(`${key} ${f[5]}: mate flag is wrong`);
        });
      }
      if (!wrong) ok(`${rows} pool positions for ${Object.keys(pctx.CH_POOL).length} ideas replay legally`);
    }
  }
}

/* ---- 4. the PWA plumbing is present ---- */
for (const f of ['manifest.webmanifest', 'sw.js', 'offline.html', 'icons/icon-192.png', 'icons/icon-512.png']) {
  if (existsSync(root + f)) ok(f + ' present');
  else bad(f + ' is missing');
}
if (/rel="manifest"/.test(html)) ok('index.html links the manifest');
else bad('index.html does not link the manifest');
if (/serviceWorker/.test(html)) ok('index.html registers a service worker');
else bad('index.html never registers the service worker');

/* ---- 9. a game against the engine ----
   The engine is shipped and deployed; the bots are a ladder; the pure
   rules the review runs on say what they should about a game whose
   answer is known. No engine is run here: its readings are written in by
   hand, so this is quick and cannot flake. */
{
  for (const f of ['engine/stockfish-19-lite-single.js', 'engine/stockfish-19-lite-single.wasm', 'engine/COPYING.txt']) {
    if (!existsSync(root + f)) bad(`${f} is missing: the Play tab cannot start a game without the engine, and the licence must ship with it`);
  }
  const wf = readFileSync(root + '.github/workflows/pages.yml', 'utf8');
  if (!/cp -r engine _site\/engine/.test(wf)) bad('the deploy workflow does not copy engine/, so the live site would have no engine');
  const engName = (body.match(/const SRC = '\.\/(engine\/[^']+)'/) || [])[1];
  if (!engName || !existsSync(root + engName)) bad(`the app loads ${engName || 'no engine file'}, which does not exist`);
  const eng = body.match(/const Chess = \(\(\) => \{[\s\S]*?\n\}\)\(\);/);
  const core = body.match(/PLAY-CORE-BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* PLAY-CORE-END \*\//);
  const poolTbl = body.match(/const CH_POOL = \{[\s\S]*?\n\};/);
  if (!eng || !core || !poolTbl) bad('the play code (Chess, the PLAY-CORE block or CH_POOL) was not found');
  else {
    const c = { Math, console };
    try {
      vm.runInNewContext(eng[0] + core[1] + poolTbl[0] + ';Object.assign(this, { Chess, BOTS, botPick, botFor, playRate, rankOf, RANKS, PLAY_TAGS, replayGame, gameOver, judgeGame, explainMove, seeMove, moveMotifs, motifWords, secondLook, fixFrom, moveRisk, moveSlip, moveMiss, moveCheck, gameSlips, slipWords, threatOf, strikeOf, threatsBy, setupStory, strikeWant, setupStops, setupTold, SETUP_KINDS, setupDrawable, boardFacts, blowsBy, holdsUp, moveAims, aimsText, coachNote, CH_POOL });', c);
      const before = fail.length, t = (cond, msg) => { if (!cond) bad('play: ' + msg); };
      // the ladder
      t(c.BOTS.length >= 6, 'fewer than six bots');
      t(new Set(c.BOTS.map(b => b.id)).size === c.BOTS.length, 'two bots share an id');
      c.BOTS.forEach((b, i) => {
        t(b.depth >= 1 && b.width >= 1 && b.tau >= 0 && 'pnbrqk'.includes(b.face) && b.name && b.line, `bot ${b.id} is malformed`);
        if (i) t(b.r > c.BOTS[i - 1].r, `bot ${b.id} is not rated above ${c.BOTS[i - 1].id}: the ladder must climb`);
      });
      t(c.botFor(c.BOTS[0].r - 300).id === c.BOTS[0].id && c.botFor(9999).id === c.BOTS[c.BOTS.length - 1].id, 'botFor does not clamp to the ends of the ladder');
      // a bot picks only from what it was given, and leans to the best
      const lines = [{ move: 'a', cp: 60 }, { move: 'b', cp: 0 }, { move: 'c', cp: -700 }];
      const counts = { a: 0, b: 0, c: 0 };
      let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 4000; i++) counts[c.botPick(lines, { tau: 150 }, rnd, 20)]++;
      t(counts.a > counts.b && counts.b > counts.c && counts.c > 0, 'a loose bot should prefer better moves and still sometimes blunder: ' + JSON.stringify(counts));
      t(c.botPick(lines, { tau: 0 }, rnd, 20) === 'a', 'a bot with no looseness must play its best move');
      t(c.botPick([{ move: 'm', mate: 1 }, { move: 'x', cp: 900 }], { tau: 16 }, rnd, 40) === 'm', 'a steady bot must take a mate in one');
      // rating and rank
      t(c.playRate(600, 600, 1, 0) > 600 && c.playRate(600, 600, 0, 0) < 600 && Math.abs(c.playRate(600, 600, 0.5, 0) - 600) < 1e-9, 'Elo moves the wrong way');
      t(c.playRate(100, 2000, 0, 0) >= 100, 'rating fell through the floor');
      let lastTier = -1, lastName = '';
      for (let r = 100; r <= 2600; r += 7) {
        const k = c.rankOf(r);
        t(k.tier >= lastTier && k.pct >= 0 && k.pct <= 100 && !!k.name, `rankOf(${r}) is broken`);
        lastTier = k.tier; lastName = k.name;
      }
      t(lastName === c.RANKS[c.RANKS.length - 1].name, 'the top rating does not reach the top rank');
      // every theme the review can name trains a lesson that exists
      for (const [tag, v] of Object.entries(c.PLAY_TAGS)) v.ideas.forEach(g => t(!!c.CH_POOL[g], `review theme "${tag}" points at ${g}, which has no pool of positions`));

      /* The threat positions. What the app tells a learner about one is
         worked out on the phone by the one-move look, so the file and that
         look have to agree on every row: the threat is there, every move
         the file does not accept is one the look can name a loss for, and
         the accepted moves are legal. */
      const thr = pos => c.threatOf(c.Chess.parse(pos));
      t(thr('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 0 1') === null, 'a pawn that can be taken is not a two-point threat');
      { const m8 = thr('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 1');
        t(m8 && m8.mate && c.Chess.uci(m8.m) === 'h5f7', 'the threat of scholar\'s mate is seen as mate'); }
      { const b4 = thr('rnbqk2r/pppp1ppp/5n2/4p3/1b2P3/P1N5/1PPP1PPP/R1BQKBNR b KQkq - 0 1');
        t(b4 && !b4.mate && b4.san === 'axb4' && b4.see === 3, 'a bishop attacked by a pawn is a threat, and it is named'); }
      { // two things hang after the move: asked about one of them, the look names that one
        const P = c.Chess.parse('r3k3/b7/8/8/8/4Bn2/5K2/8 b q - 0 1'), mv = c.Chess.find(P, 'a8b8'), kxf3 = { from: c.Chess.idx('f2'), to: c.Chess.idx('f3') };
        t(c.moveRisk(P, mv).reply === 'Bxa7' && c.moveRisk(P, mv, kxf3).reply === 'Kxf3', 'a threat position names its own threat when the move walks into that one'); }
      t(thr('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') === null, 'the starting position has no threat in it');
      if (existsSync(root + 'data/chess-threats.json')) {
        const rows = JSON.parse(readFileSync(root + 'data/chess-threats.json', 'utf8')).pools.threat || [];
        let wrongT = 0;
        const flunkT = m => { if (wrongT++ < 10) bad('threat positions: ' + m); };
        const ids = new Set();
        t(rows.length >= 300, `only ${rows.length} threat positions: too few for five lessons and the mixed runs`);
        rows.forEach(row => {
          const f = row.split('|'), id = f[5];
          if (ids.has(id)) flunkT(`${id} appears twice`); ids.add(id);
          const pos = c.Chess.parse(f[0] + ' 0 1'), them = pos.turn === 'w' ? 'b' : 'w';
          if (c.Chess.inCheck(pos, pos.turn)) return flunkT(`${id}: the side to move is in check`);
          const to = c.Chess.idx(f[1].slice(2, 4)), from = c.Chess.idx(f[1].slice(0, 2));
          if (pos.b[to] === '' || c.Chess.side(pos.b[to]) !== them || pos.b[from] !== '') return flunkT(`${id}: ${f[1]} cannot have been the last move`);
          const th = c.threatOf(pos);
          if (!th) return flunkT(`${id}: the one-move look finds no threat here`);
          if (c.Chess.uci(th.m) !== f[8]) flunkT(`${id}: the threat on file is ${f[8]}, the app sees ${c.Chess.uci(th.m)}`);
          const safe = [f[2]].concat(f[6] ? f[6].split(' ') : []), soft = f[7] ? f[7].split(' ') : [], known = new Set(safe.concat(soft));
          if (known.size !== safe.length + soft.length) flunkT(`${id}: a move is listed twice`);
          const legal = c.Chess.legal(pos), all = new Set(legal.map(m => c.Chess.uci(m)));
          for (const u of known) if (!all.has(u)) flunkT(`${id}: ${u} is not legal`);
          let losses = 0;
          for (const m of legal) {
            if (known.has(c.Chess.uci(m))) continue;
            losses++;
            const r = c.moveRisk(pos, m);
            if (!r || r.sev < 2) flunkT(`${id}: ${c.Chess.uci(m)} is counted wrong, but the one-move look cannot say what it loses`);
          }
          if (losses < legal.length / 2) flunkT(`${id}: fewer than half the moves walk into the threat`);
        });
        if (!wrongT) ok(`${rows.length} threat positions agree with the app's one-move look, move for move`);
      }
      /* How a play was set up. The sentences are facts about squares, so
         a handful are pinned here word for word, with the cases where the
         reader must say nothing; then every position in the setup file is
         read again and has to come out as the lesson it was filed under. */
      const story = (fen, line) => c.setupStory(c.Chess.parse(fen + ' 0 1'), line.split(' '));
      const told = (fen, line) => { const st = story(fen, line); return st && st.kind ? [st.kind, c.SETUP_KINDS.includes(st.kind) ? `You want ${c.strikeWant(st)}. ${c.setupStops(st)}` : '', c.setupTold(st)].join(' | ') : ''; };
t(told('3r4/5pk1/5p2/1p1Nq2p/1P3Q2/7P/6PK/3R4 b - -', 'e5f4 d5f4 d8d1') === 'unblock | You want to win the rook on d1. Their knight on d5 is in the way. | Qxf4+ pulled the knight off the d-file. Then Rxd1 takes the rook.', 'an unblock is read and told');
      t(told('8/p2r2pn/4Np1p/1k3P2/N2R2nP/P7/1PP5/1K6 b - -', 'd7d4 e6d4 b5a4') === 'remove | You want to win the knight on a4. a4 is guarded only by the rook on d4. | Rxd4 took the rook that guarded a4. Then Kxa4 takes the knight.', 'a remove is read and told');
      t(told('8/2r4p/3k2p1/4R1P1/2PK4/6P1/8/8 b - -', 'c7c4 d4c4 d6e5') === 'deflect | You want to win the rook on e5. e5 is guarded only by the king on d4. | Rxc4+ dragged the king away from guarding e5. Then Kxe5 takes the rook.', 'a deflect is read and told');
      t(told('6k1/5pP1/p3q2p/8/1p2B1RP/2p3PK/8/8 w - -', 'e4h7 g8h7 g7g8q') === 'lure | You want checkmate by making a queen on g8. The king has to be on h7 first. | Bh7+ pulled the king onto h7. Then g8=Q# is checkmate.', 'a lure is read and told');
      t(told('r3k2r/pp4pp/2pb1q2/7b/4p3/1P4PP/P1PNPP2/R2Q1RK1 w kq -', 'd2e4 f6e5 e4d6') === 'two | You want to win the bishop on d6. A single threat can be answered. Find the move that makes a second one as well. | After Nxe4 there were two threats: the queen on f6 and the bishop on d6. Qe5 answered the first. Then Nxd6+ takes the bishop for nothing.', 'a two is read and told');
      t(told('8/4r3/4nk2/4R1p1/6P1/8/6K1/4R3 b - -', 'e6f4 g2f3 e7e5') === 'clear | You want to win the rook on e5. Your own knight on e6 is in the way. | Nf4+ moved your knight out of the way. Then Rxe5 takes the rook for nothing.', 'a clear is read and told');
      t(told('8/8/4k3/5R2/3PK3/8/8/r7 b - -', 'a1e1 e4f4 e1f1') === 'chase | You want to skewer the king and the rook. The king has to be on f4 first. | Re1+ drove the king to f4. Then Rf1+ skewers the king and the rook.', 'a chase is read and told');
      t(told('2r5/pq3pk1/1p4p1/3R3p/4pQ2/1P2P3/PR3PPP/6K1 b - -', 'c8c1 d5d1 c1d1') === 'block | You want checkmate with the rook on d1. The rook has to be on d1 first. | Rc1+ made the rook block on d1. Then Rxd1# is checkmate.', 'a block is read and told');
      t(told('5rk1/1p3ppp/pq1Q1b2/8/8/1P3N2/P4PPP/3R2K1 b - -', 'f8d8 d6d8 f6d8') === '', 'nothing is said where no rule fits');
      t(told('r2qr1k1/b1p2ppp/p5n1/P1p1p3/4P1n1/B2P2Pb/3NBP1P/RN1QR1K1 w - -', 'e2g4 h3g4 d1g4') === '', 'nothing is said where no rule fits');
      t(told('6k1/5p1p/4p3/4q3/3n4/2Q3P1/PP1N1P1P/6K1 b - -', 'd4e2 g1f1 e2c3') === 'direct |  | Ne2+ forks the king and the queen. After Kf1, Nxc3 takes the queen.', 'a direct is told, and is not a lesson');
      t(told('7r/4kpRp/2p2p1P/p1P1n3/Pp6/1B6/5PP1/6K1 w - -', 'f2f4 e5d7 g7f7') === 'push |  | f4 attacked the knight, and it went to d7. Then Rxf7+ skewers the king and the knight.', 'a push is told, and is not a lesson');
      t(told('r4rk1/6p1/1p1p1n1p/pPpPp2R/Pn2PqP1/1Q3P2/1P1R4/2KB1N2 w - -', 'h5f5 f6d7 f5f4') === 'trap |  | Rf5 attacked the queen, and every square it could go to loses it. Then Rxf4 wins the queen for a rook.', 'a trap is told, and is not a lesson');
      /* What a move is for (moveAims): the reason the coach gives for
         the better move, and for a good one of yours. One position for
         each thing it can say, small enough to check by looking. */
      const aim = (fen, u, pv, ply, theirs) => { const q = c.Chess.parse(fen), m = c.Chess.find(q, u), tx = c.aimsText(c.moveAims(q, m, pv ? pv.split(' ') : null, ply), theirs); return tx.says || tx.ing; };
      const SCH = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 1', SCB = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 1';
      const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      [
        [SCH, 'd1h5', 'threatens checkmate (Qxf7#)', 'a threat of mate'],
        ['r3k3/8/8/8/8/8/8/4KB2 w - - 0 1', 'f1g2', 'threatens the rook on a8 (Bxa8)', 'a threat to a piece, said once though two moves aim at it'],
        ['r3k3/8/8/8/8/2N5/8/4K3 w - - 0 1', 'c3b5', 'threatens Nc7+, forking the king and the rook', 'a threat of a fork'],
        ['2k4r/8/8/8/1b6/8/8/3Q2K1 w - - 0 1', 'd1d4', 'threatens two things at once: the rook on h8 (Qxh8+) and the bishop on b4 (Qxb4)', 'two threats at two pieces'],
        ['1r4k1/5ppp/8/8/8/8/4R3/4R1K1 w - - 0 1', 'e2e8', 'leaves them one move, Rxe8, and then Rxe8# is checkmate', 'one legal reply, then a blow'],
        ['r3k3/8/8/8/R7/8/8/6K1 b - - 0 1', 'a8b8', 'moves your rook out of danger', 'a threatened piece moved away'],
        ['r3k3/8/8/2n5/R7/8/8/6K1 b - - 0 1', 'c5a4', 'takes the piece that was attacking your rook', 'the attacker taken'],
        ['r7/2k5/8/8/R7/8/8/6K1 b - - 0 1', 'c7b7', 'answers the threat to your rook on a8 (Rxa8)', 'a threatened piece guarded'],
        // a capture is a threat only if taking it does not cost as much somewhere else: here Kxh8 would leave the rook on g6 to the queen
        ['5k1R/r7/4Q1r1/1p6/n3PP2/3P2P1/5R2/4BK2 b - - 0 1', 'f8g7', '', 'a capture that loses as much elsewhere left unsaid'],
        ['4k3/2p1n1r1/pP4pb/P1r3B1/4p2P/1nP2pR1/5P2/2R1K3 w - - 0 1', 'c1b1', 'moves your rook out of danger and threatens the knight on b3 (Rxb3)', 'a piece moved away with a threat'],
        // from test games: a queen check that "skewers the king and the queen" (queen for queen) or "the king and the rook" (a guarded rook) wins neither, so it is not given as a threat
        ['2r4r/1p1qk3/3pp3/P1P2p1p/4P2P/1b3PNB/4Q1K1/6NR w - - 0 1', 'e2b2', 'threatens the bishop on b3 (Qxb3)', 'a skewer that wins nothing left unsaid'],
        ['3r3r/1p1q4/3ppkp1/P4P1p/2P1P2P/1b2QPNB/6K1/6NR w - - 0 1', 'f5e6', 'threatens the queen on d7 (exd7)', 'a skewer that wins nothing left unsaid'],
        // and a knight fork of queen and rook that is answered by Nf6, hitting the queen that guards the knight, wins nothing either (Stockfish: Nf7 Nf6 Nxd8 Nxh5)
        ['rnbqkbnr/1p1p3p/2p1p3/p3Npp1/2P5/N3P3/PP1P1PPP/R1BQKB1R w KQkq a6 0 1', 'd1h5', '', 'a fork that a counter-attack answers left unsaid'],
        // answering a check: an attack that was there all along is not a threat this move makes (the bishop on c3 already looked at g7; the pawn on a2 already attacked b3)
        ['r1bq1kn1/pp3pr1/n5pp/2p5/2P4b/PPB5/3N1K1P/RN1Q1B1R w - - 0 1', 'f2g1', '', 'an old attack not called a new threat when the move answers a check'],
        ['r3kb1r/1p2q1pp/pn5n/2p2p2/5pPP/1bPP3R/PP1N1P2/R1B1KB2 w Qkq - 0 1', 'f1e2', '', 'an old attack not called a new threat when the move answers a check'],
        // but a king that steps out of check next to a loose piece does threaten it
        ['rn2nrk1/1p2q3/2p1b2N/2b1p2P/p1B1p3/3PP1P1/PPPB1Q2/1R2KR2 b - - 0 1', 'g8g7', 'threatens the knight on h6 (Kxh6)', 'a threat made by the piece that answered the check'],
        [SCB, 'g7g6', 'stops the checkmate (Qxf7#) and threatens the queen on h5 (gxh5)', 'a mate stopped with a threat'],
        [SCB, 'd8e7', 'stops the checkmate (Qxf7#)', 'a mate stopped'],
        [START, 'e2e4', 'putting a pawn in the centre', 'a centre pawn', 0],
        [START, 'g1f3', 'bringing a piece out', 'a piece brought out', 0],
        [START, 'e2e3', 'letting your bishop on f1 out', 'a bishop let out', 0],
        [START, 'c2c4', '', 'a move with nothing to say about it', 0],
        [START, 'a2a3', '', 'a move with nothing to say about it', 0],
        ['r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 1', 'e1g1', 'castling', 'castling', 6],
        ['8/pppp1pkp/6p1/8/8/8/PPPP1PPP/3R2K1 w - - 0 1', 'd1e1', 'putting a rook on the open e-file', 'a rook on an open file']
      ].forEach(([fen, u, wantS, what, ply]) => { const got = aim(fen, u, null, ply); t(got === wantS, `what a move is for, ${what}: ${u} said "${got}"`); });
      // the engine's next two plies, read as a set-up and always said as an "if"
      [
        ['8/8/4k3/5R2/3PK3/8/8/r7 b - - 0 1', 'a1e1 e4f4 e1f1', 'drives the king toward f4: if Kf4, Rf1+ skewers the king and the rook'],
        ['8/2r4p/3k2p1/4R1P1/2PK4/6P1/8/8 b - - 0 1', 'c7c4 d4c4 d6e5', 'drags the king away from guarding e5: if Kxc4, Kxe5 takes the rook'],
        ['3r4/5pk1/5p2/1p1Nq2p/1P3Q2/7P/6PK/3R4 b - - 0 1', 'e5f4 d5f4 d8d1', 'pulls the knight off the d-file: if Nxf4, Rxd1 takes the rook'],
        ['8/4r3/4nk2/4R1p1/6P1/8/6K1/4R3 b - - 0 1', 'e6f4 g2f3 e7e5', 'moves your knight out of the way: if Kf3, Rxe5 takes the rook for nothing'],
        // where the first move already makes a threat, or leaves one reply, that is what is said: it does not depend on their answer
        ['8/p2r2pn/4Np1p/1k3P2/N2R2nP/P7/1PP5/1K6 b - - 0 1', 'd7d4 e6d4 b5a4', 'takes the rook that guards a4: if Nxd4+, Kxa4 takes the knight'],
        ['6k1/5pP1/p3q2p/8/1p2B1RP/2p3PK/8/8 w - - 0 1', 'e4h7 g8h7 g7g8q', 'leaves them one move, Kxh7, and then g8=Q# is checkmate'],
        ['r3k2r/pp4pp/2pb1q2/7b/4p3/1P4PP/P1PNPP2/R2Q1RK1 w kq - 0 1', 'd2e4 f6e5 e4d6', 'threatens two things at once: the queen on f6 (Nxf6+) and the bishop on d6 (Nxd6+)'],
        // "if Ne2, Qxe2+ takes the knight" while a knight of your own is taken in return is no set-up
        ['4r1k1/1b3p2/3b4/2p1p2p/2PP2Pq/1P3P2/rBB5/R1nK2N1 b - - 0 1', 'h4f2 g1e2 f2e2', ''],
        // a queen that skewers a king and a guarded bishop wins nothing, so it is no reason for a move
        ['2b4r/rp4kp/2p2np1/p3p3/1P2Nq2/2QPP2P/P1P3B1/R1BK2NR b - - 0 1', 'f6e4 g2e4 f4f1', '']
      ].forEach(([fen, line, wantS]) => { const got = aim(fen, line.split(' ')[0], line); t(got === wantS, `what a move sets up: ${line} said "${got}"`); });
      t(aim('r3k3/8/8/8/8/2N5/8/4K3 w - - 0 1', 'c3b5', null, null, true) === 'threatens Nc7+, forking your king and your rook'
        && aim('1r4k1/5ppp/8/8/8/8/4R3/4R1K1 w - - 0 1', 'e2e8', null, null, true) === 'leaves you one move, Rxe8, and then Rxe8# is checkmate'
        && aim(SCB, 'd8e7', null, null, true) === '', 'told of the other side\'s move, it is "your" pieces, and only a threat or a forced line is said');
      // the engine's own line takes the piece a move later: it is not called out of danger (the bishop checks and wins the rook)
      t(aim('r3k3/8/8/8/R7/3B4/8/6K1 b - - 0 1', 'a8a4', 'a8a4 d3b5 e8e7 b5a4') === '' && aim('r3k3/8/8/8/R7/3B4/8/6K1 b - - 0 1', 'a8b8', 'a8b8 g1g2') === 'moves your rook out of danger', 'a piece that steps out of one attack into another is not out of danger');
      /* The coach's verdict on one move, from the lines of one search. */
      {
        const G1 = c.replayGame(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6'], START);     // walks into Qxf7#
        const mate = [{ move: 'g7g6', pv: ['g7g6', 'h5f3'], cp: 20, d: 14 }, { move: 'd8e7', pv: ['d8e7'], cp: 0, d: 14 }, { move: 'g8f6', pv: ['g8f6', 'h5f7'], mate: -1, d: 14 }];
        const n1 = c.coachNote(G1, 5, mate);
        t(n1.sure && n1.kind === 'blunder' && n1.hold && n1.clear && n1.why === 'This allows checkmate at once: Qxf7#.' && n1.better === 'Better was g6. It stops the checkmate (Qxf7#) and threatens the queen on h5 (gxh5).' && n1.reply === 'h5f7' && n1.fix && n1.fix.moves[0] === 'g7g6',
          'the coach should stop a move that allows mate and say what was better and why: ' + JSON.stringify([n1.kind, n1.hold, n1.why, n1.better]));
        const G2 = c.replayGame(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g7g6'], START);
        const n2 = c.coachNote(G2, 5, mate);
        t(n2.kind === 'best' && !n2.hold && n2.does === 'stops the checkmate (Qxf7#) and threatens the queen on h5 (gxh5)' && !n2.why && !n2.fix, 'the best move gets a line and no stop: ' + JSON.stringify([n2.kind, n2.does]));
        // a mistake with nothing to point at is shown, and the game goes on; a blunder stops whatever the reason
        const G3 = c.replayGame(['e2e4', 'e7e5', 'a2a3'], START), quiet = d => [{ move: 'g1f3', pv: ['g1f3', 'b8c6'], cp: 30, d: 14 }, { move: 'a2a3', pv: ['a2a3', 'g8f6', 'b1c3'], cp: 30 - d, d: 14 }];
        const n3 = c.coachNote(G3, 2, quiet(120)), n4 = c.coachNote(G3, 2, quiet(260)), n5 = c.coachNote(G3, 2, quiet(70));
        t(n3.kind === 'mistake' && !n3.clear && !n3.hold && !n3.fix && n3.better === 'Better was Nf3, bringing a piece out.', 'a mistake with no reason to point at does not stop the game: ' + JSON.stringify([n3.kind, n3.hold, n3.why, n3.better]));
        t(n4.kind === 'blunder' && n4.hold && n4.line.join(' ') === 'Nf6 Nc3', 'a blunder stops the game, with the engine\'s line when there is nothing to point at: ' + JSON.stringify([n4.kind, n4.hold, n4.line]));
        t(n5.kind === 'inacc' && !n5.hold && !n5.fix, 'an inaccuracy is told and does not stop the game: ' + n5.kind);
        // a mistake whose better move has a reason on the board is worth a stop too
        const G4 = c.replayGame(['e1e2'], 'r3k3/8/8/8/8/8/8/4KB2 w - - 0 1');
        const n9 = c.coachNote(G4, 0, [{ move: 'f1g2', pv: ['f1g2', 'a8a1'], cp: 30, d: 14 }, { move: 'e1e2', pv: ['e1e2', 'a8a2'], cp: -90, d: 14 }]);
        t(n9.kind === 'mistake' && n9.clear && n9.hold && n9.better === 'Better was Bg2. It threatens the rook on a8 (Bxa8).' && n9.fix && n9.fix.moves[0] === 'f1g2', 'a mistake with a better move the coach can give a reason for stops the game: ' + JSON.stringify([n9.kind, n9.hold, n9.why, n9.better]));
        // a move that could not be read gets no verdict
        const n6 = c.coachNote(G3, 2, [{ move: 'g1f3', pv: ['g1f3'], cp: 30, d: 14 }]);
        t(!n6.sure && !n6.hold && n6.kind === 'good' && n6.bestSan === 'Nf3', 'a move the engine did not read gets no verdict: ' + JSON.stringify([n6.sure, n6.kind]));
        // the deeper pair decides: a stop it does not confirm is let off
        const n7 = c.coachNote(G3, 2, quiet(260), [{ move: 'g1f3', pv: ['g1f3', 'b8c6'], cp: 25, d: 18 }, { move: 'a2a3', pv: ['a2a3', 'g8f6'], cp: 10, d: 18 }]);
        const n8 = c.coachNote(G3, 2, quiet(260), [{ move: 'a2a3', pv: ['a2a3', 'g8f6'], cp: 30, d: 18 }, { move: 'g1f3', pv: ['g1f3', 'b8c6'], cp: 25, d: 18 }]);
        t(n7.kind === 'good' && !n7.hold && n8.kind === 'good' && !n8.hold, 'a deeper look that finds the move fine lets it off: ' + n7.kind + ' ' + n8.kind);
      }
      t(story('8/8/8/8/8/8/8/K6k', 'a1a2') === null, 'a line that is not two moves long has no story');
      t(c.SETUP_KINDS.length === 8 && !c.SETUP_KINDS.includes('direct') && !c.SETUP_KINDS.includes('push'), 'only the eight kinds with an obstacle to draw are lessons');
      if (existsSync(root + 'data/chess-setups.json')) {
        const rows = JSON.parse(readFileSync(root + 'data/chess-setups.json', 'utf8')).pools.setup || [];
        const GROUP = { lure: 1, chase: 1, block: 1, remove: 2, deflect: 2, clear: 3, unblock: 3, two: 4 };
        const elsewhere = new Set();
        for (const rs of Object.values(JSON.parse(readFileSync(root + 'data/chess-puzzles.json', 'utf8')).pools)) rs.forEach(r => elsewhere.add(r.split('|')[5]));
        let wrongS = 0;
        const flunkS = m => { if (wrongS++ < 10) bad('setup positions: ' + m); };
        const ids = new Set(), per = [0, 0, 0, 0, 0], mid = [0, 0, 0, 0, 0];
        rows.forEach((row, i) => {
          const f = row.split('|'), id = f[5], g = +f[6];
          if (ids.has(id)) flunkS(`${id} appears twice`); ids.add(id);
          if (elsewhere.has(id)) flunkS(`${id} is also in another pool`);
          const line = f[2].split(' ');
          if (line.length !== 3) return flunkS(`${id}: not a two-move line`);
          const st = story(f[0], f[2]);
          if (!c.setupDrawable(st)) return flunkS(`${id}: the app cannot draw how this one was set up`);
          if (GROUP[st.kind] !== g) flunkS(`${id}: filed under lesson ${g}, but the app reads it as "${st.kind}"`);
          if (!c.strikeWant(st) || !c.setupStops(st) || !c.setupTold(st)) flunkS(`${id}: a sentence came out empty`);
          per[g]++;
          if (i >= Math.floor(rows.length * 0.3) && i < Math.floor(rows.length * 0.75)) mid[g]++;
        });
        // lessons 1 to 4 each draw eight from the first forty of their kind; lesson 5 draws two of each from the middle of the ladder
        for (const g of [1, 2, 3, 4]) { if (per[g] < 40) flunkS(`only ${per[g]} positions for lesson ${g}`); if (mid[g] < 8) flunkS(`only ${mid[g]} mid-ladder positions of kind ${g} for the mixed lesson`); }
        if (!wrongS) ok(`${rows.length} setup positions read the way they are filed (${per.slice(1).join(' / ')} for the four lessons)`);
      }
      /* The Look in a practice game: what there is to aim at, what to
         mind, what is still to be brought out. Facts only. */
      const facts = fen => { const f = c.boardFacts(c.Chess.parse(fen)); return [f.aim.map(x => x.text).join(' '), f.mind.map(x => x.text).join(' '), f.todo].join(' | '); };
      t(facts('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') === ' |  | Not out yet: knight b1, knight g1, bishop c1, bishop f1. You can still castle.', 'the starting position has nothing to aim at and everything still to bring out');
      t(facts('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1') === 'Their bishop on c4 is not guarded. |  | Not out yet: knight g8, bishop c8, bishop f8. You can still castle.', 'a loose bishop is something to aim at');
      t(facts('6k1/5ppp/4p3/3n4/8/8/5PPP/3R2K1 w - - 0 1') === 'Their knight on d5 is guarded only by the pawn on e6. | Your rook on d1 is not guarded. | ', 'a piece with one guard is named with its guard');
      t(facts('6rk/6pp/8/8/8/8/8/R5K1 w - - 0 1') === 'Their king has no square to move to. |  | ', 'a boxed-in king is something to aim at');
      t(facts('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 1').includes('| They threaten checkmate: Qxf7#. |'), 'the threat of mate comes first among the things to mind');
      t(facts('3r2k1/5ppp/8/3r4/8/8/5PPP/3RR1K1 w - - 0 1') === 'Their rook on d5 is guarded only by the rook on d8. | Your rook on d1 can be taken: Rxd1. | ', 'a guard lined up behind is not missed, and a real threat is named');
      // how games end
      const over = (fen, keys, half) => c.gameOver(c.Chess.parse(fen), keys || {}, half || 0);
      t((over('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1') || {}).why === 'stalemate', 'stalemate is not seen');
      t((over('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1') || {}).why === 'mate' && over('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1').res === 'w', 'checkmate is not seen');
      t(over('6Qk/8/6K1/8/8/8/8/8 b - - 0 1') === null, 'a queen that can simply be taken is not checkmate');
      t((over('8/8/4k3/8/8/3KN3/8/8 w - - 0 1') || {}).why === 'material', 'king and knight against king should be a draw');
      t(over('8/8/4k3/8/8/3KR3/8/8 w - - 0 1') === null, 'a rook ending is not over');
      t((over('8/8/4k3/8/8/3KR3/8/8 w - - 0 1', {}, 100) || {}).why === 'fifty', 'the fifty-move rule is not applied');
      const rp = c.Chess.parse('8/8/4k3/8/8/3KR3/8/8 w - - 0 1');
      t((c.gameOver(rp, { [c.Chess.key(rp)]: 3 }, 0) || {}).why === 'repetition', 'threefold repetition is not applied');
      // the review, on a game whose story is known: White has Qxf7 mate, plays d3, and loses the queen
      const G = c.replayGame('e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 d2d3 f6h5'.split(' '));
      t(G.sans.join(' ') === 'e4 e5 Bc4 Nc6 Qh5 Nf6 d3 Nxh5', 'the game does not replay into the moves expected: ' + G.sans.join(' '));
      const evs = G.ms.map((m, i) => ({ cp: 20, best: c.Chess.uci(m), pv: [c.Chess.uci(m)] }));
      evs[6] = { mate: 1, best: 'h5f7', pv: ['h5f7'] };
      evs[7] = { cp: 650, best: 'f6h5', pv: ['f6h5', 'c4f7', 'e8e7'] };
      evs[8] = { cp: -640, best: 'c4f7', pv: ['c4f7'] };
      const J = c.judgeGame(G, evs, 'w'), p6 = J.plies[6];
      t(p6.kind === 'blunder' && p6.drop > 80, 'missing mate and losing the queen should be a blunder, got ' + p6.kind);
      t(J.plies[0].kind === 'best' && J.n.best === 3 && J.n.blunder === 1 && J.moments.length === 1, 'the tally of a known game is wrong: ' + JSON.stringify(J.n));
      t(J.acc > 60 && J.acc < 80, 'accuracy of three best moves and one blunder should be about 75, got ' + J.acc.toFixed(1));
      const x = c.explainMove(G, evs, p6);
      t(x.tags[0] === 'mate1' && x.tags.includes('hang'), 'the themes should be a missed mate in one and a piece left to be taken: ' + x.tags.join(','));
      t(x.better === 'Qxf7# was checkmate.' && x.why === 'Your queen on h5 was already under attack, and this move leaves it there: Nxh5.', 'the explanation should name the mate and the queen: ' + x.why + ' ' + x.better);
      const J2 = c.judgeGame(G, evs, 'b');
      t(J2.n.blunder === 0 && J2.moments.length === 0, 'Black made no mistake in that game');
      // the second look: it can let a move off, it can never invent a mistake out of nothing
      const sl = (kind, lines) => c.secondLook({ u: 'd2d3', kind }, lines).kind;
      t(sl('mistake', [{ move: 'd2d3', cp: 30 }, { move: 'a2a3', cp: 10 }]) === 'best', 'a move the wider look puts first is the best move');
      t(sl('mistake', [{ move: 'g1f3', cp: 40 }, { move: 'd2d3', cp: 25 }]) === 'good', 'a move within a hair of the best is let off');
      t(sl('mistake', [{ move: 'g1f3', cp: 300 }, { move: 'd2d3', cp: 20 }]) === 'blunder', 'a move far behind the best, side by side, is a blunder');
      t(sl('mistake', [{ move: 'g1f3', cp: 300 }, { move: 'a2a3', cp: 290 }]) === 'mistake', 'a move that could not be compared keeps its first verdict');
      t(sl('blunder', [{ move: 'g1f3', cp: 300 }, { move: 'a2a3', cp: 290 }, { move: 'b2b3', cp: 280 }, { move: 'd2d3', cp: 260 }]) === 'good', 'searched on its own and found nearly as good, a move is let off whatever the first read said');
      t(sl('mistake', []) === 'mistake' && sl('blunder', null) === 'blunder', 'no second look, no change');
      t(sl('good', [{ move: 'h5f7', mate: 1 }, { move: 'd2d3', cp: 900 }]) === 'miss', 'a mate in one passed over while still winning is a missed win');
      t(sl('blunder', [{ move: 'h5f7', mate: 1 }, { move: 'd2d3', cp: -600 }]) === 'blunder', 'a mate in one passed over into a lost position stays a blunder');
      t(sl('miss', [{ move: 'h5f7', mate: 2 }, { move: 'd2d3', mate: 4 }]) === 'good', 'a slower mate is still a mate');
      // and the puzzle it makes
      const P6 = { i: 6, u: 'd2d3', kind: 'blunder' };
      const fx = c.fixFrom(G, P6, [{ move: 'h5f7', mate: 1, pv: ['h5f7'] }, { move: 'c4f7', cp: 150, pv: ['c4f7'] }]);
      t(fx && fx.moves.join() === 'h5f7' && fx.mate === true && fx.alt.length === 0 && fx.played === 'd3' && fx.pre === 'g8f6', 'the puzzle from a missed mate in one is that mate: ' + JSON.stringify(fx));
      const fx2 = c.fixFrom(G, { i: 2, u: 'f1c4', kind: 'mistake' }, [{ move: 'g1f3', cp: 40, pv: ['g1f3', 'b8c6'] }, { move: 'b1c3', cp: 30, pv: ['b1c3'] }, { move: 'h2h4', cp: -80, pv: ['h2h4'] }]);
      t(fx2 && fx2.moves.join() === 'g1f3' && fx2.alt.join() === 'b1c3' && !fx2.mate, 'a move nearly as good as the best is accepted too, a poor one is not: ' + JSON.stringify(fx2));
      t(c.fixFrom(G, P6, [{ move: 'a1a8', cp: 50, pv: ['a1a8'] }]) === null, 'a puzzle is not made from a move that is not legal');
      t(c.fixFrom(G, P6, [{ move: 'h5f7', cp: -900, pv: ['h5f7'] }]) === null, 'a position lost whatever is played is not a puzzle');
      const fx3 = c.fixFrom(G, P6, [{ move: 'h5f7', cp: 900, pv: ['h5f7'] }, { move: 'c4f7', cp: 500, pv: ['c4f7'] }]);
      t(fx3 && fx3.alt.length === 0, 'when far ahead, a move four pawns worse is not "as good": ' + JSON.stringify(fx3));
      // counting on one square: what a capture wins there, and whether a piece that moves is simply lost
      const see = (fen, u) => { const q = c.Chess.parse(fen); return c.seeMove(q, c.Chess.find(q, u)); };
      t(see('rnb1kbnr/pppp1ppp/8/4p1q1/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'f3g5') === 9, 'a queen nothing defends is worth nine to take');
      t(see('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'f3e5') === -2, 'a knight that takes a defended pawn loses two');
      t(see('4k3/8/8/3r4/8/4N3/8/3RK3 w - - 0 1', 'e3d5') === 5 && see('4k3/3r4/8/3r4/8/4N3/8/4K3 w - - 0 1', 'e3d5') === 2, 'a rook for a knight is two; a rook with nothing behind it is five');
      t(see('4k3/8/8/8/8/2n5/8/R3K3 w - - 0 1', 'a1a3') === 0 && see('4k3/8/8/1p6/8/2n5/8/R3K3 w - - 0 1', 'a1a4') === -5, 'a quiet move to a safe square is nothing; to an attacked one, the piece');
      t(see('4k3/8/8/8/3p4/4P3/8/4K3 w - - 0 1', 'e3d4') === 1 && see('3rk3/8/8/8/3p4/4P3/8/4K3 w - - 0 1', 'e3d4') === 0, 'a pawn trade is even; a free pawn is one');
      // a capture that is free on its square but undone by the engine's own line is not called free
      const tell = (fen, u, e0, e1, pp) => { const g = c.replayGame([u], fen); return c.explainMove(g, [e0, e1], Object.assign({ i: 0, kind: 'mistake', before: 95, after: 60 }, pp)); };
      const R1 = 'r3k3/8/8/8/R7/3B4/8/6K1 w - - 0 1', best1 = { cp: 600, best: 'a4a8', pv: ['a4a8'] };
      const xa = tell(R1, 'g1g2', best1, { cp: 0, best: 'a8a4', pv: ['a8a4'] });
      t(xa.why === 'Your rook on a4 was already under attack, and this move leaves it there: Rxa4. Nothing defends it.' && xa.better === 'Rxa8+ simply takes a rook.', 'a rook left to be taken should be named: ' + xa.why + ' ' + xa.better);
      const xb = tell(R1, 'g1g2', best1, { cp: 0, best: 'a8a4', pv: ['a8a4', 'd3b5', 'e8e7', 'b5a4'] });
      t(xb.why === 'A chance missed.' && !xb.tags.includes('hang'), 'when the engine\'s line wins the rook straight back, it was not simply lost: ' + xb.why);
      const xc = tell('r3k3/8/8/8/R7/3B4/8/6K1 b - - 0 1', 'e8d8', { cp: 0, best: 'a8a4', pv: ['a8a4', 'd3b5', 'e8e7', 'b5a4'] }, { cp: 300, best: 'a4a8', pv: ['a4a8'] }, { before: 50, after: 20 });
      t(xc.better === 'Better was Rxa4.', 'nor is the better move said to win a rook it gives straight back: ' + xc.better);
      // rook takes rook and is taken back: a trade, whatever else is wrong with it. Rook takes pawn and is taken: a rook given away.
      const xt = tell('3rr3/5np1/p3Rn1k/7p/3P1N1P/b1B2PK1/2B3P1/8 b - - 0 1', 'e8e6', { cp: 0, best: 'd8c8', pv: ['d8c8'] }, { cp: 150, best: 'f4e6', pv: ['f4e6'] }, { before: 50, after: 35 });
      t(!/can be taken|wins material/.test(xt.why) && !xt.tags.includes('hang') && xt.better === 'Better was Rc8. It threatens the bishop on c3 (Rxc3).', 'an even trade is not a piece put where it can be taken: ' + xt.why + ' ' + xt.better);
      const xu = tell('3k4/3p4/4p3/8/8/8/8/4R1K1 w - - 0 1', 'e1e6', { cp: 300, best: 'g1f2', pv: ['g1f2'] }, { cp: 0, best: 'd7e6', pv: ['d7e6'] });
      t(xu.why === 'You put your rook where it can be taken: dxe6.', 'a rook that takes a pawn and is taken is still a rook given away: ' + xu.why);
      // a capture the engine answers by taking more somewhere else is not called a win of material
      const xv = tell('4k3/6b1/3n4/8/8/8/8/R2R2K1 w - - 0 1', 'g1g2', { cp: 50, best: 'd1d6', pv: ['d1d6', 'g7a1'] }, { cp: -100, best: 'd6f7', pv: ['d6f7'] }, { before: 50, after: 35 });
      const xw = tell('4k3/6b1/3n4/8/8/8/8/R2R2K1 w - - 0 1', 'g1g2', { cp: 300, best: 'd1d6', pv: ['d1d6', 'e8e7'] }, { cp: -100, best: 'd6f7', pv: ['d6f7'] }, { before: 90, after: 35 });
      t(xv.better === 'Better was Rxd6.' && xw.better === 'Rxd6 simply takes a knight.', 'a capture answered by a bigger one elsewhere is not "simply takes": ' + xv.better + ' / ' + xw.better);
      const xd = tell('4k3/1p5p/2n5/4N3/8/8/6B1/6K1 b - - 0 1', 'h7h6', { cp: 0, best: 'c6e5', pv: ['c6e5'] }, { cp: 150, best: 'e5c6', pv: ['e5c6', 'b7c6', 'g2c6'] }, { before: 50, after: 30 });
      t(xd.why === 'This allows Nxc6, which wins material on c6.', 'an exchange that comes out a pawn ahead is not a piece left hanging: ' + xd.why);
      // the one-move check behind practice games and the progress count
      const risk = (fen, u, slip) => { const q = c.Chess.parse(fen), m = c.Chess.find(q, u); return (slip ? c.moveSlip : c.moveRisk)(q, m); };
      const SM = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1';
      const r1 = risk(SM, 'd2d3', true);
      t(r1 && r1.kind === 'take' && r1.piece === 'queen' && r1.sq === 'h5' && !r1.here && c.slipWords('d3', r1) === 'After d3 your queen on h5 can be taken: Nxh5.', 'leaving the queen to the knight should be stopped: ' + JSON.stringify(r1));
      t(risk(SM, 'h5f7', true) === null && risk(SM, 'h5h3', true) === null, 'mating, or moving the queen to safety, is not a slip');
      const r2 = risk(SM, 'h5h6', true);
      t(r2 && r2.here && r2.piece === 'queen' && c.slipWords('Qh6', r2) === 'Qh6 puts your queen where it can be taken: gxh6.', 'a queen moved onto an attacked square should be stopped: ' + JSON.stringify(r2));
      const r3 = risk('3r2k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', 'a1a7', true);
      t(r3 && r3.kind === 'mate' && c.slipWords('Ra7', r3) === 'Ra7 allows checkmate at once: Rd1#.', 'a move that allows mate in one should be stopped: ' + JSON.stringify(r3));
      t(risk('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'f3e5', true) !== null && risk('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'f1c4', true) === null, 'a knight given for a pawn is a slip; a developing move is not');
      t(risk('4k3/8/8/3r4/8/4N3/8/3RK3 w - - 0 1', 'e3d5', true) === null && risk('r2qkb1r/ppp2ppp/2n5/3np3/8/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 1', 'c3d5', true) === null, 'a fair trade, or winning a piece, is not a slip');
      t(risk('6k1/8/8/4b3/8/8/1R6/K7 w - - 0 1', 'a1a2') !== null && risk('6k1/8/8/4b3/8/8/1R6/K7 w - - 0 1', 'a1a2', true) === null, 'a loss no move avoids is a risk but not a slip');
      const miss = (fen, u) => { const q = c.Chess.parse(fen); return c.moveMiss(q, c.Chess.find(q, u)); };
      const FQ = 'rnb1kbnr/pppp1ppp/8/4p1q1/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1';
      t(miss(FQ, 'd2d3') && miss(FQ, 'd2d3').kind === 'miss' && miss(FQ, 'f3g5') === null, 'a queen left untaken is a miss; taking it is not');
      t(c.slipWords('d3', miss(FQ, 'd2d3')) === 'Before d3: there is material to be won here. Look at every capture first.', 'a miss says there is something, never what');
      t(miss('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1', 'f1c4') === null, 'a defended pawn is not material to be won');
      t(miss('6k1/5ppp/8/8/8/3q4/5PPP/3R2K1 w - - 0 1', 'h2h3') !== null && miss('6k1/5ppp/8/8/8/3q4/5PPP/3R2K1 w - - 0 1', 'd1d3') === null, 'a queen left untaken by a quiet move is a miss; taking it is not');
      t(miss('3q2k1/5ppp/8/8/8/8/5PPP/3RR1K1 w - - 0 1', 'e1e8') === null && miss('1p4k1/5ppp/8/8/8/3q4/P4PPP/1R1R2K1 w - - 0 1', 'b1b8') === null, 'a check, or another capture, is the player\'s own idea and is not stopped');
      const gm = 'e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 d2d3 f6h5'.split(' ');
      t(c.gameSlips(gm, 'w') === 1 && c.gameSlips(gm, 'b') === 1, 'the known game has one slip a side (the queen left hanging; the mate allowed): ' + c.gameSlips(gm, 'w') + ', ' + c.gameSlips(gm, 'b'));
      // shapes on the board, with the pieces named
      const mot = (fen, u) => { const q = c.Chess.parse(fen); return c.moveMotifs(q, c.Chess.find(q, u)); };
      const words = (fen, u, your) => mot(fen, u).map(x => c.motifWords(x, your)).join('; ');
      t(words('r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'b5c7') === 'forks the king and the rook', 'a knight check that also hits the rook is a fork: ' + words('r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'b5c7'));
      t(mot('r3k3/8/8/8/8/2N5/8/4K3 w - - 0 1', 'c3b5').length === 0, 'a knight move that attacks nothing is not a tactic');
      t(mot('r2qk3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'b5c7').length === 0, 'a fork by a knight the queen simply takes is not a fork');
      t(mot('4k2r/6b1/3p4/4n3/8/8/1B6/4K3 w - - 0 1', 'b2e5').length === 0, 'a bishop that takes a knight and is taken back by a pawn pins nothing');
      t(words('4k2r/6b1/8/4n3/8/8/1B6/3RK3 w - - 0 1', 'b2e5') === '' && words('4k2r/6b1/8/8/8/8/1B6/4K3 w - - 0 1', 'b2e5') === '', 'nor one the pinned bishop can simply trade off');
      t(words('4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1', 'f1b5', true) === 'pins your knight to your king', 'a bishop that lines a knight up with the king pins it: ' + words('4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1', 'f1b5', true));
      t(words('4q3/8/8/4k3/8/8/8/R5K1 w - - 0 1', 'a1e1') === 'skewers the king and the queen', 'a rook check with the queen behind the king is a skewer: ' + words('4q3/8/8/4k3/8/8/8/R5K1 w - - 0 1', 'a1e1'));
      t(words('3qk3/8/8/8/8/3N4/8/3RK3 w - - 0 1', 'd3f4') === 'uncovers an attack on the queen', 'a knight that steps off the rook\'s file uncovers an attack: ' + words('3qk3/8/8/8/8/3N4/8/3RK3 w - - 0 1', 'd3f4'));
      if (fail.length === before) ok(`play: ${c.BOTS.length} bots from ${c.BOTS[0].r} to ${c.BOTS[c.BOTS.length - 1].r}, ${c.RANKS.length} ranks, ${Object.keys(c.PLAY_TAGS).length} review themes; the review rules hold on a known game`);
    } catch (e) { bad('the play code does not run on its own — ' + e.message); }
  }
  const sw = readFileSync(root + 'sw.js', 'utf8');
  if (!/engine\|data/.test(sw) || !/carryOver/.test(sw)) bad('sw.js no longer carries the engine and the puzzle set across an update');
}

console.log('');
if (fail.length) { console.error(`${fail.length} problem(s) found.`); process.exit(1); }
console.log('All checks passed.');
