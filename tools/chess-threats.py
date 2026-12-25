"""Build data/chess-threats.json: positions from real games where the other
side has just made a threat, and the job is to play a move that is safe.

The Lichess puzzles ask for a winning move. Almost none asks the question
a beginner loses most games to: "what did that move threaten?"
These positions ask it. They are cut from rated games between weaker players
in the Lichess game database (CC0), not composed.

    pip install chess numpy
    curl -O https://database.lichess.org/standard/lichess_db_standard_rated_2013-01.pgn.zst
    python3 tools/chess-threats.py extract cand.jsonl games.jsonl *.pgn.zst
    node tools/chess-threats.mjs classify cand.jsonl > classified.jsonl
    python3 tools/chess-threats.py verify classified.jsonl verified.jsonl 11
    python3 tools/chess-threats.py choose picked.jsonl 1000 classified.jsonl verified.jsonl [hard.jsonl ...]
    python3 tools/chess-threats.py verify picked.jsonl deep.jsonl 14
    python3 tools/chess-threats.py build data/chess-threats.json 800 deep.jsonl
    python3 tools/chess-threats.py audit data/chess-threats.json 300 16      # mark it against a deeper search
    node tools/chess-threats.mjs games games.jsonl                           # how those games were lost, for the record

STOCKFISH names the engine binary if it is not on the path.

The steps, and who decides what:

  extract   walks the games and keeps positions where a quiet move has just
            been played, the side to move is not in check, material is about
            level, and something is loosely under attack. It also records
            what the human actually played there, and their rating.
  classify  (tools/chess-threats.mjs) runs the APP'S OWN one-move look
            (moveRisk in index.html) over every legal move. A position stays
            only if the last move made a new threat (a capture that wins two
            points or more, or mate in one), most legal moves walk into it,
            and at least one does not. Using the app's code here is the point:
            when a learner plays a losing move, the app names what gets taken
            with that same function, so it must agree with the answer key.
  verify    Stockfish scores every legal move, and the moves are sorted by
            the measure the app's game review uses (see judge). A move that
            walks into the threat must also be a mistake by Stockfish, or
            it is not called one. A move the one-move look cannot fault but
            which is a blunder for a deeper reason ("soft") is handed back
            to the learner without penalty.
  choose    keeps positions that are still a game after the right move and
            sets a difficulty from how often the players in the source games
            walked into that kind of threat (fitted on every classified
            candidate). The first verified file should be a random sample;
            later ones may be chosen for being hard (positions the player in
            the game walked into, threats of mate, hidden attacks).
  verify    again, deeper, on what was chosen: a position has to pass twice.
  build     writes rows in the pool format with three extra fields.

Row format, '|' separated:
  fen(4 fields) | their move | best safe move | level | 0 | id | other safe moves | soft moves | the threat
tools/check.mjs replays every row through the app's rules and its one-move look."""
import os, sys, io, re, json, math, random, subprocess, collections
import chess, chess.pgn

VAL = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
MAX_ELO = 1500            # both players under this
MIN_BASE = 300            # seconds on the clock: blitz blunders are about time, not sight
PER_GAME = 2


def games(paths):
    """Yield (headers, movetext) from .pgn or .pgn.zst files without parsing moves."""
    for p in paths:
        src = subprocess.Popen(['zstd', '-dc', p], stdout=subprocess.PIPE, text=True).stdout if p.endswith('.zst') else open(p)
        hdr = {}
        for line in src:
            if line.startswith('['):
                m = re.match(r'\[(\w+) "(.*)"\]', line)
                if m: hdr[m.group(1)] = m.group(2)
            elif line.strip():
                yield hdr, line.strip()
                hdr = {}


def material(board, color):
    return sum(VAL[p.piece_type] for p in board.piece_map().values() if p.color == color)


def loose_threat(board):
    """After a null move: can the other side take something for profit, or mate?"""
    board.push(chess.Move.null())
    try:
        for x in board.legal_moves:
            if board.is_capture(x):
                v = board.piece_at(x.to_square)
                if v and VAL[v.piece_type] >= 3:
                    a = board.piece_at(x.from_square)
                    if VAL[a.piece_type] < VAL[v.piece_type] or not board.is_attacked_by(not board.turn, x.to_square):
                        return True
            elif board.gives_check(x):
                board.push(x)
                mate = board.is_checkmate()
                board.pop()
                if mate: return True
        return False
    finally:
        board.pop()


