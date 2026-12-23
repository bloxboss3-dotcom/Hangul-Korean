"""Does the game review tell the truth? Part two of two.

Reads what tools/chess-review-qa.cjs wrote and checks it against native
Stockfish searching deeper than the app does:

  - every move the review called a mistake or a blunder: did it really
    give away that much of the chance of winning?
  - the move it said was better: is it (near enough) the best move?
  - every checkmate it claimed: is it one?
  - every retry puzzle: is the answer the best move, and are the other
    moves it accepts really as good?
  - a sample of the moves it let pass: was a real blunder among them?

    python3 tools/chess-review-check.py out.json [depth] [all-sentences.txt]

Needs python-chess and a stockfish binary (STOCKFISH=/path to override).
"""
import json, sys, math, re, random, os, shutil
import chess, chess.engine
data = json.load(open(sys.argv[1])); DEPTH = int(sys.argv[2]) if len(sys.argv) > 2 else 18
eng = chess.engine.SimpleEngine.popen_uci(os.environ.get('STOCKFISH') or shutil.which('stockfish') or '/usr/games/stockfish'); eng.configure({'Hash': 128})
def win(score):   # PovScore relative to side to move → 0..100
    if score.is_mate(): return 100.0 if score.mate() > 0 else 0.0
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * score.score())) - 1)
def ev(board, depth=DEPTH):
    if board.is_checkmate(): return 0.0, None
    if board.is_stalemate() or board.is_insufficient_material(): return 50.0, None
    info = eng.analyse(board, chess.engine.Limit(depth=depth))
    return win(info['score'].relative), info
def after(board, uci, depth=DEPTH):
    b = board.copy(); b.push(chess.Move.from_uci(uci)); w, info = ev(b, depth - 1); return 100 - w, info, b
VAL = {'pawn': 1, 'knight': 3, 'bishop': 3, 'rook': 5, 'queen': 9}
stats = dict(moments=0, confirmed=0, soft=0, false_alarm=0, better_bad=0, fix=0, fix_bad=0, alt_bad=0, played_ok_in_fix=0, mate_claims=0, mate_wrong=0, quiet=0, quiet_missed=0)
bad = []
allm = []
for g in data['games']:
    for m in g['mo']:
        stats['moments'] += 1
        board = chess.Board(m['fen'])
        wbest, info = ev(board)
        wplayed, _, _ = after(board, m['played'])
        drop = wbest - wplayed
        need = 10 if m['k'] in ('blunder', 'mistake') else 0
        if m['k'] == 'miss': tag = 'confirmed' if info['score'].relative.is_mate() and info['score'].relative.mate() > 0 else 'false_alarm'
        else: tag = 'confirmed' if drop >= need else 'soft' if drop >= 5 else 'false_alarm'
        stats[tag] += 1
        line = f"{g['id']} ply {m['i']} {m['playedSan']} [{m['k']} app-drop {m['d']}, sf-drop {drop:.0f}] {m['why']} {m['better']}"
        allm.append(line + '  ' + m['fen'])
        if tag != 'confirmed': bad.append(tag.upper() + ': ' + line + '  ' + m['fen'])
        # the move the review recommends
        wrev, _, _ = after(board, m['best'])
        if wbest - wrev > 6: stats['better_bad'] += 1; bad.append(f"BETTER-NOT-BEST (sf says {wbest - wrev:.0f} worse): " + line + '  ' + m['fen'])
        # mate claims
        mm = re.search(r'(\S+) was checkmate', m['better'])
        if mm:
            stats['mate_claims'] += 1
            b2 = board.copy(); b2.push_san(mm.group(1))
            if not b2.is_checkmate(): stats['mate_wrong'] += 1; bad.append('MATE-CLAIM-WRONG: ' + line)
        mm = re.search(r'(\S+) starts a forced checkmate in (\d)', m['better'])
        if mm:
            stats['mate_claims'] += 1
            b2 = board.copy(); b2.push_san(mm.group(1)); w2, i2 = ev(b2, 20)
            if not (i2 and i2['score'].relative.is_mate() and i2['score'].relative.mate() < 0): stats['mate_wrong'] += 1; bad.append('MATE-CLAIM-WRONG: ' + line)
        mm = re.search(r'allows checkmate at once: (\S+?)\.', m['why'])
        if mm:
            stats['mate_claims'] += 1
            b2 = board.copy(); b2.push(chess.Move.from_uci(m['played'])); b2.push_san(mm.group(1))
            if not b2.is_checkmate(): stats['mate_wrong'] += 1; bad.append('MATE-CLAIM-WRONG: ' + line)
        mm = re.search(r'allows a forced checkmate in (\d+)', m['why'])
        if mm:
            stats['mate_claims'] += 1
            b2 = board.copy(); b2.push(chess.Move.from_uci(m['played'])); w2, i2 = ev(b2, 20)
            if not (i2 and i2['score'].relative.is_mate() and i2['score'].relative.mate() > 0): stats['mate_wrong'] += 1; bad.append('MATE-CLAIM-WRONG: ' + line)
        # the puzzle built from it
        f = m.get('fix')
        if f:
            stats['fix'] += 1
            w1, _, _ = after(board, f['moves'][0])
            if wbest - w1 > 6: stats['fix_bad'] += 1; bad.append(f"PUZZLE-ANSWER-WEAK ({wbest - w1:.0f}): {f['moves']} " + line + '  ' + m['fen'])
            for a in f['alt']:
                wa, _, _ = after(board, a)
                if wbest - wa > 8: stats['alt_bad'] += 1; bad.append(f"PUZZLE-ALT-WEAK ({wbest - wa:.0f}): {a} " + line + '  ' + m['fen'])
            if drop < 3: stats['played_ok_in_fix'] += 1
            if f['mate']:
                b2 = board.copy()
                for u in f['moves']: b2.push(chess.Move.from_uci(u))
                if not b2.is_checkmate(): bad.append('PUZZLE-MATE-LINE-NOT-MATE: ' + line)
    # a sample of the moves the review let pass: how many were really costly?
    random.seed(g['id'])
    for q in random.sample(g['quiet'], min(8, len(g['quiet']))):
        board = chess.Board(q['fen']); wbest, _ = ev(board, 16); wp, _, _ = after(board, q['uci'], 16)
        stats['quiet'] += 1
        if wbest - wp >= 20: stats['quiet_missed'] += 1; bad.append(f"MISSED-BLUNDER ({wbest - wp:.0f}): {g['id']} ply {q['i']} {q['uci']}  {q['fen']}")
eng.quit()
print(json.dumps(stats, indent=1))
print('\n'.join(bad))
if len(sys.argv) > 3: open(sys.argv[3], 'w').write('\n'.join(allm))
