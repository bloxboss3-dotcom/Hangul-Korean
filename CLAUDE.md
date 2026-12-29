# Hanbit — working notes

Single-file Korean trainer. `index.html` is the whole app: markup, styles,
curriculum and scheduler, no build step. Edit it directly.

## Tooling — Higgsfield

**Higgsfield is the generation provider. Runway is no longer used** — the user
dropped it after Runway changed its policy, and switched back to Higgsfield.

- Use Higgsfield for anything generated: images, icons, avatars, video, and
  spoken Korean if the account has a voice model.
- Generation needs the **full** Higgsfield connector
  (https://higgsfield.ai/mcp?tab=claude). The read-only one can only list
  workspaces, browse past generations and check the balance. If only the
  read-only one is connected, say so and point the user at that link — do not
  look for a way around it through another provider.
- **Credits are the user's money.** Before generating, say what you are about
  to make and roughly what it costs, and stay inside any cap the user gives
  (they have set 100 credits for a pass before). Check `balance` first.
- What credits can and cannot improve: the character portraits
  (`icons/chars/*.webp`) and the conversation avatars (`icons/av-*.webp`) are
  images and can be regenerated. The animations — confetti, path stops, the
  mic ring, tile pops — are drawn by the app's own code and canvas, so
  generated media cannot upgrade them; improve them in code.
- Conversations play recorded audio (see below); everything else still uses
  the browser's voice. Rank the system voices and be honest about the iOS
  ceiling.

## Recorded audio — live for every Korean conversation

All 122 conversation lines have real recordings in `audio/lines/`, made with
Higgsfield's Seed Audio 1.0 at `speech_rate: -10` (a little slower, for
learners), mp3 44.1 kHz. One voice per character, the same in every
conversation:

| Character | Higgsfield preset voice | voice_id |
|---|---|---|
| 지우 Jiwoo | Hana | `c25f78a0-714e-42af-8da3-a399cef94968` |
| 민서 Minseo | Gia | `530df032-c311-483b-a750-cb3c9e1bcdfd` |
| 민수 Minsu | Julian | `95429266-c0ac-4137-a209-63b8812b0f23` |
| 나 Kevin (you) | Ken | `ceee41dc-0ee8-59a7-b3e8-2744116fcb5e` |

The voices were chosen by name, not by ear — nothing in the sandbox can judge
a Korean accent. If the user dislikes one, regenerate only that character's
blocks with another voice: a block is about 0.6 credits, a single line 0.1.

The pipeline:

1. `audio-scripts/<block>.txt` — 25 blocks, one per speaker per conversation.
2. Generate each block with the settings above. The account runs at most six
   jobs at once.
3. `python3 tools/split-audio.py <clip.mp3> <block-id> --write` cuts a block
   into per-line clips. It tries pause thresholds from 0.20s down to 0.10s and
   takes the first whose segment count matches the clause count with an even
   speaking rate; failing that, it cuts at the n-1 longest pauses and accepts
   only if every line's rate is believable. Otherwise it refuses. A refused
   block is usually a garbled take — regenerate it once, and if it is refused
   again, record its lines one at a time (no splitting needed).
4. `node tools/audio-manifest.mjs` rebuilds `audio/manifest.json`.

The splitter needs `numpy` and `soundfile`, which are not installed by default.
The generated files come from `d8j0ntlcm91z4.cloudfront.net`, and references
upload to `upload.higgsfield.ai`; the `hangul-korean` cloud environment allows
both.

**The recordings are Korean only.** The Spanish course reuses the conversation
ids C1–C5, so the manifest carries `course: 'ko'` and the app ignores it in any
other course; `tools/check.mjs` fails if the field is missing. **Do not ship a
partially recorded conversation:** alternating a native voice with a
synthesised one inside one dialogue is worse than the synthesiser throughout.

## Character portraits

The 20 Korean portraits (`icons/chars/*.webp`) were redrawn with Higgsfield's
GPT Image 2.6 from the originals as references: 512px, transparent background,
so they sit on the card colour in both themes. Recipe: `quality: medium`,
`resolution: 1k`, `background: transparent`, `output_format: png`, the old
image as `image_references`, and a prompt that names the creature, says "keep
exactly the same character design", asks for ~80% of the frame with nothing
cropped, and "fully transparent background with no glow, no shadow, no
backdrop". About 1 credit each. Without the transparent setting the model
ignores the requested colour and paints black with a glow. Spanish and chess
portraits are untouched.

## Checks before pushing

```sh
node tools/check.mjs      # parses the app, validates conversation data, PWA plumbing
npx http-server -p 8899 -s .   # serve it; SW and microphone need http, not file://
```

Playwright is at `/opt/node22/lib/node_modules/playwright`. Chromium cannot
reach the public internet from the sandbox, so test against a local server.

## Three courses, one engine — where that leaks

`index.html` runs Korean (`?lang=ko`), Spanish (`es`) and chess (`chess`) off
the same scheduler. Everything below the `COURSES` registry is meant never to
know which one it is teaching, and every bug in this area has been the same
bug: a Korean assumption left in shared code.

- **Anything the app says out loud lives in `COURSE_LINES`.** Praise words,
  mascot bubbles, the finish headline, the blitz banner. A Korean literal in
  shared code reaches an `es-ES` or `en-GB` voice, which reads Hangul as
  silence. `speak()` refuses off-script text as a backstop, and
  `tools/check.mjs` fails the build if a non-Korean course's lines carry
  Hangul.
- **`COURSE.hangul`, not `COURSE.typed`, decides the jamo keypad.** They are
  not the same question. Getting this wrong once put the 두벌식 keyboard under
  132 Spanish cards, which cannot be answered at all. The test asserts the real
  invariant: the input on screen must be able to produce the answer.
- **Chess case-sensitivity binds on notation only.** `Bxc6` and `bxc6` are
  different moves; `Fork` and `fork` are the same word, and a phone
  auto-capitalises. `isNotation()` draws the line.
- **A rung the course cannot use should leave the ladder** (`noSpeaking`,
  `noListening`). `dueCards()` retires cards off a removed rung, so this is
  safe.
