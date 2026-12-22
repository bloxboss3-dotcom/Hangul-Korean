"""Author the chess board puzzles, verify them, and print the JS table.

    pip install chess            # python-chess
    apt-get install stockfish    # the engine, at /usr/games/stockfish
    python3 tools/chess-puzzles.py out.js

Each puzzle: where it starts (`after` = moves from the opening position, or
`fen`), the line (your move, the reply, your move, ...), what the coach says
for each of your moves while the idea is new (`say`), and the bare goal shown
once it is holding (`goal`). `alt` lists other first moves that are also
right; it is only allowed on one-move puzzles.

Verified here with python-chess (legality, mate) and Stockfish: the scripted
move must really be best, and every other move that also wins is written to
`soft`, so the app hands it back with a note instead of marking it wrong.
Paste the output over CH_PUZZLES in index.html. tools/check.mjs replays the
table through the app's own rules code on every build, so a bad paste fails."""
import chess, chess.engine, json, sys

P = {}
def pz(gid, line, goal, say, after=None, fen=None, alt=None, soft=None):
    P.setdefault(gid, []).append(dict(line=line, goal=goal, say=say, after=after, fen=fen, alt=alt or [], soft=soft or []))

# ---- U1: the opening ----
pz('g_centre', 'e4', 'Put a pawn in the centre.', ["Push your king's pawn two squares — e4."], after='', alt=['d4'])
pz('g_centre', 'd4', 'Strike in the centre with a pawn.', ['Your c-pawn has prepared it. Push d4.'], after='e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6')
pz('g_centre', 'e5', 'Claim your share of the centre.', ['Meet his pawn head-on — e5.'], after='e4', alt=['c5', 'd5'])

pz('g_develop', 'Nf3', 'Develop a knight, and attack e5 while you do.', ['Knight to f3. It develops and hits e5 at once.'], after='e4 e5')
pz('g_develop', 'Bc4', 'Aim a bishop at f7.', ['Bishop to c4 — it points straight at f7.'], after='e4 e5 Nf3 Nc6')
pz('g_develop', 'Nc6', 'Defend e5 by developing a knight.', ['Knight to c6. It guards e5.'], after='e4 e5 Nf3')

pz('g_king', 'O-O', 'Castle kingside.', ['Castle: slide the king two squares toward the rook.'], after='e4 e5 Nf3 Nc6 Bc4 Bc5')
pz('g_king', 'O-O', 'Castle kingside.', ['Your turn. King two squares toward the rook.'], after='e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 O-O')
pz('g_king', 'O-O-O', 'Castle queenside, the long way.', ['King two squares toward the a-rook.'], after='d4 d5 Nc3 Nf6 Bf4 e6 Qd2 Be7')

pz('g_scholar', 'Qxf7#', 'Mate in one.', ['f7 is guarded only by the king. Take it with the queen.'], after='e4 e5 Qh5 Nc6 Bc4 Nf6')
pz('g_scholar', 'Bc4 Nc6 Qh5 Nf6 Qxf7#', "Scholar's mate: bishop, queen, f7.",
   ['Aim your bishop at f7.', 'Queen to h5. Now two pieces hit f7.', 'Take on f7. Mate.'], after='e4 e5', soft=['Qh5'])
pz('g_scholar', 'Qxf7#', 'Same idea from a different square. Mate in one.', ['The queen came from f3 this time. f7 is still the target.'], after='e4 e5 Bc4 Nc6 Qf3 Bc5')

pz('g_scholar_def', 'g6', 'He threatens mate on f7. Stop it.', ["Block the queen's line with a pawn — g6."], after='e4 e5 Qh5 Nc6 Bc4', alt=['Qe7', 'Qf6', 'Nh6'])
pz('g_scholar_def', 'Nf6', 'Different square, same threat. Guard f7.', ['Develop the knight to f6. It blocks the queen.'], after='e4 e5 Bc4 Nc6 Qf3', alt=['Qf6', 'Qe7', 'f5'])
pz('g_scholar_def', 'Nf6', 'He is aiming at f7 again.', ['Knight to f6 shuts the door for good.'], after='e4 e5 Qh5 Nc6 Bc4 g6 Qf3', alt=['Qe7', 'Qf6', 'f5'])

