"""Does the game review tell the truth? Part two of two.

Reads what tools/chess-review-qa.cjs wrote and checks it against native
Stockfish searching deeper than the app does:

  - every move the review called a mistake or a blunder: did it really
    give away that much of the chance of winning?
  - the move it said was better: is it (near enough) the best move?
  - every checkmate it claimed: is it one?
  - every sentence about material ("simply takes a knight", "you put
    your rook where it can be taken", "moves your queen out of danger"):
    play the move it names, follow the engine's best moves for both
    sides, and see whether the piece in question is taken in its turn.
  - every retry puzzle: is the answer the best move, and are the other
    moves it accepts really as good?
  - a sample of the moves it let pass: was a real blunder among them?

  - and the coach's reading of the same games, move by move: every move
    it would have stopped the game on, every move it let pass (all of
    them, not a sample), every puzzle, and every sentence about what a
    move threatens, forces, stops or sets up (moveAims).

    python3 tools/chess-review-check.py out.json [depth] [all-sentences.txt]

Needs python-chess and a stockfish binary (STOCKFISH=/path to override).
"""
import json, sys, math, re, random, os, shutil
import chess, chess.engine, logging
logging.getLogger('chess.engine').setLevel(logging.ERROR)      # it warns on every null move, and there are hundreds
data = json.load(open(sys.argv[1])); DEPTH = int(sys.argv[2]) if len(sys.argv) > 2 else 18
eng = chess.engine.SimpleEngine.popen_uci(os.environ.get('STOCKFISH') or shutil.which('stockfish') or '/usr/games/stockfish'); eng.configure({'Hash': 128})
def _crash(*a, hook=sys.excepthook):      # a crash must not leave the script idle behind a live engine: it once sat an hour that way
    try: eng.quit()
    except Exception: pass
    hook(*a)
sys.excepthook = _crash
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
PV = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
def material(b, color):
    return sum(PV[p.piece_type] * (1 if p.color == color else -1) for p in b.piece_map().values())
def line_net(board, first_san, plies=6):
    """What the side playing `first_san` is up in material once the engine's best line has run and the captures have stopped."""
    b = board.copy(); us = b.turn; m0 = material(b, us)
    try: b.push_san(first_san)
    except Exception: return None, 'not legal: ' + first_san
    n = 1; trail = [first_san]
    while not b.is_game_over():
        mv = eng.analyse(b, chess.engine.Limit(depth=14))['pv'][0]
        if n >= plies and not b.is_capture(mv): break
        if n >= plies + 6: break
        trail.append(b.san(mv)); b.push(mv); n += 1
    return material(b, us) - m0, ' '.join(trail)
def follows(board, san, sq=None, plies=4):
    """Play `san`, then the engine's best moves. Is the piece on `sq` (default: the one that just moved) taken within `plies`?
    Returns (what that piece captured on the way, what was lost in return, the line)."""
    b = board.copy()
    try: mv = b.parse_san(san)
    except Exception: return 0, 99, 'not legal: ' + san
    hit = b.piece_at(mv.to_square); won = PV[hit.piece_type] if hit else (1 if b.is_en_passant(mv) else 0)
    if sq is None or sq == mv.from_square: sq = mv.to_square
    b.push(mv); trail = [san]
    for n in range(1, plies + 1):
        if b.is_game_over(): break
        best = eng.analyse(b, chess.engine.Limit(depth=16))['pv'][0]
        trail.append(b.san(best))
        if n % 2 == 1 and best.to_square == sq and b.piece_at(sq): return won, PV[b.piece_at(sq).piece_type], ' '.join(trail)
        if n % 2 == 0 and best.from_square == sq:
            more = b.piece_at(best.to_square); won += PV[more.piece_type] if more else 0
            sq = best.to_square
        b.push(best)
    return won, 0, ' '.join(trail)
