"""Paired scheduling experiment. A tick represents one unit of labor."""
from random import Random
from statistics import mean


def simulate(seed, completion, arrivals=False, slow=False, opt_out=False, dense=False):
    rng = Random(seed)
    count = 240
    tasks = range(4)
    state = [[2 if rng.random() < p else 0 for p in (.86, .72, .55, 0)]
             for _ in range(count)]
    objects = [[rng.randrange(9) if dense else 0 for _ in tasks] for _ in state]
    pending = [row.copy() for row in objects]
    cost = [[rng.randint(2, 5) for _ in tasks] for _ in state]
    admission = [max(0, i - 40) if arrivals else 0 for i in range(count)]
    jobs = {}
    last = [None] * 8
    dwell = [0] * 8
    history = []
    switches = 0
    for tick in range(6001):
        for worker, (end, image, task) in list(jobs.items()):
            if tick == end:
                if pending[image][task]:
                    pending[image][task] -= 1
                elif worker < 6 and task in (1, 3):
                    state[image][task] = 1
                    pending[image][task] = objects[image][task]
                else:
                    state[image][task] = 2
                dwell[worker] += 1
                del jobs[worker]
        distance = [sum(s != 2 for s in row) for row in state]
        history.append(sum(d == 0 and admission[i] <= tick for i, d in enumerate(distance)))
        if history[-1] == count:
            return history[min(80, tick)], history[min(160, tick)], tick, switches / 8
        held = {(i, t) for _, i, t in jobs.values()}
        for worker in range(8):
            if worker in jobs:
                continue
            role = int(worker >= 6)
            totals = [sum(row[t] >= role + 1 for i, row in enumerate(state)
                          if admission[i] <= tick) for t in tasks]
            choices = {}
            for t in tasks:
                if not completion and totals[t] > min(totals) + 5:
                    continue
                ids = [i for i, row in enumerate(state)
                       if admission[i] <= tick and row[t] == role and (i, t) not in held]
                if not ids:
                    continue
                downstream = role == 0 and t in (1, 3)
                if completion:
                    ids.sort(key=lambda i: (distance[i], downstream or pending[i][t] > 0,
                                            pending[i][t], i))
                score = sum((.5 if downstream else 1) * .25 ** (distance[i] - 1)
                            / (pending[i][t] + 1) for i in ids[:8])
                choices[t] = score, ids[0]
            if not choices:
                continue
            old = last[worker]
            if completion:
                t = max(choices, key=lambda k: (choices[k][0], k == old, -k))
                if old in choices and (dwell[worker] < 8 or
                                       choices[t][0] <= 1.5 * choices[old][0] or
                                       (opt_out and worker % 2 == 0)):
                    t = old
            else:
                t = old if old in choices else min(choices, key=lambda k: (k - worker) % 4)
            if old != t:
                switches += int(old is not None)
                dwell[worker] = 0
            last[worker] = t
            i = choices[t][1]
            held.add((i, t))
            duration = (4 if slow else 1) if role else cost[i][t]
            jobs[worker] = tick + duration, i, t
    raise AssertionError("dataset did not drain")


if __name__ == "__main__":
    for scenario in ({}, {"arrivals": True}, {"slow": True}, {"opt_out": True}, {"dense": True}):
        for completion in (False, True):
            runs = [simulate(seed, completion, **scenario) for seed in range(5)]
            print(scenario, "completion" if completion else "window",
                  [round(mean(values), 2) for values in zip(*runs)], flush=True)