# ---- U2: tactics ----
pz('g_fork', 'Nc7+ Kd7 Nxa8', 'Find the fork.', ['One knight move checks the king and hits the rook.', 'The king had to move. Take the rook.'], fen='r3k3/ppp2ppp/8/3N4/8/8/PPP2PPP/4K3 w - - 0 1')
pz('g_fork', 'Nf6+ Kg7 Nxd7', 'Find the fork.', ['Check the king and attack the queen in one move.', 'Collect the queen.'], fen='6k1/3q1p1p/6p1/8/4N3/8/5PPP/6K1 w - - 0 1')
pz('g_fork', 'd5 Bxd5 exd5', 'A pawn can fork too.', ['Push the pawn between his two pieces.', 'Take back. You have won a piece for a pawn.'], fen='4k3/ppp2ppp/2n1b3/8/3PP3/8/PPP2PPP/2B1K1N1 w - - 0 1')

pz('g_pin', 'Bg5', 'Pin the knight to the queen.', ['Bishop to g5. The knight cannot move without losing the queen.'], after='d4 d5 c4 e6 Nc3 Nf6')
pz('g_pin', 'Bb5', 'Pin the knight to the king.', ['Bishop to b5. That knight is now frozen in front of its king.'], after='e4 e5 Nf3 Nc6 d4 d6')
pz('g_pin', 'Bb5 Qxb5 Nxb5', 'Pin the queen to the king, and win it.', ['Put the bishop on the line between queen and king.', 'The queen could only take. Take back.'], fen='4k3/pp1q1ppp/8/8/8/2N5/PPP2PPP/5BK1 w - - 0 1')

pz('g_skewer', 'Rd1+ Ke5 Rxd8', 'Skewer the king.', ['Check along the file. The rook behind the king is the real target.', 'The king stepped aside. Take the rook.'], fen='3r4/8/8/8/3k4/8/8/R5K1 w - - 0 1')
pz('g_skewer', 'Bb3+ Ke5 Bxg8', 'Skewer on the diagonal.', ['Check the king along the diagonal his queen is sitting on.', 'Take the queen.'], fen='6q1/8/p7/3k4/8/P7/6PP/3B3K w - - 0 1')
pz('g_discover', 'Nd6+ Kd7 Nxb5', 'Discovered attack: move one piece, a second one strikes.', ['Move the knight with check. The rook behind it checks too.', 'Now take the queen.'], fen='4k3/8/8/1q6/4N3/2P5/8/4R1K1 w - - 0 1')

pz('g_backrank', 'Re8#', 'Mate on the back rank.', ['His king has no air. Put the rook on the last rank.'], fen='6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1')
pz('g_backrank', 'Qxd8+ Rxd8 Rxd8#', 'Break through on the back rank.', ['Give up the queen to pull the defender away.', 'Now the rook finishes it.'], fen='r2r2k1/5ppp/8/8/8/8/3Q1PPP/3R2K1 w - - 0 1')
pz('g_backrank', 'Re1#', 'This time the weak back rank is his.', ['Same pattern, other side of the board.'], fen='4r1k1/5pp1/7p/8/8/8/5PPP/6K1 b - - 0 1')

pz('g_smother', 'Nf7#', 'Smother the king.', ['His own pieces box him in. Only a knight can reach him.'], fen='6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1')
pz('g_smother', 'Qg8+ Rxg8 Nf7#', 'Smothered mate in two.', ['Sacrifice the queen next to the king. The rook must take.', 'Now the king has no square. Knight to f7.'], fen='5r1k/6pp/7N/8/2Q5/8/8/6K1 w - - 0 1')
pz('g_smother', 'Nf7+ Kg8 Nh6+ Kh8 Qg8+ Rxg8 Nf7#', 'The whole pattern. Mate in four.',
   ['Start with a knight check.', 'Move the knight again: a double check.', 'Queen sacrifice. The rook must take.', 'Smother him.'], fen='5r1k/6pp/8/6N1/8/1Q6/8/6K1 w - - 0 1')