def material_claims(why, better, board, b_after):
    """Every sentence about material, checked against the engine's own line. Yields (ok, what was said, the line)."""
    mm = re.match(r'(\S+) simply takes (?:an?|the) (\w+)', better)
    if mm:
        won, lost, trail = follows(board, mm.group(1)); yield won - lost >= VAL[mm.group(2)], 'takes it for nothing', trail
    mm = re.match(r'(\S+) wins the exchange', better) or re.match(r'(\S+) wins (?:an?|the) \w+ for a (\w+)', better)
    if mm:
        won, lost, trail = follows(board, mm.group(1)); yield won - lost >= 1, 'comes out ahead on the trade', trail
    mm = re.match(r'(\S+) wins material on', better)
    if mm:
        net, trail = line_net(board, mm.group(1)); yield net is not None and net >= 1, 'wins material', trail
    mm = re.match(r'(?:You put your \w+ where it can be taken|Your \w+ on \w\w was already under attack, and this move leaves it there|After this your \w+ on \w\w can be taken): (\S+?)\.( Nothing defends it\.)?', why)
    if mm:
        won, lost, trail = follows(b_after, mm.group(1))
        yield (won - lost >= 1 and (lost == 0 or not mm.group(2))), 'the piece is lost' + (' for nothing' if mm.group(2) else ''), trail
    mm = re.match(r'This allows (\S+), which wins material on', why)
    if mm:
        net, trail = line_net(b_after, mm.group(1)); yield net is not None and net >= 1, 'wins material', trail
    left = re.match(r'Your \w+ on (\w\w) was already under attack', why)
    mm = re.match(r'(\S+) (?:moves your \w+ out of danger|answers the threat to your \w+|takes the piece attacking your \w+)', better)
    if mm and left:
        won, lost, trail = follows(board, mm.group(1), chess.parse_square(left.group(1))); yield lost == 0, 'the piece is safe after it', trail
stats = dict(moments=0, confirmed=0, soft=0, false_alarm=0, better_bad=0, fix=0, fix_bad=0, alt_bad=0, played_ok_in_fix=0, mate_claims=0, mate_wrong=0, material_claims=0, material_undone=0, quiet=0, quiet_missed=0)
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
        # sentences about material: does the piece really go, and stay gone?
        b_after = board.copy(); b_after.push(chess.Move.from_uci(m['played']))
        for good, said, trail in material_claims(m['why'], m['better'], board, b_after):
            stats['material_claims'] += 1
            if not good: stats['material_undone'] += 1; bad.append(f"MATERIAL-CLAIM-UNDONE (said: {said}; the engine's line: {trail}): " + line + '  ' + m['fen'])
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
# ---- the coach: the same games, read one move at a time as a coached game reads them ----
def aim_claims(aims, board, mv):
    """What a move was said to be for (moveAims), each claim checked on the board and against the engine.
    Yields (kind, ok, what was claimed, the line)."""
    b1 = board.copy(); b1.push(mv)
    for a in aims or []:
        if a['k'] == 'threat':
            if b1.is_check(): yield 'threat', False, 'a threat while giving check', ''; continue
            nb = b1.copy(); nb.push(chess.Move.null())
            for t in a['th']:
                try: x = nb.parse_san(t['san'])
                except Exception: yield 'threat', False, 'not legal: ' + t['san'], ''; continue
                if t['s']['k'] == 'mate':
                    n2 = nb.copy(); n2.push(x); yield 'threat', n2.is_checkmate(), 'threatens mate ' + t['san'], ''
                else:
                    net, trail = line_net(nb, t['san']); yield 'threat', net is not None and net >= 1, 'threatens to win material with ' + t['san'], trail
        elif a['k'] == 'forced':
            ms = list(b1.legal_moves)
            if len(ms) != 1 or b1.san(ms[0]) != a['r']: yield 'forced', False, 'not the only reply: ' + a['r'], ''; continue
            b2 = b1.copy(); b2.push(ms[0]); t = a['then']
            try: x = b2.parse_san(t['san'])
            except Exception: yield 'forced', False, 'not legal: ' + t['san'], ''; continue
            if t['s']['k'] == 'mate':
                n2 = b2.copy(); n2.push(x); yield 'forced', n2.is_checkmate(), 'then mate ' + t['san'], ''
            else:
                net, trail = line_net(b2, t['san']); yield 'forced', net is not None and net >= 1, 'then wins material with ' + t['san'], trail
        elif a['k'] == 'stops':
            if a.get('mate'):
                nb = board.copy()
                if nb.is_check(): yield 'stops', False, 'a threat while in check', ''; continue
                nb.push(chess.Move.null())
                try: x = nb.parse_san(a['san']); n2 = nb.copy(); n2.push(x); was = n2.is_checkmate()
                except Exception: was = False
                still = False
                for r in b1.legal_moves:
                    n3 = b1.copy(); n3.push(r)
                    if n3.is_checkmate(): still = True
                yield 'stops', was and not still, 'stops the mate ' + a['san'], ''
            else:
                # the app counts squares from a8, python-chess from a1; the piece is on its old square unless it is the one that moved
                psq = chess.square(a['sq'] & 7, 7 - (a['sq'] >> 3))
                if psq == mv.from_square: psq = mv.to_square
                worst, trail = 0, ''
                for x in list(b1.legal_moves):
                    if x.to_square != psq or not b1.is_capture(x): continue
                    net, tr = line_net(b1, b1.san(x))
                    if net is not None and net > worst: worst, trail = net, tr
                yield 'stops', worst < 2, 'the piece is safe after it', trail
        elif a['k'] == 'plan':
            st = a['st']; b2 = board.copy()
            try:
                b2.push_san(st['san'][0]); b2.push_san(st['san'][1]); x = b2.parse_san(st['san'][2])
            except Exception: yield 'plan', False, 'the line does not replay: ' + ' '.join(st['san']), ''; continue
            if st['strike']['k'] == 'mate':
                n2 = b2.copy(); n2.push(x); yield 'plan', n2.is_checkmate(), 'ends in mate', ' '.join(st['san'])
            else:
                net, trail = line_net(b2, st['san'][2]); yield 'plan', net is not None and net >= 1, st['kind'] + ': the last move wins material', ' '.join(st['san'][:2]) + ' ' + (trail or '')
