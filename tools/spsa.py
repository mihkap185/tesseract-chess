#!/usr/bin/env python3
"""SPSA tuning of Tesseract's hidden search params (setoption name T_<param>).

usage: tools/spsa.py <engine> <stop HH:MM> [state.json]
Each iteration: perturb all params by +-c, play a small match (plus vs minus) with tools' ./match,
update theta += R * c * (W - L) * delta. State is saved every iteration so it can resume.
"""
import json, os, random, re, subprocess, sys, time, datetime

ENGINE = sys.argv[1]
STOP = sys.argv[2]
STATE = sys.argv[3] if len(sys.argv) > 3 else "data/spsa_state.json"
GAMES, CONC, TC = 16, 8, "5+0.05"
R = 0.01

# name: (start, min, max, c)
PARAMS = {
    "rfpMargin": (72, 30, 150, 8), "rfpDepth": (8, 4, 12, 1), "razorMargin": (262, 100, 500, 25),
    "nmpBase": (5, 2, 6, 1), "nmpDiv": (4, 2, 5, 1), "nmpEvalDiv": (205, 80, 400, 20),
    "lmpBase": (3, 1, 8, 1), "futBase": (93, 30, 200, 10), "futMul": (112, 40, 200, 10),
    "futDepth": (8, 4, 12, 1), "seeQuiet": (60, 20, 150, 8), "seeNoisy": (23, 5, 80, 4),
    "histPrune": (3952, 1000, 10000, 400), "seDepth": (7, 4, 10, 1), "qsFutility": (141, 50, 300, 15),
    "histBonusMul": (279, 100, 600, 30), "histBonusMax": (2715, 1000, 5000, 250), "aspDelta": (14, 5, 40, 3),
    "lmrQBase": (80, 30, 150, 8), "lmrQDiv": (238, 150, 350, 20), "lmrNBase": (14, -20, 80, 8),
    "lmrNDiv": (336, 200, 500, 30), "softPct": (65, 30, 100, 6), "hardMul": (308, 150, 500, 30), "npCorrW": (64, 0, 160, 8),
}

def log(msg):
    print(f"[{datetime.datetime.now():%m-%d %H:%M:%S}] {msg}", flush=True)

def past_stop():
    h, m = map(int, STOP.split(":"))
    now = datetime.datetime.now()
    stop = now.replace(hour=h, minute=m, second=0, microsecond=0)
    if stop < now - datetime.timedelta(hours=12):  # stop time is tomorrow
        stop += datetime.timedelta(days=1)
    return now >= stop

def opts(vals):
    return "Hash=16," + ",".join(f"T_{k}={v}" for k, v in vals.items())

state = {"k": 0, "theta": {k: float(v[0]) for k, v in PARAMS.items()}, "games": 0}
if os.path.exists(STATE):
    state = json.load(open(STATE))
    log(f"resumed at iteration {state['k']}")

while not past_stop():
    k = state["k"] + 1
    theta = state["theta"]
    delta = {n: random.choice((-1, 1)) for n in PARAMS}
    plus, minus = {}, {}
    for n, (s, lo, hi, c) in PARAMS.items():
        plus[n] = int(round(min(hi, max(lo, theta[n] + c * delta[n]))))
        minus[n] = int(round(min(hi, max(lo, theta[n] - c * delta[n]))))
    env = dict(os.environ, MATCH_SEED=str(random.getrandbits(40)))
    out = subprocess.run(["./match", ENGINE, ENGINE, str(GAMES), str(CONC), TC, "0", "5", opts(plus), opts(minus)],
                         capture_output=True, text=True, env=env).stderr
    m = re.search(r"FINAL games \d+: \+(\d+) =(\d+) -(\d+)", out)
    if not m:
        log("match failed:\n" + out[-500:])
        time.sleep(10)
        continue
    w, d, l = map(int, m.groups())
    for n, (s, lo, hi, c) in PARAMS.items():
        theta[n] = min(hi, max(lo, theta[n] + R * c * (w - l) * delta[n]))
    state["k"], state["games"] = k, state["games"] + w + d + l
    json.dump(state, open(STATE, "w"), indent=1)
    if k % 10 == 0:
        log(f"iter {k} games {state['games']} last +{w}={d}-{l} theta " +
            " ".join(f"{n}={theta[n]:.1f}" for n in PARAMS))
log("stop time reached")