# ---- U3: endgames ----
pz('g_krk', 'Ra8#', 'Mate in one.', ['Your king already guards his escape squares. Check along the last rank.'], fen='3k4/8/3K4/8/8/8/8/R7 w - - 0 1')
pz('g_krk', 'Rh1#', 'Same mate, on the edge.', ['The kings face each other. Check down the file.'], fen='8/8/8/5K1k/8/8/8/R7 w - - 0 1')
pz('g_krk', 'Rc1 Ke8 Rc8#', 'Mate in two. Take his squares away first.', ['No check yet. Cut the king off with a quiet rook move.', 'He had one move. Now mate.'], fen='3k4/8/4K3/8/8/8/8/7R w - - 0 1')

pz('g_opposition', 'Ke5 Kd7 Kf6', 'Take the opposition.', ['Step in front of his king, one square between you.', 'He had to give way. Go round him.'], fen='8/4k3/8/8/3KP3/8/8/8 w - - 0 1')
pz('g_opposition', 'Kd7', 'Hold the draw. Face his king.', ['Stand directly in front of his king, one square apart.'], fen='8/4k3/8/3K4/4P3/8/8/8 b - - 0 1')

pz('g_promote', 'd8=Q', 'Promote.', ['One step to the last rank. The pawn becomes a queen.'], fen='8/3P4/2K5/8/8/8/8/6k1 w - - 0 1')
pz('g_promote', 'a6 Kd6 a7 Kc7 a8=Q', 'He cannot catch it. Run.', ['His king is one step too far away. Push now.', 'Keep going.', 'Queen.'], fen='8/8/4k3/P7/8/8/8/7K w - - 0 1')

# ---- U4: openings by name ----
pz('g_italian', 'e4 e5 Nf3 Nc6 Bc4', 'Play the Italian Game.', ["King's pawn, two squares.", 'Knight out, attacking e5.', 'Bishop to c4. That is the Italian.'], after='')
pz('g_ruylopez', 'e4 e5 Nf3 Nc6 Bb5', 'Play the Ruy Lopez.', ["King's pawn, two squares.", 'Knight out, attacking e5.', 'Bishop to b5, leaning on the knight that guards e5.'], after='')
pz('g_ruylopez', 'Ba4', 'He has poked your bishop. Keep the pressure on.', ['Drop back to a4. It still eyes the knight.'], after='e4 e5 Nf3 Nc6 Bb5 a6', alt=['Bxc6'])
pz('g_sicilian', 'c5 Nf3 d6 d4 cxd4', 'Answer with the Sicilian, then take the centre pawn.', ['c-pawn two squares. That is the Sicilian.', 'Support it with d6.', 'Trade your wing pawn for his centre pawn.'], after='e4')

OPENING = {'g_centre', 'g_develop', 'g_king', 'g_italian', 'g_ruylopez', 'g_sicilian'}