# stopped: the game was held (a blunder, a missed quick mate, or a mistake with a reason on the board).
# told: a costly move that was shown and not held (an inaccuracy, or a mistake with nothing to point at).
# let_off: the first search called it a mistake or worse and the deeper pair did not; let_off_wrong: and the deeper pair was wrong.
cs = dict(moves=0, unsure=0, stopped=0, confirmed=0, soft=0, false_alarm=0, told=0, told_real=0, told_blunder=0, let_off=0, let_off_wrong=0,
          better_bad=0, fix=0, fix_bad=0, alt_bad=0,
          passed=0, passed_blunder=0, passed_mistake=0, material_claims=0, material_undone=0, mate_claims=0, mate_wrong=0)
aimn = {}; cbad = []; call = []
def coach_move(g, m):
    cs['moves'] += 1
    if not m['sure']: cs['unsure'] += 1; return
    board = chess.Board(m['fen']); mv = chess.Move.from_uci(m['played'])
    line = f"{g['id']} ply {m['i']} {m['playedSan']} [{m['k']} app-drop {m['d']}] {m['why']} {m['better']}{(m['playedSan'] + ' ' + m['does'] + '.') if m['does'] else ''}"
    call.append(line + '  ' + m['fen'])
    b_after = board.copy(); b_after.push(mv)
    if m['k'] in ('blunder', 'mistake', 'miss', 'inacc'):
        wbest, info = ev(board); wplayed, _, _ = after(board, m['played']); drop = wbest - wplayed
        line = line.replace('app-drop', f'sf-drop {drop:.0f}, app-drop')
        if m.get('k0', m['k']) in ('blunder', 'mistake') and m['k'] == 'inacc':
            cs['let_off'] += 1
            if drop >= 15: cs['let_off_wrong'] += 1; cbad.append(f"COACH-LET-OFF-WRONGLY (first look said {m['k0']}): " + line + '  ' + m['fen'])
        if not m['hold']:
            cs['told'] += 1
            if drop >= 3: cs['told_real'] += 1
            if drop >= 20: cs['told_blunder'] += 1; cbad.append('COACH-BLUNDER-NOT-STOPPED: ' + line + '  ' + m['fen'])
        else:
            cs['stopped'] += 1
            if m['k'] == 'miss': tag = 'confirmed' if info['score'].relative.is_mate() and info['score'].relative.mate() > 0 else 'false_alarm'
            else: tag = 'confirmed' if drop >= 10 else 'soft' if drop >= 5 else 'false_alarm'
            cs[tag] += 1
            if tag != 'confirmed': cbad.append('COACH-' + tag.upper() + ': ' + line + '  ' + m['fen'])
        wrev, _, _ = after(board, m['best'])
        if wbest - wrev > 6: cs['better_bad'] += 1; cbad.append(f"COACH-BETTER-NOT-BEST (sf says {wbest - wrev:.0f} worse): " + line + '  ' + m['fen'])
        mm = re.search(r'(\S+) was checkmate', m['better'])
        if mm:
            cs['mate_claims'] += 1; b2 = board.copy(); b2.push_san(mm.group(1))
            if not b2.is_checkmate(): cs['mate_wrong'] += 1; cbad.append('COACH-MATE-CLAIM-WRONG: ' + line)
        mm = re.search(r'allows checkmate at once: (\S+?)\.', m['why'])
        if mm:
            cs['mate_claims'] += 1; b2 = b_after.copy(); b2.push_san(mm.group(1))
            if not b2.is_checkmate(): cs['mate_wrong'] += 1; cbad.append('COACH-MATE-CLAIM-WRONG: ' + line)
        for good, said, trail in material_claims(m['why'], m['better'], board, b_after):
            cs['material_claims'] += 1
            if not good: cs['material_undone'] += 1; cbad.append(f"COACH-MATERIAL-CLAIM-UNDONE (said: {said}; the engine's line: {trail}): " + line + '  ' + m['fen'])
        # what the reply was said to threaten, and what the better move was said to be for
        reply = eng.analyse(b_after, chess.engine.Limit(depth=12))['pv'][0] if m['aims'].get('why') and not b_after.is_game_over() else None
        mw = re.match(r'After this, (\S+) ', m['why'])
        if m['aims'].get('why') and mw:
            try: rmv = b_after.parse_san(mw.group(1))
            except Exception: rmv = None
            if rmv is None: cbad.append('COACH-AIM-WRONG (the reply named is not legal): ' + line)
            else:
                for kind, ok, said, trail in aim_claims(m['aims']['why'], b_after, rmv):
                    aimn.setdefault('why-' + kind, [0, 0]); aimn['why-' + kind][0] += 1
                    if not ok: aimn['why-' + kind][1] += 1; cbad.append(f"COACH-AIM-WRONG (their {kind}: {said}; line: {trail}): " + line + '  ' + m['fen'])
        if m['aims'].get('better'):
            for kind, ok, said, trail in aim_claims(m['aims']['better'], board, chess.Move.from_uci(m['best'])):
                aimn.setdefault('better-' + kind, [0, 0]); aimn['better-' + kind][0] += 1
                if not ok: aimn['better-' + kind][1] += 1; cbad.append(f"COACH-AIM-WRONG (better {kind}: {said}; line: {trail}): " + line + '  ' + m['fen'])
        f = m.get('fix')
        if f:
            cs['fix'] += 1
            w1, _, _ = after(board, f['moves'][0])
            if wbest - w1 > 6: cs['fix_bad'] += 1; cbad.append(f"COACH-PUZZLE-ANSWER-WEAK ({wbest - w1:.0f}): {f['moves']} " + line + '  ' + m['fen'])
            for a in f['alt']:
                wa, _, _ = after(board, a)
                if wbest - wa > 8: cs['alt_bad'] += 1; cbad.append(f"COACH-PUZZLE-ALT-WEAK ({wbest - wa:.0f}): {a} " + line + '  ' + m['fen'])
    else:
        # a move the coach let pass: was it really fine? And is what it said the move does true?
        cs['passed'] += 1
        wbest, _ = ev(board, 16); wp, _, _ = after(board, m['played'], 16)
        if wbest - wp >= 20: cs['passed_blunder'] += 1; cbad.append(f"COACH-MISSED-BLUNDER ({wbest - wp:.0f}): " + line + '  ' + m['fen'])
        elif wbest - wp >= 10: cs['passed_mistake'] += 1
        if m.get('k0', m['k']) in ('blunder', 'mistake'):
            cs['let_off'] += 1
            if wbest - wp >= 15: cs['let_off_wrong'] += 1; cbad.append(f"COACH-LET-OFF-WRONGLY (first look said {m['k0']}, sf-drop {wbest - wp:.0f}): " + line + '  ' + m['fen'])
        if m['does']:
            for good, said, trail in material_claims('', m['playedSan'] + ' ' + m['does'] + '.', board, b_after):
                cs['material_claims'] += 1
                if not good: cs['material_undone'] += 1; cbad.append(f"COACH-MATERIAL-CLAIM-UNDONE (said: {said}; the engine's line: {trail}): " + line + '  ' + m['fen'])
            for kind, ok, said, trail in aim_claims(m['aims'].get('does'), board, mv):
                aimn.setdefault('does-' + kind, [0, 0]); aimn['does-' + kind][0] += 1
                if not ok: aimn['does-' + kind][1] += 1; cbad.append(f"COACH-AIM-WRONG (does {kind}: {said}; line: {trail}): " + line + '  ' + m['fen'])
cs['checker_errors'] = 0
for gi, g in enumerate(data['games']):
    print(f"coach: game {gi + 1} of {len(data['games'])}", file=sys.stderr, flush=True)
    for m in g.get('coach', []):
        try: coach_move(g, m)
        except Exception as e:      # one row the checker cannot read is reported; it does not cost the run
            cs['checker_errors'] += 1; cbad.append(f"CHECKER-ERROR ({type(e).__name__}: {e}): {g['id']} ply {m['i']} {m.get('playedSan')}  {m.get('fen')}")
eng.quit()
print(json.dumps(stats, indent=1))
print('\n'.join(bad))
if cs['moves']:
    print('---- the coach ----')
    print(json.dumps(cs, indent=1))
    print('what a move is for, [claims, wrong]:', json.dumps(aimn))
    print('\n'.join(cbad))
if len(sys.argv) > 3: open(sys.argv[3], 'w').write('\n'.join(allm) + '\n---- coach ----\n' + '\n'.join(call))
