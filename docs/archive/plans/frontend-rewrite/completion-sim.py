"""One tick is one unit of labor. 0=needs annotation, 1=submitted, 2=done."""
from random import Random
from statistics import mean

POLICIES = ('window', 'off', 'image only', 'responsive', 'batches')

def simulate(seed, policy):
    rng = Random(seed)
    state = [[2 if rng.random() < p else 0 for p in (.86,.72,.55,0)] for _ in range(240)]
    effort = [[rng.randint(2,5) for _ in row] for row in state]
    roles = [0]*6 + [1]*2
    last = [None]*8
    dwell = [0]*8
    switches = [0]*8
    jobs = {}
    history = []
    for tick in range(2001):
        for w,(end,i,t) in list(jobs.items()):
            if end == tick:
                state[i][t] = 1 if roles[w] == 0 and t in (1,3) else 2
                del jobs[w]
        remaining = [row.count(0)+row.count(1) for row in state]
        history.append(remaining.count(0))
        if history[-1] == len(state):
            break
        held = {(i,t) for _,i,t in jobs.values()}
        for w, role in enumerate(roles):
            if w in jobs:
                continue
            choices = {}
            counts = [sum(row[t] >= 1+role for row in state) for t in range(4)]
            for t in range(4):
                if policy == 'window' and counts[t] > min(counts)+5:
                    continue
                ids = [i for i,row in enumerate(state) if row[t] == role and (i,t) not in held]
                if not ids:
                    continue
                if policy not in ('window','off'):
                    ids.sort(key=lambda i: (remaining[i], i))
                direct = role == 1 or t not in (1,3)
                score = sum((1 if direct else .5) / (4**(remaining[i]-1)) for i in ids[:8])
                choices[t] = score, ids[0]
            if not choices:
                continue
            old = last[w]
            if policy in ('responsive','batches'):
                t = max(choices, key=lambda k:(choices[k][0], k==old, -k))
                if policy == 'batches' and old in choices and (dwell[w]<8 or choices[t][0]<=1.5*choices[old][0]):
                    t = old
            else:
                # Workers stay in their chosen workflow until it runs out or is gated.
                t = old if old in choices else min(choices, key=lambda k:(k-w)%4)
            if t != old:
                switches[w] += int(old is not None)
                dwell[w] = 0
            dwell[w] += 1
            last[w] = t
            i = choices[t][1]
            held.add((i,t))
            jobs[w] = tick+(1 if role else effort[i][t]),i,t
    return [history[min(k,len(history)-1)] for k in (80,160,240)], tick, mean(switches),history[-1]

if __name__ == '__main__':
    for p in POLICIES:
        runs = [simulate(seed,p) for seed in range(5)]
        print(p, [mean(r[0][j] for r in runs) for j in range(3)],
              *(round(mean(r[j] for r in runs),2) for j in (1,2,3)))
