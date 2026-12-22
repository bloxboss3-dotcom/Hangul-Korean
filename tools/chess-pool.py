"""Build data/chess-puzzles.json, the chess course's puzzle pools, from the
Lichess puzzle database.

    pip install chess
    curl -O https://database.lichess.org/lichess_db_puzzle.csv.zst     # ~310 MB
    zstd -dc lichess_db_puzzle.csv.zst | python3 tools/chess-pool.py data/chess-puzzles.json

The database is released under CC0 ("use them for research, commercial
purpose, publication, anything you like"). Every puzzle in it was found in a
real game and checked by Stockfish so that each of the solver's moves is the
only good one; the exception is a mate in one, where any mating move counts,
and the app accepts any.

What this script does with it:
  * keeps well-liked, well-tested puzzles (popularity, plays, a settled rating)
  * drops anything the board cannot ask for: a solution longer than four of
    your moves, or one that needs a promotion to anything but a queen
  * sorts each puzzle into ONE pool, the most specific idea it shows
  * fills each pool evenly across the rating ladder, easy to hard, so a pool
    can be cut into lessons that get harder
  * replays every line with python-chess and writes the position you are shown
    (after the opponent's move), that move, your line, the rating, whether it
    ends in mate, and the Lichess id

Row format, '|' separated:  fen(4 fields) | opponent's move | line | rating | mate 0/1 | id
tools/check.mjs replays every row through the app's own rules code."""
import sys, csv, json, random, collections
import chess

random.seed(20261222)

# pool key -> how a puzzle qualifies. Order is priority: a puzzle goes to the
# first pool it fits, so the specific ideas are listed before the general ones.
T = lambda *names: (lambda themes, opening: any(n in themes for n in names))
O = lambda tag: (lambda themes, opening: tag in opening)
POOLS = [
    ('bodenMate', T('bodenMate')), ('doubleBishopMate', T('doubleBishopMate')),
    ('arabianMate', T('arabianMate')), ('anastasiaMate', T('anastasiaMate')),
    ('hookMate', T('hookMate')), ('dovetailMate', T('dovetailMate')),
    ('smotheredMate', T('smotheredMate')), ('backRankMate', T('backRankMate')),
    ('doubleCheck', T('doubleCheck')), ('zugzwang', T('zugzwang')),
    ('interference', T('interference')), ('clearance', T('clearance')),
    ('xRayAttack', T('xRayAttack')), ('intermezzo', T('intermezzo')),
    ('trappedPiece', T('trappedPiece')), ('capturingDefender', T('capturingDefender')),
    ('attraction', T('attraction')), ('deflection', T('deflection')),
    ('quietMove', T('quietMove')), ('defensiveMove', T('defensiveMove')),
    ('attackingF2F7', T('attackingF2F7')),
    ('promotion', T('promotion')), ('advancedPawn', T('advancedPawn')),
    ('skewer', T('skewer')), ('discoveredAttack', T('discoveredAttack')),
    ('pin', T('pin')), ('fork', T('fork')), ('hangingPiece', T('hangingPiece')),
    ('pawnEndgame', T('pawnEndgame')), ('rookEndgame', T('rookEndgame')), ('queenEndgame', T('queenEndgame')),
    ('italian', O('Italian_Game')), ('ruylopez', O('Ruy_Lopez')), ('sicilian', O('Sicilian_Defense')),
    ('mateIn1', T('mateIn1')), ('mateIn2', T('mateIn2')), ('mateIn3', T('mateIn3')),
    ('exposedKing', T('exposedKing')), ('kingsideAttack', T('kingsideAttack')),
    ('sacrifice', T('sacrifice')), ('opening', T('opening')),
]
# The rating ladder: (upper bound, how many of each pool to take from the band).
BANDS = [(650, 26), (800, 30), (950, 30), (1100, 30), (1250, 28), (1400, 24), (1600, 22), (1800, 16), (2100, 10)]
TARGET = sum(n for _, n in BANDS)
CAND = 260                       # candidates kept per pool per band while reading


def band_of(r):
    for i, (hi, _) in enumerate(BANDS):
        if r < hi: return i
    return None


def main(out):
    cand = collections.defaultdict(lambda: [[] for _ in BANDS])
    seen = collections.defaultdict(lambda: [0] * len(BANDS))
    rows = kept = 0
    for row in csv.DictReader(sys.stdin):
        rows += 1
        try:
            rating, dev, pop, plays = int(row['Rating']), int(row['RatingDeviation']), int(row['Popularity']), int(row['NbPlays'])
        except ValueError:
            continue
        if pop < 88 or plays < 400 or dev > 95: continue
        b = band_of(rating)
        if b is None: continue
        moves = row['Moves'].split()
        if len(moves) < 2 or len(moves) > 8 or len(moves) % 2: continue
        # your moves are the odd ones; a promotion to anything but a queen cannot be asked for
        if any(len(m) == 5 and m[4] != 'q' for m in moves[1::2]): continue
        themes, opening = set(row['Themes'].split()), row.get('OpeningTags', '') or ''
        for key, fits in POOLS:
            if not fits(themes, opening): continue
            # reservoir sampling, so a pool is a fair sample of the whole file
            seen[key][b] += 1
            item = (row['PuzzleId'], row['FEN'], moves, rating, pop)
            if len(cand[key][b]) < CAND: cand[key][b].append(item)
            else:
                j = random.randrange(seen[key][b])
                if j < CAND: cand[key][b][j] = item
            kept += 1
    print(f'read {rows:,} puzzles, {kept:,} candidate placements', file=sys.stderr)

    used, pools, report = set(), {}, []
    for key, _ in POOLS:
        chosen, short = [], 0
        for b, (_, want) in enumerate(BANDS):
            want += short
            got = 0
            for pid, fen, moves, rating, pop in sorted(cand[key][b], key=lambda x: -x[4]):
                if got >= want: break
                if pid in used: continue
                board = chess.Board(fen)
                try:
                    pre = chess.Move.from_uci(moves[0])
                    if pre not in board.legal_moves: continue
                    board.push(pre)
                    shown = ' '.join(board.fen(en_passant='fen').split()[:4])
                    ok = True
                    for u in moves[1:]:
                        m = chess.Move.from_uci(u)
                        if m not in board.legal_moves: ok = False; break
                        board.push(m)
                    if not ok: continue
                except Exception:
                    continue
                used.add(pid)
                chosen.append((rating, f"{shown}|{moves[0]}|{' '.join(moves[1:])}|{rating}|{1 if board.is_checkmate() else 0}|{pid}"))
                got += 1
            short = want - got           # a band that came up short passes its quota up the ladder
        chosen.sort(key=lambda x: x[0])
        pools[key] = [r for _, r in chosen]
        rs = [r for r, _ in chosen]
        report.append(f'{key:18} {len(chosen):4}   ratings {rs[0] if rs else "-"}–{rs[-1] if rs else "-"}   median {rs[len(rs)//2] if rs else "-"}')
    print('\n'.join(report), file=sys.stderr)
    total = sum(len(v) for v in pools.values())
    data = {'v': 1, 'source': 'Lichess puzzle database, database.lichess.org, CC0', 'count': total, 'pools': pools}
    with open(out, 'w') as f:
        json.dump(data, f, separators=(',', ':'))
    print(f'{total:,} puzzles in {len(pools)} pools -> {out}', file=sys.stderr)


main(sys.argv[1])
