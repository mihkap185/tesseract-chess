#!/usr/bin/env python3
# Turns web/site/clone/clone.json into clone.txt, a plain-text copy the native bot embeds.
#   line 1: share earlyShare homeNeeds tuned care
#   line 2: the 1,880 moves the networks score, in order
#   then one line per book position: "<placement> <turn> <castling>|move chance move chance ..."
import json, os
here = os.path.dirname(os.path.abspath(__file__))
d = json.load(open(os.path.join(here, '../../site/clone/clone.json')))
with open(os.path.join(here, 'clone.txt'), 'w') as f:
    f.write(' '.join(repr(float(d[k])) for k in ('share', 'earlyShare', 'homeNeeds', 'tuned', 'care')) + '\n')
    f.write(' '.join(d['vocab']) + '\n')
    for fen, moves in d['book'].items():
        f.write(fen + '|' + ' '.join(f'{m} {p!r}' for m, p in moves.items()) + '\n')
print('clone.txt:', len(d['vocab']), 'moves,', len(d['book']), 'book positions')
