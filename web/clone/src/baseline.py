"""Stage 1: how often does the generic bot, set to Mihir's rating, pick his move?"""
import time
from core import *

d = load_positions()
t = time.time()
base = load_maia2(ROOT / "models/maia2.pt")
enr = load_enrichment(ROOT / "models/enrichment.pt")
fb, fe = features(base, d["before"]), features(enr.backbone, d["before"])
torch.save(dict(base=fb, enriched=fe), ROOT / "data/features.pt")
print(f"features for {len(fb)} positions x 2 networks: {time.time()-t:.1f}s on {DEVICE}")
E = base.elo_embedding.weight.detach().cpu()
lp = predict(base, fb, E[d["elo"]], E[d["opp"]])
torch.save(lp, ROOT / "data/generic_logp.pt")
hit, nll = score(lp, d["legal"], d["label"])
for sp in ("rapid", "blitz"):
    for s in ("train", "val"):
        k = np.array([r["speed"] == sp and r["split"] == s for r in d["meta"]])
        print(f"{sp:6} {s:5} n={k.sum():5} match {hit[k].mean():.2%} perplexity {math.exp(nll[k].mean()):.3f}")
rnd = (1 / d["legal"].sum(1).double()).mean().item()
print(f"random legal move would match {rnd:.2%}")
