"""Pick the recipe on the tuning games, then sit the final exam once."""
import json
from train import *

d = load_positions(); f = torch.load(ROOT / "data/features.pt"); games = np.array([r["game"] for r in d["meta"]])
enr = load_enrichment(ROOT / "models/enrichment.pt"); rnet = load_maia2(ROOT / "models/rapid_model.pt")
Er = rnet.elo_embedding.weight.detach().clone()
G = mix(torch.load(ROOT / "data/generic_logp.pt"), torch.load(ROOT / "data/generic_rapid_logp.pt"), 0.5)  # strongest generic bot
R = predict(rnet, f["rapid"], torch.load(ROOT / "data/me_direct_rapid-net_both.pt")["me"], Er[d["opp"]])
names = ["both_recent-heavy", "both_recent-only", "rapid_recent-only", "blitz_recent-heavy"]
P = {n: predict(enr.backbone, f["enriched"], torch.load(ROOT / f"data/me_{n}.pt")["me"]) for n in names}
S = lambda lp, v: score(lp[v], d["legal"][v], d["label"][v])
res = {}
for sp in ("rapid", "blitz"):
    v = rows(d, [sp], ["val"]); h0, n0 = S(G, v)
    print(f"\n== {sp} tuning games. Strongest generic: match {h0.mean():.2%} nll {n0.mean():.4f}")
    cand = []
    for n in names:
        for rest, base in (("generic", G), ("generic+rapid-tuned", mix(G, R, 0.5))):
            for w in (0.25, 0.5, 0.75):
                h, l = S(mix(base, P[n], w), v); cand.append((l.mean(), h.mean(), n, rest, w))
    h, l = S(mix(G, R, 0.5), v); cand.append((l.mean(), h.mean(), None, "generic+rapid-tuned", 0))
    cand.sort(key=lambda c: c[0])
    for c in cand[:6]: print(f"  nll {c[0]:.4f} match {c[1]:.2%} personal={c[2]} share={c[4]} rest={c[3]}")
    res[sp] = dict(zip(("nll", "match", "personal", "rest", "share"), cand[0]))
json.dump(res, open(ROOT / "results/recipe.json", "w"), indent=1)

if "--final" in sys.argv:
    out = {}
    for sp, c in res.items():
        t = rows(d, [sp], ["test"])
        base = G if c["rest"] == "generic" else mix(G, R, 0.5)
        lp = base if not c["personal"] else mix(base, P[c["personal"]], c["share"])
        h0, n0 = S(G, t); h, n = S(lp, t); hb, nb = S(torch.load(ROOT / "data/generic_logp.pt"), t)
        dh, dn = compare(h0, h, games[t]), compare(n0, n, games[t])
        print(f"\n## FINAL EXAM {sp}: {len(set(games[t]))} games, {len(t)} positions")
        print(f"   basic generic bot     match {hb.mean():.2%}  nll {nb.mean():.4f}")
        print(f"   strongest generic bot match {h0.mean():.2%}  nll {n0.mean():.4f}")
        print(f"   clone                 match {h.mean():.2%}  nll {n.mean():.4f}")
        print(f"   clone - strongest: match {dh[0]*100:+.2f} points [{dh[1]*100:+.2f},{dh[2]*100:+.2f}], nll {dn[0]:+.4f} [{dn[1]:+.4f},{dn[2]:+.4f}]")
        # is it Mihir in particular? swap in 100 other real players' numbers, everything else equal
        me = P[c["personal"] or names[0]]; _, mine = S(me, t)
        others = [ 
                  score(predict(enr.backbone, f["enriched"][t], enr.prototype_embeddings[i].cpu()), d["legal"][t], d["label"][t])[1].mean()
                  for i in range(5, 1100, 11)]
        print(f"   his 128 numbers predict him better than {np.mean(np.array(others) > mine.mean()):.0%} of {len(others)} other players' numbers (his {mine.mean():.4f}, best other {min(others):.4f})")
        out[sp] = dict(games=len(set(games[t])), n=len(t), basic=hb.mean(), generic=h0.mean(), clone=h.mean(), d_match=dh, d_nll=dn, beats_others=float(np.mean(np.array(others) > mine.mean())))
    json.dump(out, open(ROOT / "results/exam.json", "w"), indent=1)
