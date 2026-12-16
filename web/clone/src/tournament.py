"""Does the clone, trained only on online games, predict his over-the-board moves?"""
import json
from clone import *

s = torch.load(ROOT / "data/study.pt"); meta = s["meta"]; games = np.array([r["game"] for r in meta])
legal = torch.stack([legal_move_mask(chess.Board(r["fen"]), VOCAB) for r in meta]); y = torch.tensor([r["label"] for r in meta])
c = torch.load(ROOT / "results/clone.pt")["rapid"]
enr = load_enrichment(ROOT / "models/enrichment.pt").backbone; base, rapid = (load_maia2(ROOT / f"models/{n}.pt") for n in ("maia2", "rapid_model"))
fe, fb, fr = (features(n, s["before"]) for n in (enr, base, rapid))
k = map_to_category(c["elo"]); e = lambda n: n.elo_embedding.weight[k].detach().cpu()
G = mix(predict(base, fb, e(base)), predict(rapid, fr, e(rapid)), 0.5)
C = mix(mix(G, predict(rapid, fr, c["rapid_me"], e(rapid)), 0.5), predict(enr, fe, c["me"]), c["share"])
h0, n0 = score(G, legal, y); h, n = score(C, legal, y); a, b = compare(h0, h, games), compare(n0, n, games)
print(f"{len(set(games))} games, {len(y)} positions: generic {h0.mean():.1%}, clone {h.mean():.1%}")
print(f"difference {a[0]*100:+.1f} points [{a[1]*100:+.1f},{a[2]*100:+.1f}], nll {b[0]:+.4f} [{b[1]:+.4f},{b[2]:+.4f}]")
live = Clone("rapid", engine=False, use_book=False); p = legal_only(C, legal).exp()   # live bot must agree with the scored one
for i in range(0, len(y), 97):
    for m, x in live.network(chess.Board(meta[i]["fen"])).items(): assert abs(x - p[i, VOCAB[m.uci()]].item()) < 1e-3
print("live bot matches the scored version")
json.dump(dict(n=len(y), games=len(set(games)), generic=h0.mean(), clone=h.mean(), d_match=a, d_nll=b), open(ROOT / "results/tournament.json", "w"), indent=1)
