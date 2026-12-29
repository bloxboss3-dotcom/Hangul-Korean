"""Build data/chess-setups.json: two-move puzzles chosen to teach how a
strong move is set up.

A puzzle shows the winning move already sitting there. These are picked for
the move BEFORE it: the first move changes one thing (pulls a piece onto a
square, takes or drags away a guard, clears a line, makes a second threat)
and the second move is the blow that now works. The app works out which,
on the board, and says so; this tool only chooses positions where it can.

    pip install chess
    curl -O https://database.lichess.org/lichess_db_puzzle.csv.zst
    zstd -dc lichess_db_puzzle.csv.zst | python3 tools/chess-setup.py extract two.jsonl
    node tools/chess-setup.mjs classify two.jsonl > classified.jsonl
    python3 tools/chess-setup.py choose picked.jsonl classified.jsonl
    python3 tools/chess-setup.py verify picked.jsonl verified.jsonl 16
    python3 tools/chess-setup.py build data/chess-setups.json verified.jsonl 150 faulted.txt
    node tools/chess-setup.mjs stories data/chess-setups.json > stories.jsonl
    python3 tools/chess-setup.py audit stories.jsonl faulted.txt   # the sentences, checked a second way
    (repeat the last three until the audit finds nothing: a faulted row is left out and replaced)

STOCKFISH names the engine binary if it is not on the path.

Who decides what:

  extract   keeps well-liked, well-tested puzzles from the Lichess puzzle
            database (CC0) that are exactly two of your moves long.
  classify  (tools/chess-setup.mjs) runs the APP'S OWN reader (setupStory in
            index.html) over each. A puzzle stays only if the app can name
            the blow at the end and say, as a fact about squares, what the
            first move changed to make it work.
  choose    takes the best-liked of each kind across the rating ladder,
            more than are needed.
  verify    Stockfish looks at each again: the first move has to be the best
            by a clear margin (so no good move is marked wrong, and the blow
            played a move early really is worse), and so does the second.
  build     150 positions for each of the four things that can stand in the
            way, easy to hard.
  audit     re-derives every claim in every sentence with python-chess, a
            different rules library from the one the app uses. It counts
            exchanges with legal moves, so it sees a pinned piece that cannot
            take back, which the app's count on one square does not. A row it
            faults is written to faulted.txt and left out of the next build.

Row format, '|' separated:
  fen(4 fields) | their move | your line | rating | mate 0/1 | id | lesson 1-4
tools/check.mjs replays every row and checks the app still reads it the same way."""
import sys, os, csv, json, math, collections
import chess

BANDS = [(850, 16), (1000, 30), (1150, 30), (1300, 26), (1450, 22), (1600, 14), (1800, 12)]   # 150 a lesson
# the four things that can stand in the way, and how each lesson is mixed
MIX = {1: {'lure': .44, 'chase': .36, 'block': .20}, 2: {'remove': .5, 'deflect': .5}, 3: {'clear': .5, 'unblock': .5}, 4: {'two': 1.0}}
# a check, a check, mate is a mate in two, which has its own lessons: here it is kept to a share
MATE_CAP = {'lure': .5, 'chase': .3, 'block': .3, 'remove': .35, 'deflect': .35, 'clear': .4, 'unblock': .4, 'two': 1.0}
WIN = lambda cp: 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def band_of(r):
    for i, (hi, _) in enumerate(BANDS):
        if r < hi: return i
    return None


def extract(out):
    f = open(out, 'w'); n = kept = 0
    for row in csv.DictReader(sys.stdin):
        n += 1
        try: rating, dev, pop, plays = int(row['Rating']), int(row['RatingDeviation']), int(row['Popularity']), int(row['NbPlays'])
        except ValueError: continue
        if pop < 88 or plays < 400 or dev > 95 or rating >= 1900: continue
        moves = row['Moves'].split()
        if len(moves) != 4: continue
        if any(len(m) == 5 and m[4] != 'q' for m in moves[1::2]): continue        # the board asks for a queen only
        b = chess.Board(row['FEN'])
        try:
            b.push(chess.Move.from_uci(moves[0])); fen = ' '.join(b.fen(en_passant='fen').split()[:4])
            for u in moves[1:]:
                m = chess.Move.from_uci(u)
                if m not in b.legal_moves: raise ValueError(u)
                b.push(m)
        except Exception: continue
        kept += 1
        f.write(json.dumps({'id': row['PuzzleId'], 'fen': fen, 'pre': moves[0], 'line': moves[1:], 'r': rating, 'pop': pop, 'plays': plays, 'mate': b.is_checkmate()}) + '\n')
    print(f'{n:,} puzzles read, {kept:,} two-move ones kept', file=sys.stderr)


