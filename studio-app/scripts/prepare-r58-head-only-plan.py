"""Derive a head-only trial from candidate 02; no quality-probe based tuning."""
import copy
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
folder = root / 'verification/r58-hair-repair'
plan = json.loads((folder/'candidate-02-strokes.json').read_text(encoding='utf8'))
# Source-visible shoulder starts at the independently reviewed native y=2810.
# Reject entire disks crossing this boundary, splitting paths at rejected points.
roi = [1200, 1950, 2300, 2810]
operations = []
removed = 0
for op in plan['operations']:
    segment = []
    def flush():
        if segment:
            item = copy.deepcopy(op)
            item['points'] = list(segment)
            operations.append(item)
            segment.clear()
    for x, y in op['points']:
        r = op['radiusPixels']
        sx, sy = x+1370, y+2080
        if sx-r >= roi[0] and sy-r >= roi[1] and sx+r <= roi[2] and sy+r <= roi[3]-.5:
            segment.append([x,y])
        else:
            removed += 1
            flush()
    flush()
plan['description'] = 'Head-only source-traced manual trial. Candidate 02 rejected for shoulder erasure; paths split before any disk crosses protected shoulder. No probe-driven tuning. Not an automatic matting algorithm.'
plan['parentPlan'] = 'candidate-02-strokes.json'
plan['repairRegionXYXY'] = roi
plan['removedUnsafeCenters'] = removed
plan['operations'] = operations
out = folder/'candidate-03-strokes.json'
assert not out.exists(), 'Preserve frozen candidates'
out.write_text(json.dumps(plan, indent=2)+'\n', encoding='utf8')
print(json.dumps({'operations':len(operations),'points':sum(len(o['points']) for o in operations),'removed':removed}))