- When adding a course, grep for `Korean`, `한`, and `ko-KR` before shipping —
  the leaks are always in prose and label strings, not in logic.

## Design commitments — do not quietly break these

- **No punishment mechanics.** No hearts, no lives, no timers, no loss framing.
  Difficulty is the active ingredient and must never be penalised. Coins are the
  one exception and are safe only because they are purely additive: they cannot
  be lost, and nothing they buy makes the course easier.
- **Grading is strict.** Off by one character is a miss (`near`), not a pass —
  in a romanisation the character *is* the content, and 밥/밤 are different
  words. The only grace is a real linguistic one: the dictionary form where the
  conjugated form was wanted.
- **The near-miss power-up must never lie to the scheduler.** It restores the
  streak and session credit; it grades the card a 2, not a 3, and the card still
  returns. A redemption that fooled FSRS would be selling worse Korean.
- **Help on a card is allowed; help that fools the scheduler is not.** A
  build card fades its scaffolding (shortest example, no decoys, sounds under
  the tiles while the card is new; decoys arrive as it holds) and tapping a
  tile reads it out — none of that gives the order away, so it costs nothing.
  A typed Korean card is built from syllable tiles plus decoys
  (`scaffoldTyped`). The `typedInput` setting decides when: `tiles` always
  (the default — the jamo keyboard is the hardest thing in the app and the
  one most often called too advanced), `auto` (tiles while new or predicted
  lost, keyboard once it holds) or `keyboard`. "Hear it first" on a speaking card and "Sounds" on a typed card do
  give the answer away, so they cap the grade at 2 (`hintedGrade`), same rule
  as the near miss.
- **Production rungs wait for a week.** `recall`, `cloze` and `say` open when
  the rung below has a week of stability (`isHoldingWell`), not three days.
  Recognition rungs still open at three. Typing a word from its meaning on
  the third day it was ever seen was the single biggest "too hard too fast".
- **Coming back after a break changes the session, not the grading.** When
  the gap is 21+ days or the due pile's predicted recall averages under 50%
  (`welcomeBack`), a session re-teaches anything the model expects you to
  have lost, serves only the lowest due rung per item (higher rungs wait
  until the lower one is passed, `lowestRungOnly`), scaffolds lost build
  cards again, and pauses new material. A miss is still a miss. The mode
  switches itself off as the pile is relearned.
- **The path is a map, not a second scheduler.** The Path tab draws the
  course as a road (`pathSections`, `renderPath`): one stop per real slice
  of a unit, its ring the share of that slice holding, the schedule's next
  item pulsing. Tapping a started stop drills just that slice; tapping the
  pulsing one starts the ordinary session; a locked stop opens the unit in
  the Course browser instead of letting you skip ahead. No chests, no
  crowns, no XP: the only "gold" is every rung of every item holding.
- **"Just Hangul" is one block at a time.** For Korean the `stage0` drill
  (`sylDrillSteps`) asks only "what sound is this": the weakest single
  letters (real cards, graded) plus single syllable blocks of two or three
  letters, cut from words that keep being missed and built around letters
  recently misread. Every wrong option differs by one letter, so a miss
  names the confused pair (`S.jamoMiss`). Blocks are practice: no card, no
  grade, nothing told to the scheduler. Other courses get their first
  stage's cards instead, labelled by `COURSE.stageDrill`.
- **Sound-change rules come last in Korean** (`COURSE.rulesLast`). "Written
  one way, said another" is held back until everything else is introduced:
  not taught, not reviewed, not on the path. The app is for basic
  conversation first. Cards already started are kept, not deleted.
- **The speaking card: one tap, and the machine only grades up.** A take
  ends by itself on a pause (`VOICE_PAUSE_MS`) or when the recogniser
  finalises; it is trimmed to the speech inside it (`speechSpan`) before it
  is drawn or timed. The only automatic feedback from the audio is pace
  (`paceNote`) — never a syllable or "beat" count, which was wrong for good
  speech as often as bad. A recogniser score of `SAY_CLEAR` or more passes
  by itself (grade 3 on the first take, 2 on a later one); anything lower
  is shown and left open for another take or an honest self-grade, because
  recognisers mishear learners constantly. A take made after "Compare" or
  "Hear it" is hinted. A recogniser that is refused, or returns nothing
  three times running, is retired for the session (`Voice.srDead`) and the
  card says so plainly — an iPhone home-screen app is the usual case.
- **The writing rung is built from chunks, not syllables.** The goal is
  being able to say a thing, so with `typedInput: tiles` a `recall` card's
  tiles are the blocks a phrase is said in (`chunkKo`, `chunkTiles`): words,
  and a long word as stem + ending (죄송 · 합니다; 말해 stays whole). The
  blocks grow with the card's stability (`chunkLevel`): stem + ending, whole
  words, two blocks, then one — at which point it answers on the tap. Decoys
  are chunk-sized: other endings against an ending, pieces of the unit's
  other items otherwise. Per six reviews (`TILE_CYCLE`) four turns are
  chunks, one is said from memory (`ex.recite`: say it, check against the
  voice, grade yourself) and one is the syllable-by-syllable version; a word
  short enough to be one block from the start says it twice
  (`TILE_CYCLE_SHORT`). Fill-the-gap cards get chunks and the occasional
  syllable turn, never the say turn.
- **A pattern is read before it is built** (`understand`, first rung of a
  grammar item in Korean and Spanish). "Translate this sentence": the line
  is shown and spoken, with the sound of each word over it, and its English
  is assembled from a word bank (`makeUnderstand`, `enTiles`). Each review
  takes the next of the pattern's examples. `build` opens once it holds.
  Chess has `noTranslate`: a move's `en` is an explanation, not a
  translation. Only examples whose English is plain (`cleanEn`) are used.