def pick(rows, per_lesson, skip=()):
    scale = per_lesson / 150.0
    by = collections.defaultdict(list)
    for r in rows:
        b = band_of(r['r'])
        if b is None or r.get('vague') or r['id'] in skip: continue
        by[(r['g'], r['kind'], b)].append(r)
    out = []
    for g in sorted(MIX):
        for kind, share in MIX[g].items():
            short = 0.0
            for b, (_, n) in enumerate(BANDS):
                want = n * share * scale + short
                k = int(want + 0.5)
                c = sorted(by[(g, kind, b)], key=lambda r: (-r['pop'], -r['plays'], r['id']))
                mates, others = [x for x in c if x['strike'] == 'mate'], [x for x in c if x['strike'] != 'mate']
                nm = min(len(mates), int(k * MATE_CAP[kind] + 0.5))
                no = min(len(others), k - nm)
                nm = min(len(mates), k - no)                 # where the others run out, mates fill the place
                got = others[:no] + mates[:nm]
                out += got
                short = want - len(got)                      # a band that came up short passes its share up the ladder
    return out


def load(f): return [json.loads(l) for l in open(f) if l.strip()]


def choose(out, classified, per_lesson=200):
    skip = set()
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'chess-puzzles.json')
    if os.path.exists(here):                                 # a position already in another pool is not shown twice
        for rows in json.load(open(here))['pools'].values(): skip.update(r.split('|')[5] for r in rows)
    rows = pick(load(classified), per_lesson, skip)
    with open(out, 'w') as f:
        for r in rows: f.write(json.dumps(r) + '\n')
    print(f'{len(rows)} chosen for a second look', collections.Counter((r['g'], r['kind']) for r in rows), file=sys.stderr)


def verify(inp, out, depth=16, part=0, parts=1):
    """Stockfish on each position, and on the position before the second move.
    A move is the answer only if nothing else comes within ten points of the
    chance of winning it gives (the review's line for a mistake), or it is
    mate and nothing else is."""
    import chess.engine
    eng = chess.engine.SimpleEngine.popen_uci(os.environ.get('STOCKFISH', 'stockfish'))
    eng.configure({'Threads': 1, 'Hash': 128})
    rows = load(inp)[part::parts]
    f = open(out, 'w'); ok = 0; why = collections.Counter()
    def look(board, want):
        infos = eng.analyse(board, chess.engine.Limit(depth=depth), multipv=3)
        sc = lambda i: i['score'].pov(board.turn)
        best = infos[0]
        if best['pv'][0] != want:
            # a second mate of the same length is as good, and the app accepts any mating move at the end
            return 'not the best move'
        if len(infos) < 2: return ''
        a, b = sc(best), sc(infos[1])
        if a.is_mate():
            return '' if a.mate() > 0 and not (b.is_mate() and b.mate() > 0) else 'another mate'
        if b.is_mate(): return 'not clear'
        return '' if WIN(a.score()) - WIN(b.score()) >= 10 and a.score() >= 150 else 'not clear'
    for n, r in enumerate(rows):
        b = chess.Board(r['fen'] + ' 0 1'); m1, r1, m2 = [chess.Move.from_uci(u) for u in r['line']]
        bad = look(b, m1)
        if not bad:
            b.push(m1); b.push(r1)
            after = b.copy(); after.push(m2)
            if not after.is_checkmate():                    # any mating move is taken at the end, so nothing to prove there
                bad = look(b, m2)
                if bad: bad = 'second move: ' + bad
        why[bad or 'passed'] += 1
        if not bad: ok += 1; f.write(json.dumps(r) + '\n'); f.flush()
        if n % 50 == 49: print(f'part {part}: {n + 1}/{len(rows)}, {ok} passed', file=sys.stderr)
    eng.quit()
    print(f'part {part}: {len(rows)} looked at, {ok} passed', dict(why), file=sys.stderr)


