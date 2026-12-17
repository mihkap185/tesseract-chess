"""The networks never saw the first 10 half-moves of a game in training. How do they do there, when his book has nothing?

Uses every early move he really played in a position his book (built without that game's position count) doesn't cover.
Splits by game: odd games choose the fix, even games check it.
"""
import io, sys
import chess.pgn
from train import *
from export_web import TUNED, SHARE
from maia4all.chess_utils import board_to_tensor
from mistakes import Engine, win
from prepare import mirror, ME
import book as bookmod

def collect():
    bk = bookmod.load(); out = []
    with open(ROOT / "data/online.pgn", encoding="utf-8") as fh:
        g_id = 0
        while (g := chess.pgn.read_game(fh)) is not None:
            h = g.headers; g_id += 1
            if h.get("Variant", "Standard") != "Standard" or "FEN" in h: continue
            me = chess.WHITE if h["White"].lower() == ME else chess.BLACK
            b = g.board()
            for ply, m in enumerate(g.mainline_moves()):
                if ply >= 10: break
                if b.turn == me and not bk.options(b): out.append((b.copy(stack=1), m, g_id, ply))
                b.push(m)
    return out

R = collect(); print(len(R), "early moves outside the book, from", len({r[2] for r in R}), "games")
X = torch.stack([board_to_tensor(mirror(b, m)[0]) for b, m, *_ in R])
L = torch.stack([legal_move_mask(mirror(b, m)[0], VOCAB) for b, m, *_ in R]); Y = torch.tensor([VOCAB[mirror(b, m)[1].uci()] for b, m, *_ in R])
G = np.array([r[2] for r in R]); odd = G % 2 == 1
c = torch.load(ROOT / "results/clone.pt", weights_only=True)["rapid"]
rn = load_maia2(ROOT / "models/rapid_model.pt"); en = load_enrichment(ROOT / "models/enrichment.pt").backbone
fr, fe = features(rn, X), features(en, X); g = rn.elo_embedding.weight[map_to_category(c["elo"])].detach().cpu()
P = {"rapid net, generic": predict(rn, fr, g), "rapid net, his numbers": predict(rn, fr, c["rapid_me"], g), "enriched net": predict(en, fe, c["me"])}
P["website now"] = mix(mix(P["rapid net, generic"], P["rapid net, his numbers"], TUNED), P["enriched net"], SHARE)

# engine: win% thrown away by every legal move (20k nodes)
cache = ROOT / "data/early_judged.json"; J = json.loads(cache.read_text()) if cache.exists() else {}
from mistakes import judge
want = sorted({(b.fen(), m.uci()) for b, *_ in R for m in b.legal_moves if f"{b.fen()}|{m.uci()}" not in J})
print(len(want), "moves to judge", flush=True)
J |= {"|".join(k): v for k, v in judge(want, 6).items()}; cache.write_text(json.dumps(J))
lost = torch.zeros(len(R), 1880)
for i, (b, *_ ) in enumerate(R):
    v = {m: J[f"{b.fen()}|{m.uci()}"] for m in b.legal_moves}; best = max(v.values())
    for m, x in v.items(): lost[i, VOCAB[mirror(b, m)[1].uci()]] = best - x
# "straight back": undoes his own previous piece placement = piece returns to its starting square
home = torch.zeros(len(R), 1880, dtype=torch.bool)
start = chess.Board()
for i, (b, *_ ) in enumerate(R):
    for m in b.legal_moves:
        p = b.piece_at(m.from_square)
        if p.piece_type != chess.PAWN and start.piece_at(m.to_square) == p: home[i, VOCAB[mirror(b, m)[1].uci()]] = True

def show(name, lp, k):
    h, n = score(lp[k], L[k], Y[k]); q = legal_only(lp[k], L[k]).exp()
    print(f"  match {h.mean():.1%} nll {n.mean():.3f}  win% lost {(q*lost[k]).sum(1).mean():.2f}  back home {(q*home[k]).sum(1).mean():.2%}  {name}")
    return n.mean()
kk = {"odd": torch.tensor(odd), "even": torch.tensor(~odd)}
for s, k in kk.items():
    print(s, int(k.sum()), "moves. Him: win% lost", f"{lost[k].gather(1, Y[k][:,None]).mean():.2f}, back home {home[k].gather(1, Y[k][:,None]).float().mean():.2%}")
    for nme, lp in P.items(): show(nme, lp, k)
    for lo, hi in ((0,4),(4,7),(7,10)):
        kp = k & torch.tensor([lo <= r[3] < hi for r in R]); show(f"website now, half-moves {lo}-{hi-1} ({int(kp.sum())})", P["website now"], kp)
torch.save(dict(P=P, L=L, Y=Y, lost=lost, home=home, odd=kk["odd"], G=G, ply=[r[3] for r in R]), ROOT / "data/early.pt")