- **A speaking card starts as "repeat after the voice"** (`ex.echo`,
  `speakMode`: `auto` | `repeat` | `recall`). While the card is new the
  line plays, hidden behind blanks with a Reveal link, and you say it back;
  where a recogniser works the words light up as they are heard
  (`echoLive`, interim results). Hearing it first is repetition, so it
  grades as hard at best (`sess.hinted`), the same rule as every hint.
  After two reviews it becomes the old card: from the English, from memory.
  After a take nothing scored, your recording plays and then the voice
  (`sayAB`) and you choose Got it / Almost / Not yet. The in-session card
  is `renderSayCard`; it prints no syllable counts, pace or recogniser
  essays. "Can't speak now" (`sess.noSpeak`) steps speaking cards and the
  say deck aside for the session without grading them.
- **Spanish writing cards are word tiles** (`COURSE.wordTiles`), by the same
  `typedInput` setting and `TILE_CYCLE` as Korean: tiles, a say-from-memory
  turn, and one turn in six still typed so accents get produced. Outside
  Korean a block is a whole word (`chunkKo` only cuts Hangul).
- **Chess is learned on a board** (`solve`, first rung of a concept with
  `CH_PUZZLES`). The card is the concept; each review brings the next of
  its positions, so the pattern is learned and not one diagram. The coach
  line says what to do for the first two showings (`say`), then only the
  goal. A wrong move is a miss and you still finish; the second wrong move
  draws the arrow; asking for the arrow caps the grade at hard; a move that
  also wins but is not the point (`soft`) is handed back with a note and
  costs nothing; any mating move ends a mate puzzle. The solved line is
  shown in notation, because the board and the notation are one skill.
  Positions are authored and verified by `tools/chess-puzzles.py`
  (python-chess for legality, Stockfish for "is the scripted move really
  best, and what else wins"), and `tools/check.mjs` replays every puzzle
  through the app's own rules code (`Chess`), which itself was tested
  against python-chess on 42,000 positions. Never hand-edit a FEN.
  These are the hand-made, coached positions (`CH_PUZZLES`); the bulk of
  the course is the pool described below.
- **Chess is board only by default** (`boardOnly`, a Settings switch, on).
  The user asked for it in so many words: no symbol-to-letter cards, no
  typed notation, no vocabulary, "just board stuff". With it on, only
  concepts with positions are introduced (`eligibleSequence`, `onBoard`),
  only `solve` cards are served or created (`dueCards`, `unlockSkills`,
  `heldOffBoard`), the Talk tab and the notation games are gone, and teach
  and feedback cards drop their notation lines. Nothing is deleted: the
  ladder is unchanged on purpose (a rung removed from `ladderFor` gets its
  cards deleted by `dueCards`), so switching it off brings the notation
  course back with its history. Do not reintroduce notation cards into the
  default chess course.
- **The chess course is about two hundred lessons, not forty positions.**
  The first board course was 41 hand-made positions and the user finished
  it in a day. Their recordings of the course they were comparing it to
  show seven sections and roughly 200 units of about ten puzzles each. So:
  - 46 ideas in six units (`CH_UNITS_A/B`), counting "See the threat"
    and "Set it up", which have files of their own (below). `CH_POOL`
    maps 41 of the others to
    a pool of 216 positions in `data/chess-puzzles.json` (8,856 in all, from
    the Lichess puzzle database, CC0, fetched at boot by `pzLoadDb` and
    kept by the service worker). `tools/chess-pool.py` builds the file;
    `tools/check.mjs` replays every row through the app's rules code. The
    deploy workflow must copy `data/`.
  - A lesson (`startLesson`, `pzLessonSteps`) is one idea, eight positions,
    easier first. A pool is cut into five lessons by rating. Lesson 1 opens
    with the teaching card and the hand-made coached positions. The coach
    names the piece for the first three positions of lessons 1 and 2
    (`pieceHint`), then only the idea. Finishing a lesson counts it
    (`S.pz.done`); walking out does not.
  - The order is a spiral (`pzPlan`): lesson k of a unit arrives with
    lesson 1 of the unit k-1 further on, so an idea returns harder while
    new ones are still arriving.
  - Mixed puzzles (`startPuzzleRun`) never run out: eight positions from
    every idea met, at about 220 points under the learner's estimated
    rating (roughly four in five right), idea not named unless asked
    ("Name the idea" is the first hint, the arrow the second). A missed
    position returns in a later run (`S.pz.miss`).
  - The rating estimate (`S.pz.r`, Elo against each position's Lichess
    rating) moves both ways because it has to; what is shown is the peak
    as a level (`pzLevel`) and counts that only rise. No loss framing.
  - On this course the path's ring is lessons finished, not "holding", and
    any stop can be tapped to take its next lesson. Both are deliberate
    exceptions to the path rules above, for chess only.
  - Lessons and mixed puzzles are practice: no card, no grade. The idea's
    own `solve` card is still scheduled and shows a pool position at the
    learner's level once its hand-made ones are used.
- **"See the threat" is the idea that asks the other question**
  (`g_threat`, first in the tactics unit; `data/chess-threats.json`;
  `threatSetup`, `threatFail`, `threatOf`). The user said twice that
  the course was not making them better. Every Lichess puzzle asks for
  a winning move, and the one small pool that does not (`defensiveMove`)
  is hard combinations. Nothing asked "what did that move threaten?",
  and measured on 5,862 real games between weaker players (Lichess,
  both under 1500), each player made 1.6 moves a game that gave
  something away to a one-move look, against 0.4 that left something
  untaken: four to one, and the training had it the other way round.
  The review theme "Pieces left unprotected" even pointed at the pool
  for *taking* loose pieces.
  - A threat position: the other side has just made a quiet move that
    threatens to win two points or more, or to mate. **Any safe move is
    right**, not one move; the row lists them, best first. A move that
    walks into it is played out on the board, with the reply, and a
    sentence from the same one-move look the practice games use
    (`moveRisk`, `slipWords`): "After Ra7 your queen on d4 can be
    taken: cxd4." Then the position comes back with the threat drawn in
    red. It is a miss, like a wrong move anywhere. A move the look
    cannot fault but which is a blunder for a deeper reason is handed
    back and costs nothing.
  - **The words come from the board, the answer key from Stockfish, and
    the two must agree.** What was threatened is worked out on the
    phone by `threatOf`, never read from the file. `tools/check.mjs`
    fails unless every move a row does not accept is one `moveRisk` can
    name a loss for. So do not edit a row by hand, and re-run the tool
    if `seeMove`, `moveRisk` or `threatOf` change.
  - The positions are cut from real games (Lichess game database, CC0)
    by `tools/chess-threats.py` and `tools/chess-threats.mjs`: the
    app's own look classifies every legal move, Stockfish scores every
    legal move twice (a position has to pass at both depths), and the
    review's own measure sorts them (not a mistake = an answer; a
    mistake the look can name = a loss; positions with a move near
    either line are dropped). The run that made the file: 57,655 games (both players
    under 1500, five minutes or more on the clock), 96,637 candidate
    positions, 5,645 scored by Stockfish, 1,216 passed, 1,040 chosen,
    851 passed again at depth 14, 800 kept: 569 plain attacks, 142
    hidden ones (the piece that moved is not the one that strikes) and
    89 threats of mate. In 383 the player in the game walked into it.
  - **Marked against a deeper search** (`chess-threats.py audit`, 300
    rows, every legal move rescored at depth 16): of 9,670 moves the
    file counts as losses, none came out fine and 1 small; all 103
    handed-back moves were confirmed; of 1,063 accepted moves, 2 came
    out as blunders (both just over the line) and 122 as inaccurate.
    That last number is the design, not an error: the answer is a
    *safe* move, not the best one. Do not tighten it to "best move":
    that turns the drill back into a puzzle with one answer.
  - Difficulty is a ladder from 400 to 1400 in the order real players
    found hard: fitted on 96,637 candidate positions (they walked into
    the threat 12% of the time; hidden attacks, distant attackers and
    pieces that cannot simply move away were the hard ones), with a
    step for positions the player in that very game walked into. The
    learner has a separate estimate for these (`S.pz.dr`), and two
    plain counts are shown: safe at the first look, of how many.
  - It is an ordinary idea of the course: five lessons on the path, a
    scheduled `solve` card, and **two of every eight mixed puzzles**
    once it has been met. In a mixed run it looks like any other
    position ("Your move. Find the best one."): whether this is the
    move to win something or to save something is the skill. The Play
    page has a card for it, and the review themes "pieces left
    unprotected" and "walking into checkmate" now train on it.
  - The file is fetched separately and the course does not wait for it
    (`pzLoadThreats`, `pzReady`): until it arrives the idea is simply
    not on the plan. The deploy workflow copies `data/`.