def fen4(board):
    return ' '.join(board.fen(en_passant='legal').split(' ')[:4])


def extract(out_path, games_path, paths):
    random.seed(20261225)
    n = kept = sample = 0
    with open(out_path, 'w') as out, open(games_path, 'w') as gout:
        for hdr, text in games(paths):
            try:
                we, be = int(hdr.get('WhiteElo', '0')), int(hdr.get('BlackElo', '0'))
                base = int(hdr.get('TimeControl', '0').split('+')[0])
            except ValueError:
                continue
            if not we or not be or max(we, be) >= MAX_ELO or base < MIN_BASE: continue
            g = chess.pgn.read_game(io.StringIO(text))
            if g is None: continue
            moves = list(g.mainline_moves())
            if len(moves) < 20: continue
            n += 1
            gid = hdr.get('Site', '').rsplit('/', 1)[-1]
            if sample < 1500 and n % 9 == 0:
                sample += 1
                gout.write(json.dumps({'id': gid, 'w': we, 'b': be, 'moves': [m.uci() for m in moves]}) + '\n')
            board, cands = g.board(), []
            for ply, mv in enumerate(moves[:-1]):
                fen0, cap = fen4(board), board.is_capture(mv)
                board.push(mv)
                if ply < 7 or cap or mv.promotion or board.is_check(): continue
                me = board.turn
                if abs(material(board, me) - material(board, not me)) > 3: continue
                if not loose_threat(board): continue
                cands.append({'id': f'{gid}{ply}', 'fen': fen4(board), 'fen0': fen0, 'pre': mv.uci(), 'reply': moves[ply + 1].uci(),
                              'elo': we if me == chess.WHITE else be, 'ply': ply})
            for c in random.sample(cands, min(PER_GAME, len(cands))):
                out.write(json.dumps(c) + '\n'); kept += 1
    print(f'{n} games, {kept} candidate positions, {sample} whole games sampled', file=sys.stderr)


def verify(in_path, out_path, depth=13):
    """Score every legal move of every position. STOCKFISH names the binary if it is not on the path."""
    import chess.engine
    eng = chess.engine.SimpleEngine.popen_uci(os.environ.get('STOCKFISH', 'stockfish'))
    eng.configure({'Hash': 64, 'Threads': 1})
    with open(in_path) as f, open(out_path, 'w') as out:
        for line in f:
            c = json.loads(line)
            board = chess.Board(c['fen'] + ' 0 1')
            info = eng.analyse(board, chess.engine.Limit(depth=depth), multipv=len(c['moves']))
            cp = {i['pv'][0].uci(): max(-3000, min(3000, i['score'].relative.score(mate_score=3000))) for i in info if i.get('pv')}
            if len(cp) != len(c['moves']): continue
            for m in c['moves']: m['cp'] = cp[m['u']]
            out.write(json.dumps(c) + '\n'); out.flush()
    eng.quit()


