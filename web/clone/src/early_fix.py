"""Choose the fix for early moves on odd games, check it on even games, then list what is left over in unusual openings."""
from core import *
from clone import Clone
import itertools
D = torch.load(ROOT / "data/early.pt", weights_only=False); P, L, Y, lost, home = (D[k] for k in ("P", "L", "Y", "lost", "home"))
rest = mix(P["rapid net, generic"], P["rapid net, his numbers"], 0.5); ply = torch.tensor(D["ply"])
def final(share, care, h):
    lp = mix(rest, P["enriched net"], share) - care * lost + math.log(h) * home
    return legal_only(lp, L)
def row(lp, k):
    q = lp[k].exp(); n = -lp[k].gather(1, Y[k][:, None]).mean().item()
    return n, (lp[k].argmax(1) == Y[k]).double().mean().item(), (q * lost[k]).sum(1).mean().item(), (q * home[k]).sum(1).mean().item()
odd, even = D["odd"], ~D["odd"]; res = []
for s, c, h in itertools.product((.25, .5, .75), (.035, .05, .07), (1, .3, .1, .03)):
    res.append((row(final(s, c, h), odd), row(final(s, c, h), even), (s, c, h)))
res.sort(key=lambda r: r[0][0])
now = next(r for r in res if r[2] == (.25, .035, 1))
for tag, r in [("now", now)] + [("best", r) for r in res[:5]]:
    print(tag, "share/care/home", r[2], "| choose: nll %.3f match %.1f%% lost %.2f home %.2f%%" % (r[0][0], 100*r[0][1], r[0][2], 100*r[0][3]), "| check: nll %.3f match %.1f%% lost %.2f home %.2f%%" % (r[1][0], 100*r[1][1], r[1][2], 100*r[1][3]))
a, b = (final(*x) for x in ((.25, .035, 1), res[0][2])); k = even
nl = lambda lp: -lp[k].gather(1, Y[k][:, None])[:, 0].double().numpy()
print("check games, nll change with 95% range:", compare(nl(a), nl(b), D["G"][k.numpy()]))