- **"Set it up" teaches the move before the strong move** (`g_setup`,
  last in the tactics unit; `data/chess-setups.json`; `setupStory`,
  `storySetup`, `setupDrawable`). The user said the course was good but
  "not telling me how to set up my plays so that I end up doing those
  really strong plays". Every puzzle shows the blow already sitting
  there; a game does not, and nothing taught the move that makes it
  work.
  - `setupStory` reads a two-move line (your move, their answer, your
    move) backwards the way a player does: what is the blow at the end
    (`strikeOf`: mate, material won on its square, or a fork, pin or
    skewer with its pieces named), and what did the first move change?
    Eight answers can be drawn (`SETUP_KINDS`): a piece pulled onto the
    square by a sacrifice (`lure`), a king driven there by a check
    (`chase`), a piece made to block there (`block`), the guard taken
    (`remove`) or dragged off (`deflect`), their piece pulled off the
    line (`unblock`), your own piece moved off it (`clear`), and two
    threats of which one is answered (`two`). Three more are told
    afterwards but never drawn (`direct`, `push`, `trap`), and where
    no rule fits it says nothing.
  - **A claim about an obstacle is put to the test.** "It is guarded
    by X" and "X is in the way" are only said when, with X lifted off
    the board, the same blow works from the starting position, there
    and then (`worksWithout`). Before that rule a knight fork was
    being described as "dragging the king away". "Only" guard means
    nothing else guards the square once that piece is lifted, so a
    second guard lined up behind it is counted. "For nothing" is said
    only when nothing was given up to get there (`paid`). A
    discovered attack is told but never drawn as a play to want.
  - **The picture.** In a lesson the coach says and draws it before
    the first move: a dashed gold arrow for the play wanted (it cannot
    be played yet), a red ring on what stops it or a gold ring on the
    square a piece has to come to, and "You want a knight fork on f7:
    the king and the rook. The king has to be on d8 first. Set it up."
    After the first move: "Now land it." After the solve the card says
    how it worked (`setupTold`): "Nd6+ drove the king to d8. Then
    Nxf7+ forks the king and the rook."
  - The scaffolding fades. Lessons 1 to 4 take one obstacle each
    (not there yet / guarded / in the way / one threat is not enough;
    the pool is cut by the row's seventh field, not by rating) and
    draw the picture for the first five positions of eight. Lesson 5
    mixes all four and draws nothing. Wherever the picture is not
    drawn it is the first hint ("Show the picture"), ahead of the
    arrow, and a first wrong move brings it up. Playing the blow
    itself a move early gets "Not yet." and what stops it; it is
    still a miss. The idea's scheduled card draws the picture for its
    first three reviews. Asking for it is a hint like any other
    (`sess.hinted`).
  - **A position the coach drew the picture on does not move the
    level estimate** (`coachedPic`): it was not solved unaided.
  - The same reading runs on every two-move position of every other
    pool: the sentence after the solve, and the picture as a hint.
    In a mixed run nothing is drawn unless asked for.
  - The positions: `tools/chess-setup.py` and `tools/chess-setup.mjs`.
    Of 6,217,718 Lichess puzzles, 1,111,791 are two moves long, well
    liked and under 1900; the app's own reader could draw and tell
    326,133 of them; 800 were chosen (the best liked of each kind
    across the rating ladder, mates capped so it does not turn into
    mate-in-two practice); Stockfish at depth 16 passed 777 (the first
    move must be best by ten points of winning chance, and the second
    too unless it is mate); 600 are in the file, 150 a lesson, rated
    523 to 1793.
  - **Audited a second way** (`chess-setup.py audit`): every claim in
    every sentence is worked out again with python-chess, which also
    counts exchanges with legal moves and so sees a pinned piece that
    cannot take back; the app's count on one square does not. On the
    file: 600 positions, 1 faulted (a pin), left out and replaced,
    then 0. On the 2,178 two-move positions of the other pools the
    app tells a story for: 3 faulted, all of them "wins the X for a
    Y" where a pin changes the count. That is the known limit of
    counting on one square; do not claim more than that.
  - `tools/check.mjs` pins one sentence of each kind word for word,
    the cases where nothing may be said, and re-reads all 600 rows:
    each must still be drawable and still be the lesson it is filed
    under. So do not edit a row by hand, and re-run the tools if
    `setupStory`, `strikeOf`, `moveMotifs` or `seeMove` change.
  - The file is fetched separately (`pzLoadSetups`); until it arrives
    the idea is not on the plan. The Play page has a card for it.
- **The Look is the other half: what there is to aim at in your own
  game** (`boardFacts`, `lookCard`, practice games only). A play is
  set up against something, so on your move a Look button lists, as
  counts on the board: what of theirs is not guarded, what is guarded
  by exactly one piece that you already attack, a king with no
  square; what of yours can be taken (the same `threatOf` as the
  threat drill) or is loose; and which minor pieces are still at
  home. Gold rings on the first, red on the second. **It never names
  a move**, it goes with the next move, and it is not in rated games,
  for the same reason the safety net is not. Pieces on their first
  squares are left out of the loose lists (true, and noise).
- **Chess has a Play tab: rated bots, a review, and puzzles made from
  your own games.** The user asked for exactly this: play a rated robot,
  be told where they blundered and what was better, have training built
  from those weaknesses, and get a rating and a rank ("ie diamond").
  - The engine is Stockfish.js (`engine/`, the small single-threaded
    WebAssembly build, GPLv3 with its licence and source link beside it),
    run as a separate program in a worker (`Engine`) and spoken to in UCI
    text. Same origin, about 1.9 MB, fetched the first time a game starts
    and kept by the service worker across updates (`carryOver` in
    `sw.js`). Nothing about a game leaves the phone. The threaded build
    needs cross-origin isolation headers GitHub Pages cannot send; do not
    swap it in. The deploy workflow must copy `engine/`.
  - **A bot is the engine made fallible** (`BOTS`, `botPick`): every legal
    move scored to a shallow `depth`, then one drawn at random, weighted
    toward the good ones by `tau` (centipawns of looseness). **Their
    ratings are measured, never chosen.** `node tools/chess-bots.mjs` has
    them play each other and Stockfish held to its own `UCI_Elo` settings
    (the anchors) and fits a rating to every result. The first guess at
    the settings was wrong by up to 700 points, which is why this rule
    exists: change a bot's `depth` or `tau`, or update the engine, and
    the numbers must be measured again. The ladder in the app (thirteen
    bots, 260 to 1950) is the third one measured, about 1,500 games. They
    are estimates on the engine's scale, the bottom of the ladder most of
    all: below about 1100 the anchors win every game, so those bots hang
    off them through a chain of bot-against-bot results and two runs put
    near-identical settings 140 points apart. The app says so. Do not
    call them chess.com or Lichess ratings.
  - **The rating goes down as well as up, and that is deliberate.** It is
    Elo against the bots (`playRate`, K 64 → 40 → 24), and the user asked
    for a rating; one that cannot fall is not one. This is the one place
    a number in the app can drop. What softens it: the **rank is the
    highest rating reached and never falls** (`rankOf(S.play.peak)`:
    Bronze, Silver 600, Gold 800, Platinum 1000, Emerald 1200, Diamond
    1400, Champion 1600, Legend 1800, three steps each), there is no
    clock, no streak to lose, and a loss still pays coins if the game was
    really played. Do not add a timer, and do not make the rank drop.
  - **The review** (`reviewStart` → `judgeGame` → `reviewFinish`) reads
    every position once (depth 12 or 350 ms), judges each move by the
    share of the *chance of winning* it gave away (Lichess's curve; 20+
    points a blunder, 10+ a mistake, 5+ an inaccuracy), never by pawns
    alone, and then gives each costly move a second, deeper look
    (`secondLook`: depth 15, the four best moves side by side, and the
    move played searched on its own to the same depth if it is not one of
    them) before it is called anything. The verdict, the loss shown, the
    accuracy and the explanation all come from that like-for-like
    comparison. A move that turns out fine is let off. Do not skip the
    second look: comparing two separate searches one move apart is noisy
    and it accused good moves. A long game's review takes ten to twenty
    seconds, and that is the price of it.
  - **What the review says is only what can be checked on the board**
    (`explainMove`). Four kinds of sentence and nothing else: a forced
    mate the engine has proved ("Qxf7# was checkmate"); something that
    can be counted on one square (`seeMove`, a static exchange: "Rxd6
    simply takes a knight", "You put your rook where it can be taken");
    a shape with its pieces named (`moveMotifs`: "Ne4+ forks the king
    and the queen"), and only when the piece making it cannot simply be
    taken or traded off; and what a move is for (`moveAims`, below).
    The engine's line is used to hold a sentence back (`lineTakes`): a
    rook that is free to take but forked a move later is not called
    free, and a capture the engine answers by taking as much somewhere
    else is not called a win of material. A move that takes and is
    taken back for no more than it took is a trade, not "a rook put
    where it can be taken". Otherwise it says how the chances changed
    and "Better was X", and stops. The first version read material off the engine's ten-ply
    line ("wins a rook for a pawn") and was overstated about one time in
    ten when checked against Stockfish 16, which is why it was thrown
    out: **never credit a move with what happens many moves later.**
    There is no language model in it and there should not be a fake one.
  - **What a move is for** (`moveAims`, `aimsText`, `blowsBy`,
    `holdsUp`, `planWords`). The user asked to be told "this makes it so
    that you're set up to do this". Five things can be said, each
    checked on the board, none deeper than the move, one reply and one
    more move:
    - *threatens*: a blow that exists after the move and did not before
      (mate in one, a capture that wins two points on its square, a
      fork or skewer, a pawn that queens), made by a piece that cannot
      itself be taken. A capture is only a threat if taking does not
      cost as much somewhere else (`takenElsewhere`: a king that takes
      a rook and so stops guarding its own has not won a rook). A fork
      or a skewer is only a threat when it
      `holdsUp`: against every legal answer there is still a mate, or a
      capture of one of the pieces it names that comes out ahead of
      what the answer took and of what they can take back. Each clause
      is there because a test game produced the sentence without it: a
      queen "skewering" a king and a guarded bishop; one "skewering
      the king and the queen" that in fact won a loose rook elsewhere;
      a knight fork of queen and rook answered by a move that hit the
      forking side's own queen.
      A move that answers a check is a special case: "did not threaten
      it before" is read off what a free move could do, and in check
      there were none, so every old attack looked new. There a blow
      counts only when the piece that moved lands it or its leaving
      opened the line, and the plain purposes are not said at all.
      Two threats are "two things at once" only when they aim at
      different pieces.
    - *leaves them one move*: exactly one legal reply, and then a blow.
    - *stops*: what `threatOf` found before the move is gone after it
      ("moves your rook out of danger", "takes the piece that was
      attacking", "answers the threat", "stops the checkmate"), and not
      if the engine's own line takes that piece anyway.
    - *a set-up*: the engine's next two plies read by `setupStory`, and
      always said as an "if" ("drags the king away from guarding e5: if
      Kxc4, Kxe5 takes the rook"), because the other side need not
      play it.
    - *a plain purpose* when none of those: castles, brings a piece
      out, puts a pawn in the centre, puts a rook on an open file, lets
      a bishop out. Nothing else; `c4` and `a3` get no reason at all,
      and that is right.
    Told of the other side's move ("After this, Nc7+ threatens…") only
    a threat or a forced line is said. Each sentence is pinned in
    `tools/check.mjs` with a position small enough to check by eye.
  - **Re-verify after touching any of it:** `node
    tools/chess-review-qa.cjs out.json 24` plays whole games in the real
    page and dumps every verdict, sentence and puzzle; `python3
    tools/chess-review-check.py out.json` checks them against native
    Stockfish at depth (needs python-chess and a `stockfish` binary).
    The last run, 24 games: of 133 moves called a mistake or worse, 125
    confirmed, 8 the deeper engine called smaller (an inaccuracy), none
    it did not see as a mistake; the recommended move was not near
    enough the best once; 0 of 5 mate claims and 0 of 86 sentences
    about material were wrong; 0 of 192 sampled moves it let pass were
    blunders; of 126 puzzles, 1 weak answer and no weak alternative.
    Expect about that, not perfection: it is a phone-sized search being
    marked by a deeper one. The same two tools mark the coach (below),
    on the same games. The second argument of the checker is its search
    depth (18), not a number of games; it prints which game it is on,
    and takes about a minute a game.
  - **Your mistakes come back as puzzles** (`S.play.fix`, `fixFrom`,
    `step.own`): the position before the costly move, "You played X here.
    Find the better move." The answer and its accepted alternatives come
    from the same second look the review used, so the move the review
    recommends is always one the puzzle accepts. Solved cleanly on two
    different days, a position retires. They open mixed puzzle runs (two
    at a time), and the themes behind them (`playWeakness`, read from the
    last ten games each time, `PLAY_TAGS` → lesson ideas) weight which
    ideas mixed runs draw on and fill "Train from your games"
    (`startWeakRun`). Practice like every other board run: no card, no
    grade.
  - **Practice games have a safety net; rated games never do**
    (`S.play.mode`, `gameTry`, `moveCheck`). The user said the course
    "hasn't been making me better", and for most learners the cheapest
    games to stop losing are the ones given away in one move. So in a
    practice game a move is held, once, when a one-move look finds
    something: it gives a piece away or allows mate in one (`moveSlip`),
    or it is a quiet move that leaves material to be won (`moveMiss`).
    The warning says what is wrong ("Ba6 puts your bishop where it can
    be taken: bxa6") or that there is something ("there is material to
    be won here"), never what to play. Take it back or play it anyway.
    **A practice game never moves the rating or the rank**: with a net
    under it, it proves nothing. It is still reviewed and still makes
    puzzles. The look is counted on the board (`seeMove`, every reply
    tried for mate), no engine: pawns are let go, a loss no move avoids
    is not flagged, and a capture or a check is never called a miss
    (marked against Stockfish 16 on 300 such warnings, those were right
    one time in four; for quiet moves about four in five). It sees one
    move ahead and says so. Do not make it deeper by guessing, and do
    not put it in rated games.
  - **A coached game tells you as you play** (`S.play.mode: 'coach'`,
    `coachAfter`, `coachJudge`, `coachNote`, `coachCard`). The user
    asked for it in so many words: to be told "right away when I
    blundered and why and what would've been the better move and why",
    to be able to "reverse and do that move", and to be told what a
    move sets up. It is the third kind of game beside Rated and
    Practice.
    - Every move of yours is judged by the engine as it lands, before
      the bot answers. The position is read while you think
      (`coachAhead`: depth 14, four lines), so a verdict is usually
      there within a second; a move that is not among the four is
      searched alone to the same depth, like for like, as the review's
      second look does.
    - **What stops the game** (`hold`): a blunder, a missed quick mate,
      and a mistake the coach can point at on the board (`clear`: one
      of `explainMove`'s concrete sentences about the move played, or
      a better move it can give a reason for). A mistake with nothing
      to point at and an inaccuracy are shown and the game goes on,
      because "this gives your opponent the better game. Better was
      Qf5." is not worth a stop. A move that ends the game in a draw (stalemate) is
      stopped before the game is over; checkmate is not judged.
    - **Before a stop, one more look** (`COACH.deep`): the better move
      and the move played side by side, four plies deeper. If that
      look does not confirm it, the move is let off. A stop that is
      wrong costs more than a second's wait. Do not remove it.
    - The card: the verdict, the chance of winning before and after,
      why, "Better was X" and what X is for, the punishing reply as a
      red arrow, and two buttons: "Take it back" and "Keep (the
      move)". After a take back the better move is a green arrow and
      whatever is played next is judged again, so trying something
      else is the point. Where the coach has no reason to give, it
      shows the engine's next three plies and says they are the
      engine's ("The engine expects: …"), not a reason.
    - A move that is fine gets a line: "Best move" (it was the
      engine's first choice) or "Good move", and what it does where
      `moveAims` has something to say. After the deeper look a move
      is never upgraded to "best".
    - "Take back" on your own move rewinds your last move and the
      reply, as often as you like.
    - **Never rated** (`cur.practice` is set, so nothing rated can see
      it), and left out of "Is it working?". It is reviewed like any
      game. Every stopped position becomes a puzzle (`S.play.fix`,
      one per position), taken back or not, and the theme of a move
      taken back still counts toward "Train from your games" (`rec.cm`;
      the review never sees a move that was taken back).
    - The one-move net of a practice game is off here: the coach is
      the same thing with an engine behind it, and two warnings about
      one move is noise. The Look stays.
    - **The bot must not think on the coach's time.** The coach
      searches the position the bot is about to move in, deeper than
      a weak bot looks, and leaves that in the engine's table; a
      bot's search clears it first (`fresh` in `gameBotTurn`), or a
      510-rated bot would be playing on a depth-14 reading.
    - Leaving the game while it is stopped keeps the move: on return
      the bot simply answers it.
    - With no engine the game says so and offers a retry, as a rated
      game does; a coach that fails on one move says nothing and the
      game goes on.
    - **Marked against Stockfish 16 at depth 18**, the same 24 games:
      1,326 moves judged, every one read. 133 stops: 130 confirmed as
      a mistake or worse, 3 smaller, **no false alarm**. 299 shown
      without a stop, none of them a blunder. 894 let pass: no
      blunder, 8 mistakes. The deeper look let 27 moves off, one
      wrongly. The better move was not near enough the best 5 times.
      126 puzzles: 2 weak answers, 3 weak alternatives. 0 of 2 mate
      claims wrong. Of 342 sentences about material, 8 were flagged,
      and of 204 about what a move is for, 8. Read one by one, most
      are the checker being stricter than the sentence (a piece "out
      of danger" that is later traded evenly, a threat judged with a
      free move the other side never gets) or positions already lost;
      two were real and became a rule (`takenElsewhere`), and one is
      true on its square and loses to a mate two moves on, which is
      past what this counts. A further 12 games after that rule: 77 stops, 76 confirmed, 1 smaller, no false alarm,
      no blunder let pass; 3 of 151 and 4 of 84 flagged, none of them
      wrong on reading. A verdict took 0.5 to 1.8 seconds in the
      sandbox. Earlier runs are how the other rules were found: a
      stop on a quiet endgame that was not a mistake (hence the second
      look), four blunders shown without a stop because only the
      better move had a reason (hence `clear` counts that), and the
      fork and in-check clauses of "what a move is for".
    - The limit is the same as the review's: one square, one move, one
      reply. A piece that is "threatened" and cannot in fact be taken
      because of a pin or a mate two moves on will still be called
      threatened.
  - **"Is it working?"** (`playProgress`, the Play page, from two rated
    games on): the rating, and two counts over the last five rated
    games against the five before, costly moves (the review's verdicts)
    and "one-move mistakes", the moves a one-move look would have
    stopped (`gameSlips`, stored on
    the game as `sl`). Numbers only, no praise and no scolding; the
    rating is the one number allowed to fall. Practice games are left
    out of all three.
  - The pure part (bots, Elo, ranks, the review rules) sits between
    `PLAY-CORE-BEGIN` and `PLAY-CORE-END` with no DOM and no engine in
    it, so `tools/check.mjs` and `tools/chess-bots.mjs` load exactly what
    the app runs. `Chess.san`, `fen` and the draw rules were checked
    against python-chess on 99,652 positions, and `seeMove` against an
    independent exchange counter on 66,416 moves, with no differences.
  - **Cannot be tested here:** a real iPhone. The engine needs iOS 16 or
    later (WebAssembly in a worker); Chromium is the only browser in the
    sandbox. A device that cannot load it gets a plain message and a
    retry, not a spinner.
- **Sessions come in rounds** (`roundSize`, default 30, `roundOf`). A round
  is the top slice of the due pile in priority order plus a few new items;
  the rest waits. "Everything due" restores the old single pile.
- **Quick rounds, from the lesson style the user found most effective
  (Duolingo's).** An ordinary session of 8+ steps gets a matching-pairs
  round a few steps in (a second one in a long session) and ends on a
  say-the-words deck (`practiceRounds`, on by default; off for chess pairs
  via `COURSE.pairs: false`, no deck where `noSpeaking`). Pairs: five
  meanings against five words, sounds over the Korean, each word read out
  when tapped. Deck: an English word, say it, the card turns to the answer —
  by itself if the recogniser hears it clearly (`SAY_CLEAR`), otherwise an
  honest "got it / not yet" — then a summary list. Both draw on the words
  this session just showed (`sess.seenIds`), skip themselves when fewer
  than three words are available, and are practice: no card, no grade,
  nothing told to the scheduler. Missed cards are requeued in front of the
  deck so it stays the finale.
- **Sounds over the tiles.** With romanisation on, every Korean tile — the
  sentence builder's and the writing rung's chunks — carries its sound
  above it, decoys included, so it gives nothing about which belong. The
  syllable-by-syllable turn stays bare: reading Hangul is that turn's job.
  Tile sounds use `spokenRom` (as said: 합니다 → ham-ni-da); `romanizeHangul`
  stays block-by-block because the reading card grades against it.
- **Reading a word is a tap, not typing.** The Korean `read` rung offers
  four readings that differ by one letter (`readChoices`) unless
  `typedInput` is `keyboard`. After any answer the Continue button is
  scrolled into view, and the next card opens at the top.
- **Abandoning a session is not finishing it.** No perfect, no celebration, no
  bonus — but the answers already given still count, because they were real
  retrievals and deleting them costs real memory.
- **Palettes recolour the accent only.** `--good` and `--bad` stay fixed in
  every theme; right and wrong must not change colour.
- **The collection must stay honest.** No real money — coins come only from
  studying. Drop rates are printed on screen, duplicates always refund, and
  pity counters guarantee an epic within 10 eggs and a legendary within 25.
  Nothing a character grants affects difficulty or scheduling; it is paint,
  a palette and a particle colour.
- **No third-party requests.** Same-origin only. The single exception is
  pronunciation checking, which is opt-in, off by default, and labelled as
  sending audio to the browser's speech service.

## Tactile feel — the lip

Buttons, answer options, tiles and the mic sit on a solid 4px lip
(`--lip`, coloured by `--lip-c`) and travel down onto it when pressed; a
used build tile leaves an empty slot. The answer panel is tinted green or
red with a Continue button in the verdict's colour; it uses `--good` and
`--bad`, never the accent. The session bar moves the moment an answer lands
(drawn at `sess.barPct`, grown in `afterRender`), sparks at its head on a
good answer and turns gold from a five-answer streak. The finish screen
counts its numbers up (`countUp`) and deals its stat cards in. All of it
stops under reduced motion and the app's own effects-off setting. A new
`.btn` rule that sets `box-shadow` will silently remove the lip — set
`--lip-c` instead.

## Animated characters

Each of the 20 Korean characters has a looping celebration in
`icons/anim/<id>.webp` (16 frames at 80ms, 384px, transparent), made with
Higgsfield's GPT Image 2.6 native GIF output from the character's portrait
as the reference, then converted to animated WebP. `charImg()` serves the
loop where one exists (`ANIMATED_CHARS`) and the still portrait under
reduced motion, effects off, or if the loop fails to load. They play on the
egg reveal and above the ring on the finish screen (the equipped character);
the collection grid stays on stills, since twenty loops at once is heavy.
Recipe: `quality: high`, `output_format: gif`, `background: transparent`,
`size: 384x384`, `frame_count: 16`, `frame_duration_ms: 80`, the portrait's
job id as `image_references`, and a prompt that describes one celebratory
motion and says it "returns to the starting pose so the loop is seamless".
About 1.25 credits each. A video model (Seedance) also works but is ~10x the
price, has no alpha (needs a green screen) and lets the character leave the
frame; the GIF route was better for the common-to-epic tiers.

### Legendary and up: the full animation is the perk

The six legendary, mythical and secret characters (`PREMIUM_CHARS`) get a
smoother, longer loop in `icons/anim-premium/<id>.webp` (48 frames at 83ms,
288px, transparent) — the user asked for it as a perk of the rare tiers.
`charImg()` serves premium → basic loop → still, stepping down on a load
error, and the still under reduced motion or effects off. The reveal tags it
"✦ Full animation" and draws it larger (`.rv-art.prem`), the finish screen
gives it 160px (`.dh-char.prem`), and the Legendary/Mythical/Secret headings
in the collection say so. It is paint, like everything a character grants.

Recipe (Seedance, ~12 credits each, which the account's Seedance cashback
has covered — check that jobs_wait reports "paid with … cashback"):

1. Compose a 720×720 #00FF00 frame with the transparent portrait at 64% of
   the frame, centred, 10px low; upload it (`media_upload`, PUT, confirm).
2. `seedance_2_5`, `mode: omni_reference`, 4s, 480p, 1:1, no audio, the frame
   as both `start_image` and `end_image`. Prompt: 2D cartoon sticker
   animation of this exact character, one celebratory motion, "settles back to
   the starting pose so the loop is seamless", static camera, "stays fully
   inside the frame", no shadow or ground, "nothing green on the character",
   flat pure green background throughout.
3. `python3 tools/premium-anim.py clip.mp4 icons/anim-premium/<id>.webp` —
   keys the green, despills (semi-transparent glow is re-warmed, not left
   olive), crops every character to the same window, feathers the edges and
   crossfades the last half-second into frame 0 so the loop closes even when
   sparkles are still in the air. `--hard` for fire, `--mist` for smoke that
   muddies the light theme, `--crop=400` for a portrait drawn small
   (Jeongeum). Check every clip on both a dark and a light background.

## The FX canvas — four rules learned the hard way

`#fxlayer` is a full-screen canvas that a bug made pile confetti along the
bottom edge of the phone. Each of these was independently enough to cause it:

- **Clear the whole backing store, in device pixels.** `clearRect` in CSS units
  against a live `window.innerHeight` leaves the strip past it unwiped whenever
  the viewport has moved since the bitmap was sized, and particles crossing it
  paint on top of the previous frame forever.
- **Size the layer from its own box, not from `innerHeight`.** A fixed element
  on iOS occupies the *large* viewport — the height with the toolbar hidden —
  which `innerHeight` under-reports while the toolbar is up. CSS pins the layer
  with `100lvh`; JS measures the layer and matches the bitmap to it.
- **A canvas is a replaced element.** With `width: auto` it takes its width from
  the bitmap's aspect ratio instead of from `inset`, so the box chases its own
  backing store. Both dimensions must be stated in CSS.
- **Step by elapsed time, never per frame.** `+= 1/60` runs at double speed on a
  120Hz phone. Cap the step (1/15s) so a skipped frame nudges the simulation on
  instead of teleporting the whole field.

Off-screen particles get culled, and hiding the tab clears the field — a
backgrounded phone must not come back to confetti frozen in mid-air.

## Known platform ceiling

**Speech recognition on an iPhone.** Safari tabs have `webkitSpeechRecognition`;
an app opened from the home screen is usually refused it, or starts and never
returns a result (WebKit bugs 225298, 321436). `Voice.srDead` retires it for
the session and the speaking card falls back to hear-both-and-judge. Do not
promise automatic pronunciation checking on the installed iPhone app, and do
not fake a verdict from loudness. A bundled on-device recogniser would be the
only real fix and is tens of megabytes.

iOS Safari exposes only the voices that shipped with the system to
`speechSynthesis`. Downloadable Enhanced/Premium Korean voices work in
VoiceOver and Apple's apps but are invisible to web pages, and every iPhone
browser is Safari underneath. Do not write instructions telling iPhone users to
download a better voice — it cannot help. Recorded audio is the only real fix,
and the conversations now have it; vocabulary and practice sentences still use
the system voice.