WIN = lambda cp: 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def judge(c):
    """Sort a position's moves into answers, named losses and soft ones; None to drop it.

    The measure is the one the app's game review uses: the share of the
    chance of winning a move gives away (10 points is its "mistake", 20 its
    "blunder").
      answer   a move the one-move look cannot fault that is not a blunder,
               or any move that is not even a mistake
      loss     a move the one-move look faults, and a mistake or worse
      soft     a move the one-move look cannot fault but which is a blunder
               for a deeper reason; handed back, never called wrong
    A position with a move near either line is dropped: a deeper search
    could put it on the other side."""
    ms = c['moves']
    best = max(m['cp'] for m in ms)
    if not -200 <= best <= 250: return None                      # still a game, and not a win in disguise
    for m in ms: m['d'] = WIN(best) - WIN(m['cp'])
    if any((m['sev'] >= 2 and 7 < m['d'] < 14) or (m['sev'] < 2 and 16 < m['d'] < 25) for m in ms): return None
    ok = [m for m in ms if m['d'] <= 7 or (m['sev'] < 2 and m['d'] <= 16)]
    bad = [m for m in ms if m['sev'] >= 2 and m['d'] >= 14]
    soft = [m for m in ms if m['sev'] < 2 and m['d'] >= 25]
    if not ok or len(bad) < 0.5 * len(ms): return None
    if len(soft) > 3 or len(soft) > 0.2 * len(ms) or len(ok) > 12: return None
    drops = sorted(m['d'] for m in bad)
    if drops[len(drops) // 2] < 20: return None                  # the typical way of walking into it is a blunder
    ok.sort(key=lambda m: -m['cp'])
    return ok, bad, soft


def features(c):
    t = c['threat']
    return [
        1.0,
        1.0 if t['mate'] else 0.0,
        0.0 if t['direct'] else 1.0,                 # the piece that moved is not the one that strikes
        min(4, t['dist']) / 4.0,                     # how far away the attacker stands
        1.0 if t['pawn'] else 0.0,                   # a pawn does the attacking
        1.0 if not c['away'] else 0.0,               # moving the piece away does not work
        sum(1 for m in c['moves'] if m['sev'] < 2) / len(c['moves']),   # the share of moves that hold
        min(9, t['val']) / 9.0,                      # what is at stake
    ]


def judged(paths):
    """Every position in these files that passes judge, once each."""
    seen, rows = set(), []
    for n, path in enumerate(paths):
        for line in open(path):
            c = json.loads(line)
            if c['id'] in seen: continue
            j = judge(c)
            if not j: continue
            seen.add(c['id'])
            ok, bad, soft = j
            played = c['reply']
            human = 1 if any(m['u'] == played for m in ok) else 0 if any(m['u'] == played for m in bad) else None
            rows.append({'c': c, 'ok': ok, 'bad': bad, 'soft': soft, 'human': human, 'base': n == 0})
    return rows


def difficulty(rows, classified_path):
    """How hard is a kind of position? Fit what the players in the source games
    did, on every candidate the one-move look classified (tens of thousands):
    P(the player walked into it) from the position's features and the player's
    rating. A position's score is the part of that which belongs to the
    position, less a step when the player in its own game walked into it."""
    import numpy as np
    X, y = [], []
    for line in open(classified_path):
        c = json.loads(line)
        sev = next((m['sev'] for m in c['moves'] if m['u'] == c['reply']), 0)
        X.append(features(c) + [(c['elo'] - 1300) / 200.0]); y.append(0.0 if sev >= 2 else 1.0)
    X, y = np.array(X), np.array(y)
    w = np.zeros(X.shape[1])
    for _ in range(3000):
        p = 1 / (1 + np.exp(-X @ w))
        w += 0.5 * (X.T @ (y - p) / len(y) - 1e-4 * w)
    print('across %d candidate positions the players walked into the threat %.1f%% of the time' % (len(y), 100 * (1 - y.mean())), file=sys.stderr)
    print('weights (constant, mate, hidden, distance, pawn attacker, cannot move away, share holding, stake, rating)', [round(float(v), 2) for v in w], file=sys.stderr)
    for r in rows:
        r['c']['z'] = float(np.dot(w[:-1], features(r['c']))) - (0.7 if r['human'] == 0 else 0.0)


def pick(rows, total, sample=True):
    """Easiest first, the same number from each quarter of the range."""
    rows.sort(key=lambda r: -r['c']['z'])
    n, out = len(rows), []
    for b in range(4):
        band = rows[b * n // 4:(b + 1) * n // 4]
        hs = [r['human'] for r in band if r['base'] and r['human'] is not None]
        kinds = collections.Counter('mate' if r['c']['threat']['mate'] else 'hidden' if not r['c']['threat']['direct'] else 'plain' for r in band)
        walked = sum(1 for r in band if r['human'] == 0)
        print(f"quarter {b + 1}: {len(band)} positions {dict(kinds)}; the player in the game walked into {walked}"
              + (f"; in the random sample players were safe in {100 * sum(hs) / max(1, len(hs)):.0f}% of {len(hs)}" if sample else ''), file=sys.stderr)
        out += random.sample(band, min(total // 4, len(band)))
    out.sort(key=lambda r: -r['c']['z'])
    return out


def choose(picked_path, total, classified_path, paths):
    """First pass: pick more than are needed and write them out, scores removed,
    to be verified again at a greater depth."""
    random.seed(20261225)
    rows = judged(paths)
    print(f'{len(rows)} positions pass', file=sys.stderr)
    difficulty(rows, classified_path)
    with open(picked_path, 'w') as out:
        for r in pick(rows, total):
            c = dict(r['c']); c['moves'] = [{'u': m['u'], 'sev': m['sev']} for m in c['moves']]
            out.write(json.dumps(c) + '\n')


def build(out_path, total, path):
    """Second pass: judge the deeper scores afresh, keep what still passes,
    and write the pool. The difficulty score rides along from the first pass."""
    random.seed(20261225)
    rows = judged([path])
    print(f'{len(rows)} positions still pass at the greater depth', file=sys.stderr)
    out = pick(rows, total, sample=False)
    pool = []
    for i, r in enumerate(out):
        c, ok, soft = r['c'], r['ok'], r['soft']
        level = 400 + round(1000 * i / max(1, len(out) - 1))     # a ladder from 400 to 1400, in order of difficulty
        pool.append('|'.join([c['fen'], c['pre'], ok[0]['u'], str(level), '0', 't' + c['id'],
                              ' '.join(m['u'] for m in ok[1:]), ' '.join(m['u'] for m in soft), c['threat']['u']]))
    walked = sum(1 for r in out if r['human'] == 0)
    json.dump({'v': 1, 'source': 'Positions from rated games in the Lichess game database, database.lichess.org, CC0',
               'count': len(pool), 'pools': {'threat': pool}}, open(out_path, 'w'), separators=(',', ':'))
    print(f'wrote {len(pool)} rows to {out_path}; in {walked} of them the player in the game walked into it', file=sys.stderr)


def audit(pool_path, n=300, depth=16, part=0, parts=1):
    """Mark the finished file against a deeper search than the one that made it.
    Reads nothing but the file: every legal move of a sample of rows is scored
    again and compared with what the row says about it."""
    import chess.engine
    random.seed(20261226)
    rows = json.load(open(pool_path))['pools']['threat']
    rows = random.sample(rows, min(n, len(rows)))[part::parts]
    eng = chess.engine.SimpleEngine.popen_uci(os.environ.get('STOCKFISH', 'stockfish'))
    eng.configure({'Hash': 128, 'Threads': 1})
    t = collections.Counter(); flagged = []
    for row in rows:
        f = row.split('|')
        board = chess.Board(f[0] + ' 0 1')
        safe = set([f[2]] + (f[6].split(' ') if f[6] else [])); soft = set(f[7].split(' ') if f[7] else [])
        info = eng.analyse(board, chess.engine.Limit(depth=depth), multipv=board.legal_moves.count())
        cp = {i['pv'][0].uci(): max(-3000, min(3000, i['score'].relative.score(mate_score=3000))) for i in info if i.get('pv')}
        best = max(cp.values())
        t['rows'] += 1
        for u, v in cp.items():
            d = WIN(best) - WIN(v)
            if u in safe:
                t['answers'] += 1
                if d >= 20: t['answer is a blunder'] += 1; flagged.append((f[5], u, 'answer', round(d)))
                elif d >= 10: t['answer is a mistake'] += 1
            elif u in soft:
                t['soft'] += 1
                if d < 10: t['soft is fine'] += 1
            else:
                t['losses'] += 1
                if d < 5: t['loss is fine'] += 1; flagged.append((f[5], u, 'loss', round(d)))
                elif d < 10: t['loss is small'] += 1
        if f[2] != max(cp, key=cp.get) and WIN(best) - WIN(cp[f[2]]) > 5: t['first answer is not near the best'] += 1
    eng.quit()
    print(json.dumps({'counts': dict(t), 'flagged': flagged[:40]}))


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'extract': extract(sys.argv[2], sys.argv[3], sys.argv[4:])
    elif cmd == 'verify': verify(sys.argv[2], sys.argv[3], *([int(sys.argv[4])] if len(sys.argv) > 4 else []))
    elif cmd == 'choose': choose(sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5:])
    elif cmd == 'build': build(sys.argv[2], int(sys.argv[3]), sys.argv[4])
    elif cmd == 'audit': audit(sys.argv[2], *[int(x) for x in sys.argv[3:]])
    else: print(__doc__)
