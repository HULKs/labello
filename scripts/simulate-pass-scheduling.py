"""Synthetic scheduling sensitivity experiment.

One tick per review, two per annotation. The horizon is 160 ticks.
The baseline uses pooled pass scores and FIFO reservations. The treatment
uses pass scores, a shared shortlist by remaining effort and terminal
Overview promotion. Both omit the age turn and future capacity estimates.
A class change costs two ticks and a pass change costs one. A worker can decline every voluntary suggestion. Each
image has up to three unfinished tasks. Task zero needs approval. Objects are
serial within a task. Reviewers cannot perform Overview after reviewing an
object on that image. No self-review exception, skips or overlapping shifts.
"""

from collections import defaultdict
from itertools import product
from random import Random


def run(seed, density, annotators, reviewers, preload, dwell, accept, adaptive):
    rng = Random(seed)
    images = range(96)
    workers = range(annotators + reviewers)
    # (image, task) -> [role, number of Objects before Overview]
    todo = {(i, t): [int(t == 0 and rng.random() < .65), rng.randrange(density + 1)]
            for i in images for t in range(3) if t == 0 or rng.random() < .4}
    upstream = {key: n for key, (_, n) in todo.items()}
    contributors = defaultdict(set)
    reserved = [[] for _ in workers]
    current = [None] * len(workers)
    done = [0] * len(workers)
    active = {}
    finished = {}
    switches = passes = followed = stayed = displaced = 0

    for tick in range(161):
        for w, (until, key) in list(active.items()):
            if until != tick:
                continue
            del active[w]
            i, t = key
            role, pending = todo[key]
            if pending:
                todo[key][1] -= 1
                contributors[i].add(w)
            elif not role and t == 0:
                todo[key] = [1, upstream[key]]
            else:
                del todo[key]
                if all((i, task) not in todo for task in range(3)):
                    finished[i] = tick
            done[w] += 1

        held = {key for _, key in active.values()}
        held.update(key for block in reserved for key in block)
        distance = defaultdict(int)
        effort = defaultdict(int)
        for (i, t), (role, n) in todo.items():
            distance[i] += 1
            effort[i] += (n + 1) * (2 if not role and t == 0 else 1)
        leading = set(sorted(distance, key=lambda i: (distance[i], effort[i], i))[:32])

        for w in workers:
            if w in active:
                continue
            role = int(w >= annotators)
            old = current[w]
            queues = defaultdict(list)
            for key, (r, n) in todo.items():
                i, task = key
                if r != role or key in held or (r and not n and w in contributors[i]):
                    continue
                downstream = task == 0 and not r
                rank = (distance[i], effort[i] if adaptive else 0, bool(n or downstream), n, i)
                weight = .25 ** (distance[i] - 1) / (n + 1) / (2 if downstream else 1)
                if adaptive and i not in leading and (n or downstream or distance[i] > 1):
                    weight /= 2
                queues[task, bool(n)].append((rank, key, weight))
            if not queues and not reserved[w]:
                continue
            for candidates in queues.values():
                candidates.sort()
            scores = {q: sum(x[2] for x in rows[:8]) for q, rows in queues.items()}
            if reserved[w]:
                scores.setdefault(old, 0)
            if not adaptive:
                # The previous policy pooled both passes for the same task.
                for task in {q[0] for q in scores}:
                    both = sorted(queues[task, True] + queues[task, False])
                    if both:
                        first = task, bool(todo[both[0][1]][1])
                        scores[first] = sum(x[2] for x in both[:8])
                        scores.pop((task, not first[1]), None)
            choice = max(scores, key=lambda q: (scores[q], q == old, -q[0]))
            if old and (queues[old] or reserved[w]):
                sibling = old[0], not old[1]
                current_score = max((s for q, s in scores.items()
                                     if q == old or (not adaptive and q[0] == old[0])), default=0)
                if done[w] < dwell:
                    choice = old
                elif adaptive and scores.get(sibling, 0) > 1.25 * current_score:
                    choice = sibling
                elif choice[0] == old[0] or scores[choice] <= 1.5 * current_score:
                    choice = old
                if choice != old:
                    if accept:
                        followed += 1
                    else:
                        stayed += 1
                        done[w] = 0
                        choice = old
            elif old and adaptive and queues[old[0], not old[1]]:
                choice = old[0], not old[1]
            delay = 0
            if old != choice:
                held.difference_update(reserved[w])
                reserved[w].clear()
                if old:
                    if old[0] == choice[0]:
                        passes += 1
                        delay = 1
                    else:
                        switches += 1
                        delay = 2
                done[w] = 0
                current[w] = choice
            block = reserved[w]
            free = [row[1] for row in queues[choice]]
            if (adaptive and block and not choice[1] and (role or choice[0])
                    and distance[block[0][0]] > 1):
                terminal = next((key for key in block + free if distance[key[0]] == 1), None)
                if terminal:
                    if terminal in block:
                        block.remove(terminal)
                    else:
                        free.remove(terminal)
                        held.add(terminal)
                    block.insert(0, terminal)
                    displaced += 1
            added = free[:preload + 1 - len(block)]
            block.extend(added)
            held.update(added)
            active[w] = tick + 2 - role + delay, block.pop(0)
        assert len(held) == len(active) + sum(map(len, reserved))

    return (len(finished), switches, passes, followed, stayed, displaced)


if __name__ == '__main__':
    print('density,annotators,reviewers,preload,dwell,accept,adaptive,finished,classChanges,passChanges,'
          'followed,stayed,displaced')
    for scenario in product((1, 5), (1, 4), (1, 3), (1, 2, 5),
                            (4, 8, 16, 32), (0, 1), (0, 1)):
        print(*scenario, *run(42, *scenario), sep=',')
