"""Website question: how much of the clone survives with fewer networks to download? (rapid only)

Candidates are chosen on the tuning games. The exam games are then scored for the chosen one; they were
already used once for the full clone, so treat that number as a check, not a fresh exam.
"""
import json
from train import *

d = load_positions(); f = torch.load(ROOT / "data/features.pt"); games = np.array([r["game"] for r in d["meta"]])
enr = load_enrichment(ROOT / "models/enrichment.pt"); rnet = load_maia2(ROOT / "models/rapid_model.pt")
Er = rnet.elo_embedding.weight.detach().cpu().clone()
keep = rows(d, ["rapid"], ["val", "test"])
at = {int(i): k for k, i in enumerate(keep)}
V, T = (torch.tensor([at[int(i)] for i in rows(d, ["rapid"], [s])]) for s in ("val", "test"))
legal, label, g = d["legal"][keep], d["label"][keep], games[keep]
base, rap = torch.load(ROOT / "data/generic_logp.pt")[keep], torch.load(ROOT / "data/generic_rapid_logp.pt")[keep]
G = mix(base, rap, 0.5)
opp = Er[d["opp"][keep]]
vec = lambda n: torch.load(ROOT / f"data/{n}.pt")["me"]
R = {n: predict(rnet, f["rapid"][keep], vec(f"me_direct_rapid-net_{n}"), opp) for n in ("both", "rapid", "blitz")}
P = {n: predict(enr.backbone, f["enriched"][keep], vec(f"me_{n}")) for n in ("rapid_recent-only", "both_recent-heavy", "both_recent-only", "rapid_recent-heavy")}
full = mix(mix(G, R["both"], 0.5), P["rapid_recent-only"], 0.25)
C = {"full clone (3 networks)": full, "strongest generic (2 networks)": G, "1: rapid net, generic": rap}
for n, r in R.items():
    for w in (0.5, 0.75, 1.0): C[f"1: rapid net, {n} numbers x{w}"] = mix(rap, r, w) if w < 1 else r
for n, p in P.items(): C[f"1: enriched net, {n}"] = p
C["1: rapid net, generic+both+rapid"] = torch.logsumexp(torch.stack([rap, R["both"], R["rapid"]]), 0) - math.log(3)
for w in (0.25, 0.5): C[f"2: rapid net + enriched x{w}"] = mix(mix(rap, R["both"], 0.5), P["rapid_recent-only"], w)
S = {k: score(x, legal, label) for k, x in C.items()}
print("tuning games (pick here)")
for k, (h, n) in sorted(S.items(), key=lambda kv: kv[1][1][V].mean()): print(f"  nll {n[V].mean():.4f} match {h[V].mean():.2%}  {k}")
best = min((k for k in S if k.startswith("1:")), key=lambda k: S[k][1][V].mean())
two = min((k for k in S if k.startswith("2:")), key=lambda k: S[k][1][V].mean())
print("\nexam games"); out = {"picked": best}
for k in ("strongest generic (2 networks)", "1: rapid net, generic", best, two, "full clone (3 networks)"):
    h, n = S[k]; h0, n0 = S["full clone (3 networks)"]
    dh, dn = compare(h0[T], h[T], g[T]), compare(n0[T], n[T], g[T])
    out[k] = dict(match=h[T].mean(), nll=n[T].mean(), vs_full_match=dh, vs_full_nll=dn)
    print(f"  match {h[T].mean():.2%} nll {n[T].mean():.4f}  vs full {dh[0]*100:+.2f} [{dh[1]*100:+.2f},{dh[2]*100:+.2f}]  nll {dn[0]:+.4f} [{dn[1]:+.4f},{dn[2]:+.4f}]  {k}")
h, n = S[best]; h0, n0 = S["1: rapid net, generic"]
print("one-network clone vs the same network untuned:", compare(h0[T], h[T], g[T]), compare(n0[T], n[T], g[T]))
json.dump(out, open(ROOT / "results/one_network.json", "w"), indent=1)
