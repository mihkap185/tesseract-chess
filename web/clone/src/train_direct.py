"""Stage 2b: same idea, but straight on Maia-2's own rapid and blitz networks.

Start from the 128 numbers for "a player rated 1700" and let Mihir's games move them.
The opponent keeps their own rating's numbers.
"""
from train import *

d = load_positions(); games = np.array([r["game"] for r in d["meta"]])
feats = torch.load(ROOT / "data/features.pt"); generic = torch.load(ROOT / "data/generic_logp.pt")
nets = {"blitz-net": load_maia2(ROOT / "models/maia2.pt"), "rapid-net": load_maia2(ROOT / "models/rapid_model.pt")}
F_ = {"blitz-net": feats["base"], "rapid-net": features(nets["rapid-net"], d["before"])}
feats["rapid"] = F_["rapid-net"]; torch.save(feats, ROOT / "data/features.pt")
E = {k: n.elo_embedding.weight.detach().cpu().clone() for k, n in nets.items()}
G = {"blitz-net": generic, "rapid-net": predict(nets["rapid-net"], F_["rapid-net"], E["rapid-net"][d["elo"]], E["rapid-net"][d["opp"]])}
torch.save(G["rapid-net"], ROOT / "data/generic_rapid_logp.pt")
val = {sp: rows(d, [sp], ["val"]) for sp in ("rapid", "blitz")}
res = {sp: [] for sp in val}
for sp, v in val.items():
    for k in nets:
        h, n = score(G[k][v], d["legal"][v], d["label"][v]); res[sp].append((n.mean(), h.mean(), f"generic {k}"))
    h, n = score(mix(G["blitz-net"][v], G["rapid-net"][v], .5), d["legal"][v], d["label"][v]); res[sp].append((n.mean(), h.mean(), "generic, both nets averaged"))
for k, net in nets.items():
    for name, speeds in dict(rapid=["rapid"], blitz=["blitz"], both=["rapid", "blitz"]).items():
        idx = rows(d, speeds, ["train"]); w = 0.5 ** (days_old(d["meta"], idx) / 365)
        s = E[k][d["elo"][idx[-200:]].mode().values]
        me = train(net, F_[k][idx], d["label"][idx], s, w, updates=120, opp=E[k][d["opp"][idx]])
        torch.save(dict(start=s, me=me), ROOT / f"data/me_direct_{k}_{name}.pt")
        for sp, v in val.items():
            lp = predict(net, F_[k][v], me, E[k][d["opp"][v]])
            for m in (0.0, 0.5):
                h, n = score(mix(lp, G[k][v], m), d["legal"][v], d["label"][v])
                res[sp].append((n.mean(), h.mean(), f"{k} tuned on {name}, mix {m}"))
        print(k, name, flush=True)
for sp in res:
    print("\n==", sp)
    for n, h, t in sorted(res[sp]): print(f"  nll {n:.4f} match {h:.2%}  {t}")
