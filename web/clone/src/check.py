"""Sanity checks on the finished bot."""
import time
from clone import *
from train import rows

def line(bot, sans):
    b = chess.Board(); [b.push_san(m) for m in sans.split()]
    p, src = bot.moves(b); print(f"  {sans or '(start)':52} {src:14}", ", ".join(f"{b.san(m)} {x:.0%}" for m, x in list(p.items())[:4]))

bot = Clone("rapid")
# black and white must be treated the same: a mirrored position gives mirrored odds
b = chess.Board("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5")
p, q = bot.network(b), bot.network(b.mirror())
assert max(abs(x - q[chess.Move(chess.square_mirror(m.from_square), chess.square_mirror(m.to_square))]) for m, x in p.items()) < 1e-4
assert abs(sum(p.values()) - 1) < 1e-4
for s in ("", "e4 e5 Nf3 Nc6", "e4 e5 Nf3 Nc6 Bb5 a6", "e4 c5", "e4 e6", "d4", "e4", "e4 e5 Nf3"): line(bot, s)
# promotions, castling and en passant all come out as legal moves
for fen in ("8/P6k/8/8/8/8/7K/8 w - - 0 1", "8/8/8/8/8/k7/p7/2K5 b - - 0 1", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1"):
    x = chess.Board(fen); assert bot.play(x) in x.legal_moves
rng = random.Random(1); t = time.time(); n = 0; firsts = []
for g in range(4):
    b = chess.Board()
    while not b.is_game_over(claim_draw=True) and b.ply() < 160: b.push(bot.play(b, rng=rng)); n += 1
    firsts.append(chess.Board().variation_san(b.move_stack[:8]) + f" ... {b.result(claim_draw=True)} in {b.ply()//2} moves")
print(f"4 games vs itself, all legal, {(time.time()-t)/n*1000:.0f} ms per move"); print("\n".join("  " + x for x in firsts))