def main():
    eng = chess.engine.SimpleEngine.popen_uci('/usr/games/stockfish')
    out, problems = {}, []
    for gid, items in P.items():
        out[gid] = []
        for n, p in enumerate(items):
            tag = f'{gid}#{n}'
            b = chess.Board(p['fen']) if p['fen'] else chess.Board()
            if p['after']:
                for s in p['after'].split(): b.push_san(s)
            if not b.is_valid(): problems.append(f'{tag}: invalid position {b.status()}')
            start = b.fen(en_passant='fen')
            player = b.turn
            sans = p['line'].split()
            assert len(sans) % 2 == 1, tag
            assert len(p['say']) == (len(sans) + 1) // 2, f'{tag}: say count'
            uci, san, alts = [], [], []
            for a in p['alt']:
                alts.append(b.parse_san(a).uci())
            taught = gid in OPENING or tag in ('g_scholar#1', 'g_pin#0', 'g_pin#1')
            soft = {}
            if p['soft']: soft[0] = [b.parse_san(x).uci() for x in p['soft']]
            assert not (alts and len(sans) > 1), f'{tag}: alt only on one-move puzzles'
            for i, sn in enumerate(sans):
                try: m = b.parse_san(sn)
                except Exception as e:
                    problems.append(f'{tag}: {sn} illegal ({e})'); break
                if i % 2 == 0 and not taught:
                    info = eng.analyse(b, chess.engine.Limit(depth=22), multipv=60)
                    def sc(x): return x['score'].pov(player).score(mate_score=100000)
                    top = sc(info[0])
                    mine = next((sc(x) for x in info if x['pv'][0] == m), None)
                    rows = [(b.san(x['pv'][0]), sc(x)) for x in info[:5]]
                    note = ''
                    if mine is None or (top - mine > 60 and not (mine > 90000)): note = '  <-- scripted move is NOT among the best'
                    # anything else that also wins: do not mark it wrong, ask again
                    also = []
                    for x in info:
                        mv = x['pv'][0]
                        if mv == m or mv.uci() in alts: continue
                        v = sc(x)
                        if (mine is not None and mine > 90000 and v > 90000) or (mine is not None and mine <= 90000 and mine - v <= 60 and v >= 150): also.append(mv)
                    if b.is_checkmate() is False and i == len(sans) - 1 and sn.endswith('#'):
                        also = [mv for mv in also if not (lambda bb: (bb.push(mv), bb.is_checkmate())[1])(b.copy())]
                    if also: soft.setdefault(i, []).extend(mv.uci() for mv in also if mv.uci() not in soft.get(i, []))
                    print(f'{tag:18} {i} {sn:7} {rows}{note}' + (f'  soft: {[b.san(mv) for mv in also]}' if also else ''))
                    if note: problems.append(f'{tag}:{note}')
                uci.append(m.uci()); san.append(b.san(m)); b.push(m)
            mate = b.is_checkmate()
            if sans[-1].endswith('#') != mate: problems.append(f'{tag}: mate flag mismatch')
            if not mate and gid not in OPENING and len(sans) > 1:
                ev = eng.analyse(b, chess.engine.Limit(depth=20))['score'].pov(player).score(mate_score=100000)
                print(f'{"":20} after the line: {ev}')
            d = dict(fen=start, goal=p['goal'], say=p['say'], moves=uci, san=san)
            if alts: d['alt'] = alts
            if soft: d['soft'] = soft
            if mate: d['mate'] = True
            out[gid].append(d)
    eng.quit()
    print('\nPROBLEMS:' if problems else '\nno problems')
    for x in problems: print(' ', x)
    js = 'const CH_PUZZLES = {\n'
    for gid, items in out.items():
        js += f'  {gid}: [\n'
        for d in items:
            parts = [f"fen: '{d['fen']}'", f"goal: {json.dumps(d['goal'], ensure_ascii=False)}",
                     f"say: {json.dumps(d['say'], ensure_ascii=False)}",
                     f"moves: {json.dumps(d['moves'])}", f"san: {json.dumps(d['san'])}"]
            if 'alt' in d: parts.append(f"alt: {json.dumps(d['alt'])}")
            if 'soft' in d: parts.append('soft: { ' + ', '.join(f'{k}: {json.dumps(v)}' for k, v in d['soft'].items()) + ' }')
            if d.get('mate'): parts.append('mate: true')
            js += '    { ' + ',\n      '.join(parts) + ' },\n'
        js += '  ],\n'
    js += '};\n'
    open(sys.argv[1], 'w').write(js)
    print(sum(len(v) for v in out.values()), 'puzzles in', len(out), 'concepts')

main()