def build(out, verified, per_lesson=150, skipfile=None):
    # ids the audit faulted on an earlier pass are left out, and the next-best row takes the place
    skip = set(open(skipfile).read().split()) if skipfile and os.path.exists(skipfile) else set()
    rows = pick(load(verified), per_lesson, skip)
    rows.sort(key=lambda r: (r['r'], r['id']))
    lines = [f"{r['fen']}|{r['pre']}|{' '.join(r['line'])}|{r['r']}|{1 if r['mate'] else 0}|{r['id']}|{r['g']}" for r in rows]
    data = {'v': 1, 'source': 'Lichess puzzle database, database.lichess.org, CC0', 'count': len(lines), 'pools': {'setup': lines}}
    with open(out, 'w') as f: json.dump(data, f, separators=(',', ':'))
    c = collections.Counter((r['g'], r['kind']) for r in rows); s = collections.Counter((r['g'], r['strike']) for r in rows)
    for g in sorted(MIX):
        rs = sorted(r['r'] for r in rows if r['g'] == g)
        print(f'lesson {g}: {len(rs)} positions, ratings {rs[0]}-{rs[-1]}, median {rs[len(rs) // 2]};', {k[1]: v for k, v in c.items() if k[0] == g}, {k[1]: v for k, v in s.items() if k[0] == g}, file=sys.stderr)
    print(f'{len(lines)} positions -> {out}', file=sys.stderr)


# ---- the audit: every claim in every sentence, worked out again with python-chess ----
NAME = {'p': chess.PAWN, 'n': chess.KNIGHT, 'b': chess.BISHOP, 'r': chess.ROOK, 'q': chess.QUEEN, 'k': chess.KING}
WORD = {'p': 'pawn', 'n': 'knight', 'b': 'bishop', 'r': 'rook', 'q': 'queen', 'k': 'king'}


def between(a, b, x):
    return x in chess.SquareSet(chess.between(a, b))


def attacks(board, frm, to):
    """Does the piece on frm attack to? Pins do not matter here, as in the app."""
    return to in board.attacks(frm)


VAL = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}


def see(board, move):
    """What a capture wins on its square once both sides have taken back for
    as long as it pays, cheapest piece first. Written apart from the app's
    seeMove so the two can disagree."""
    to = move.to_square
    if board.is_en_passant(move): first = 1
    else:
        p = board.piece_at(to); first = VAL[p.piece_type] if p else 0
    if move.promotion: first += 8
    b = board.copy(stack=False); b.push(move)
    def best(b):
        # the side to move may take back with its cheapest piece, or stop
        cands = [m for m in b.legal_moves if m.to_square == to and b.is_capture(m) and not b.is_en_passant(m)]
        if not cands: return 0
        m = min(cands, key=lambda m: VAL[b.piece_at(m.from_square).piece_type])
        gain = VAL[b.piece_at(to).piece_type] + (8 if m.promotion else 0)
        c = b.copy(stack=False); c.push(m)
        return max(0, gain - best(c))
    return first - best(b)


