"""The browser code must pick the same moves as PyTorch. Writes test positions with PyTorch's answers; web/check.js compares."""
from core import *
from export_web import round_net, SHARE, TUNED, OUT
from maia4all.chess_utils import board_to_tensor
from prepare import mirror
import random
c = torch.load(ROOT / "results/clone.pt", weights_only=True)["rapid"]
raw = load_maia2(ROOT / "models/rapid_model.pt"), load_enrichment(ROOT / "models/enrichment.pt").backbone
rnd = load_maia2(ROOT / "models/rapid_model.pt"), round_net(load_enrichment(ROOT / "models/enrichment.pt").backbone)
for n in (*raw, *rnd): n.cpu().eval()
import export_web   # 8-bit rounding happens after batch norm is folded in; rows only change scale, so the result is the same
round_net(rnd[0])
random.seed(1); boards = []
while len(boards) < 300:     # random games: odd positions, promotions, castling, en passant
    b = chess.Board(); last = None
    for _ in range(random.randrange(4, 120)):
        ms = list(b.legal_moves)
        if not ms: break
        sp = [m for m in ms if m.promotion or b.is_en_passant(m) or b.is_castling(m)]
        m = random.choice(sp if sp and random.random() < .5 else ms); b.push(m); last = m
    if b.legal_moves.count(): boards.append((b, last.uci()))
out = []
@torch.no_grad()
def ask(nets, b):
    r, e = nets; x = board_to_tensor(mirror(b, next(iter(b.legal_moves)))[0])[None]
    g = r.elo_embedding.weight[[map_to_category(c["elo"])]]
    lp = lambda n, me, o: F.log_softmax(move_logits(n, n.chess_cnn(x).flatten(2), me, o), -1)
    z = mix(mix(lp(r, g, g), lp(r, c["rapid_me"][None], g), TUNED), lp(e, c["me"][None], c["me"][None]), SHARE)
    p = legal_only(z, legal_move_mask(mirror(b, next(iter(b.legal_moves)))[0], VOCAB)[None]).exp()[0]
    return {m.uci(): p[VOCAB[mirror(b, m)[1].uci()]].item() for m in b.legal_moves}
for b, last in boards: out.append(dict(fen=b.fen(), last=last, p=ask(rnd, b), full=ask(raw, b)))
json_path = ROOT / "data/web_check.json"
import json; json_path.write_text(json.dumps(out)); print(len(out), "positions")
