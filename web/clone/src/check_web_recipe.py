"""Does rounding to 8 bits, or using two networks, change how well the website version plays like him?"""
from train import *
from export_web import round_net, SHARE, TUNED, CARE
from mistakes import analyse, win
d = load_positions(); games = np.array([r["game"] for r in d["meta"]])
f = torch.load(ROOT / "data/features.pt")
nets = lambda: (load_maia2(ROOT / "models/rapid_model.pt"), load_enrichment(ROOT / "models/enrichment.pt").backbone)
rv, pv = (torch.load(ROOT / f"data/{n}.pt")["me"] for n in ("me_direct_rapid-net_both", "me_rapid_recent-only"))
def two(rn, en, t, fresh):
    Er = rn.elo_embedding.weight.detach().cpu(); o = Er[d["opp"][t]]
    fr, fe = (features(n, d["before"][t]) if fresh else f[k][t] for n, k in ((rn, "rapid"), (en, "enriched")))
    return mix(mix(predict(rn, fr, Er[d["elo"][t]], o), predict(rn, fr, rv, o), TUNED), predict(en, fe, pv), SHARE)
for s in ("val", "test"):
    t = rows(d, ["rapid"], [s]); a = two(*nets(), t, False); q = two(*map(round_net, nets()), t, True)
    for name, lp in (("full precision", a), ("8-bit", q)):
        h, n = score(lp, d["legal"][t], d["label"][t]); print(s, name, f"match {h.mean():.2%} nll {n.mean():.4f}")
    qa, qq = (legal_only(x, d["legal"][t]).exp() for x in (a, q)); print("   average probability moved by rounding:", f"{(qa-qq).abs().sum(1).mean().item()/2:.3%}")
    keep = t if len(t) < 700 else t[torch.randperm(len(t), generator=torch.Generator().manual_seed(0))[:700]]
    at = {int(i): k for k, i in enumerate(t)}; pr = qq[[at[int(i)] for i in keep]]
    R = analyse([d["meta"][i]["fen"] for i in keep], d["label"][keep].tolist(), pr)
    for care in (0, .02, .025, .03, .035, .04):
        loss, bl = [], []
        for r in R:
            p = np.array([x[0] for x in r["bot"]]); l = np.array([x[1] for x in r["bot"]])
            p = p * np.exp(-care * (l - l.min())); p /= p.sum(); loss.append(p @ l); bl.append(p @ (l >= 15))
        his = np.array([r["his"] for r in R]); print(f"   care {care}: blunders him {(his>=15).mean():.1%} clone {np.mean(bl):.1%}; win% lost him {his.mean():.2f} clone {np.mean(loss):.2f}")