def audit(stories, badfile=None):
    rows = load(stories); bad = []; n = collections.Counter()
    for s in rows:
        P0 = chess.Board(s['fen'] + ' 0 1'); us = P0.turn; them = not us
        m1, r1, m2 = [chess.Move.from_uci(u) for u in s['line']]
        P1 = P0.copy(); P1.push(m1); P2 = P1.copy(); P2.push(r1); P3 = P2.copy(); P3.push(m2)
        land = m2.to_square; k = s['kind']; n[k] += 1
        say = lambda msg: bad.append((s['pool'], s['id'], k, msg))
        sq = chess.parse_square(s['sq']) if s['sq'] else None
        frm = chess.parse_square(s['from']) if s['from'] else None
        # the written moves are the moves
        if [P0.san(m1), P1.san(r1), P2.san(m2)] != s['san']: say('the written moves differ')
        # the strike
        st = s['strike']; hit = [chess.parse_square(x) for x in s['hit']]
        mover = P3.piece_at(land)
        if st == 'mate':
            if not P3.is_checkmate(): say('not mate')
            if hit != [P3.king(them)]: say('the mated king is somewhere else')
        elif st == 'take':
            v = P2.piece_at(land)
            if P2.is_en_passant(m2): v = chess.Piece(chess.PAWN, them)
            if not v or v.color != them or v.piece_type != NAME[s['a']]: say('nothing of that kind is taken')
        elif st == 'fork':
            for h in hit:
                p = P3.piece_at(h)
                if not p or p.color != them or not attacks(P3, land, h): say('the fork does not hit ' + chess.square_name(h))
            if sorted(WORD[P3.piece_at(h).symbol().lower()] for h in hit if P3.piece_at(h)) != sorted([WORD[s['a']], WORD[s['b']]]): say('the forked pieces are named wrongly')
        elif st in ('pin', 'skewer'):
            a, b2 = hit
            if not (attacks(P3, land, a) and between(land, b2, a) and all(P3.piece_at(x) is None for x in chess.SquareSet(chess.between(a, b2)))): say('the two pieces are not in a row behind one another')
            if any(not P3.piece_at(h) or P3.piece_at(h).color != them for h in hit): say('not their pieces')
        elif st == 'discover':
            t = hit[0]
            if not any(attacks(P3, f, t) and not attacks(P2, f, t) for f in chess.SquareSet(P3.occupied_co[us]) if f != land): say('nothing is uncovered')
        elif st == 'promote':
            if not m2.promotion: say('no promotion')
        # how it was set up
        took = r1.to_square == m1.to_square
        check1 = P1.is_check()
        attacked = attacks(P1, m1.to_square, r1.from_square) and not attacks(P0, m1.from_square, r1.from_square)
        moved = P1.piece_at(r1.from_square)
        if k in ('lure', 'chase', 'block'):
            if r1.to_square != sq or WORD[moved.symbol().lower()] != WORD[s['piece']]: say('the piece or the square is wrong')
            if sq not in hit + [land]: say('the strike does not hit that square')
            if k == 'lure' and not (took and P1.is_capture(r1)): say('nothing was taken there')
            # out of check by neither a king move nor a capture: that is a block (it may give check itself)
            if k == 'block' and not (check1 and moved.piece_type != chess.KING and not P1.is_capture(r1)): say('it did not block a check')
            if k == 'chase' and not (check1 and moved.piece_type == chess.KING): say('the king was not driven there by a check')
        elif k == 'deflect':
            if r1.from_square != frm or land != sq: say('the squares are wrong')
            if not (attacks(P0, frm, land) and attacks(P1, frm, land)): say('it was not guarding that square')
            if attacks(P2, r1.to_square, land): say('it still guards that square')
            if not (took or check1 or attacked): say('nothing made it move')
        elif k == 'remove':
            if m1.to_square != frm or land != sq or not P0.is_capture(m1): say('nothing was taken')
            elif not attacks(P0, frm, land): say('the piece taken was not guarding that square')
            elif WORD[P0.piece_at(frm).symbol().lower()] != WORD[s['piece']]: say('the piece taken is named wrongly')
        elif k == 'unblock':
            if r1.from_square != frm or not between(m2.from_square, land, frm): say('it was not on the line')
            if P0.piece_at(m2.from_square) != P2.piece_at(m2.from_square): say('the striking piece was not in place')
        elif k == 'clear':
            if m1.from_square != frm or not (frm == land or between(m2.from_square, land, frm)): say('it was not in the way')
        elif k == 'two':
            for key in ('mine', 'other'):
                t = s[key]; x = chess.Move.from_uci(t['u'])
                B = P1.copy(); B.turn = us; B.ep_square = None
                if x not in B.legal_moves: say(key + ' threat is not playable'); continue
                C = B.copy(); C.push(x)
                if t['mate'] != C.is_checkmate(): say(key + ' threat: mate or not is wrong')
                if not t['mate'] and not B.is_capture(x): say(key + ' threat takes nothing')
            if s['mine']['u'][:4] != s['line'][2][:4]: say('the threat carried out is not the second move')
            o = chess.Move.from_uci(s['other']['u'])
            if o in P2.legal_moves:
                C = P2.copy(); C.push(o)
                if s['other']['mate'] and C.is_checkmate(): say('the first threat was not answered')
        if k in ('deflect', 'remove', 'unblock', 'clear'):
            if P0.piece_at(m2.from_square) != P2.piece_at(m2.from_square): say('the striking piece was not in place')
        if k in ('deflect', 'remove'):
            # the striker already bears on the square, and with the guard lifted off the same blow works at the start
            B = P0.copy(); B.remove_piece_at(frm); B.ep_square = None
            if land not in P0.attacks(m2.from_square): say('the striker does not bear on the square')
            elif m2 not in B.legal_moves: say('even without the guard the strike cannot be played')
            else:
                gain0 = see(P0, m2) if P0.is_legal(m2) else None
                C = B.copy(); C.push(m2)
                if st == 'mate' and not C.is_checkmate(): say('without the guard it is still not mate')
                if st == 'take' and see(B, m2) < 2: say('without the guard the capture still wins nothing')
                if st == 'take' and gain0 is not None and gain0 >= 2: say('the capture already won material with the guard there')
        if k in ('unblock', 'clear'):
            mid = [x for x in chess.SquareSet(chess.between(m2.from_square, land)) if P0.piece_at(x)] if land in chess.SquareSet(chess.BB_RANK_ATTACKS[m2.from_square][0] | chess.BB_FILE_ATTACKS[m2.from_square][0] | chess.BB_DIAG_ATTACKS[m2.from_square][0]) else []
            if not (mid == [frm] or (k == 'clear' and frm == land and not mid)): say('it was not the one piece in the way')
            # and with it lifted off, the same blow works at the start
            B = P0.copy(); B.remove_piece_at(frm); B.ep_square = None
            if m2 not in B.legal_moves: say('even with the line clear the strike cannot be played')
            else:
                C = B.copy(); C.push(m2)
                if st == 'mate' and not C.is_checkmate(): say('with the line clear it is still not mate')
                if st == 'take' and see(B, m2) < 2: say('with the line clear the capture still wins nothing')
        if st == 'take' and 'for nothing' in s['told']:
            v = 1 if P2.is_en_passant(m2) else VAL[P2.piece_at(land).piece_type]
            if see(P2, m2) < v: say('"for nothing": something takes back and comes out ahead')
        if st == 'take' and 'wins the' in s['told'] and ' for a ' in s['told']:
            if see(P2, m2) != VAL[P2.piece_at(land).piece_type] - VAL[P2.piece_at(m2.from_square).piece_type]: say('"wins X for a Y": the exchange counts differently')
        if k in ('deflect', 'remove') and s['only']:
            B = P0.copy(); B.remove_piece_at(frm)
            if B.attackers(them, land): say('"only" guard: something else guards it too')
        # "not there yet"
        if P0.is_legal(m2) and st == 'mate':
            B = P0.copy(); B.push(m2)
            if B.is_checkmate(): say('it was mate at once')
    kinds = ', '.join(f'{v} {k}' for k, v in sorted(n.items(), key=lambda x: -x[1]))
    print(f'{len(rows)} stories checked ({kinds}); {len(bad)} claims did not hold, in {len(set(b[1] for b in bad))} positions')
    for b in bad[:40]: print('  ', b)
    if badfile:
        with open(badfile, 'a') as f: f.write(''.join(i + '\n' for i in sorted(set(b[1] for b in bad))))
    return 1 if bad else 0


if __name__ == '__main__':
    a = sys.argv[1:]
    if a[:1] == ['extract']: extract(a[1])
    elif a[:1] == ['choose']: choose(a[1], a[2], int(a[3]) if len(a) > 3 else 200)
    elif a[:1] == ['verify']: verify(a[1], a[2], int(a[3]) if len(a) > 3 else 16, int(a[4]) if len(a) > 4 else 0, int(a[5]) if len(a) > 5 else 1)
    elif a[:1] == ['build']: build(a[1], a[2], int(a[3]) if len(a) > 3 else 150, a[4] if len(a) > 4 else None)
    elif a[:1] == ['audit']: sys.exit(audit(a[1], a[2] if len(a) > 2 else None))
    else: print(__doc__)
