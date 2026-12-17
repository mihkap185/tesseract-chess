"""Positions for the website's 'how it works' section: held-back games, scored with the version that never saw them."""
from train import *
from export_web import SHARE, TUNED, CARE
from mistakes import Engine, win, judge
d = load_positions(); f = torch.load(ROOT / "data/features.pt"); t = rows(d, ["rapid"], ["test"])
print("positions used in the end:", len(d["meta"]), "games:", len({r["game"] for r in d["meta"]}))
rn = load_maia2(ROOT / "models/rapid_model.pt"); en = load_enrichment(ROOT / "models/enrichment.pt").backbone; E = rn.elo_embedding.weight.detach().cpu(); o = E[d["opp"][t]]
rv, pv = (torch.load(ROOT / f"data/{x}.pt")["me"] for x in ("me_direct_rapid-net_both", "me_rapid_recent-only"))
P = legal_only(mix(mix(predict(rn, f["rapid"][t], E[d["elo"][t]], o), predict(rn, f["rapid"][t], rv, o), TUNED), predict(en, f["enriched"][t], pv), SHARE), d["legal"][t]).exp()
names = list(VOCAB); e = Engine(); import mistakes
def best(fen, nodes=1500000):
    return e.say(f"position fen {fen}\ngo nodes {nodes}", "bestmove")[-1].split()[1]
J = json.loads((ROOT / "data/judged.json").read_text()); seen = {"right": 0, "wrong": 0}; out = []
for k, i in enumerate(t.tolist()):
    r = d["meta"][i]; b = chess.Board(r["fen"]); n = len(b.piece_map())
    if not 14 <= n <= 28: continue
    ms = torch.where(P[k] > .01)[0].tolist(); y = int(d["label"][i]); ms2 = set(ms) | {y}
    if any(f"{r['fen']}|{names[m]}" not in J for m in ms2): continue
    v = {m: J[f"{r['fen']}|{names[m]}"] for m in ms2}; top = max(v.values())
    q = {m: P[k, m].item() * math.exp(-CARE * (top - v[m])) for m in ms}; s = sum(q.values()); q = {m: x / s for m, x in q.items()}
    g = max(q, key=q.get); lost = top - v[y]
    kind = "right" if g == y and q[g] > .35 and lost > 8 else "wrong" if g != y and q.get(y, 0) < .15 and lost < 4 and q[g] > .4 else None
    if not kind: continue
    bm = best(r["fen"], 300000)
    if bm == names[y] and kind == "right": continue
    S = lambda m: b.san(chess.Move.from_uci(m))
    out.append((kind, r["fen"], "played " + S(names[y]), "engine " + S(bm), f"lost {lost:.0f}", ", ".join(f"{S(names[m])} {x:.0%}" for m, x in sorted(q.items(), key=lambda z: -z[1])[:5])))
for kind in ("right", "wrong"):
    L = [x for x in out if x[0] == kind]; print(kind, len(L)); [print("  ", " | ".join(x[1:])) for x in L[:22]]
