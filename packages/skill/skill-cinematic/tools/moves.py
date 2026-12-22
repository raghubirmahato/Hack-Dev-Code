"""Turns motion-capture recordings (BVH) into the small file of moves the video studio plays.

    python moves.py <folder of .bvh files> <out.npz>

The recordings are from the CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu), free to use in any work.
Each move keeps, at 30 frames a second, how every joint is turned in the world, and where the hips are, in legs' lengths."""
import os
import sys

import numpy as np

# name: (recording, from second, to second, kind). 'gait' moves are cut to whole strides that repeat.
MOVES = {
    'walk': ('07_01', 0, 0, 'gait'), 'walk calm': ('08_01', 0, 0, 'gait'), 'walk brisk': ('07_12', 0, 0, 'gait'), 'walk slow': ('16_34', 0, 0, 'gait'),
    'stroll': ('16_15', 0, 0, 'gait'), 'run': ('09_01', 0, 0, 'gait'), 'run fast': ('09_04', 0, 0, 'gait'), 'jog': ('35_17', 0, 0, 'gait'),
    'stand': ('137_28', .5, 6, 'stay'), 'wait': ('40_10', 1, 21, 'stay'), 'wait bored': ('40_11', 1, 21, 'stay'), 'stand old': ('137_32', .5, 20, 'stay'), 'talk': ('18_08', 1, 17, 'stay'),
    'listen': ('19_08', 1, 17, 'stay'), 'argue': ('18_10', 1, 15, 'stay'), 'wave': ('141_16', .3, 0, 'stay'), 'point': ('13_28', 1, 25, 'stay'), 'laugh': ('13_14', 1, 19, 'stay'), 'drink': ('13_09', .3, 9, 'stay'),
    'sit down': ('14_36', .5, 16, 'stay'), 'sit high': ('13_02', 2.6, 14, 'stay'), 'sit thinking': ('13_04', 3, 30, 'stay'), 'pick up': ('143_11', .3, 0, 'stay'), 'signal': ('14_26', 1, 30, 'stay'),
    'dance': ('60_01', .5, 18, 'stay'), 'dance partner': ('61_01', .5, 18, 'stay'), 'ballet': ('05_05', .2, 7.4, 'stay'), 'whirl': ('55_01', .5, 14, 'stay'),
}
JOINTS = ['Hips', 'LowerBack', 'Spine', 'Spine1', 'Neck', 'Neck1', 'Head'] + [s + j for s in ('Left', 'Right') for j in ('Shoulder', 'Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot', 'ToeBase')]
AXES = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)   # Recorded with y up; Blender has z up and people face -y.


def read(path):
    """Names, parents, offsets, then for each frame the hip position and every joint's turn in the world."""
    names, parents, offs, chans, stack = [], [], [], [], []
    lines = iter(open(path))
    for ln in lines:
        w = ln.split()
        if not w:
            continue
        if w[0] in ('ROOT', 'JOINT'):
            names.append(w[1])
            parents.append(stack[-1] if stack else -1)
            new = len(names) - 1
        elif w[0] == 'End':
            new = -2
        elif w[0] == '{':
            stack.append(new)
        elif w[0] == '}':
            stack.pop()
        elif w[0] == 'OFFSET' and stack[-1] >= 0:
            offs.append([float(x) for x in w[1:4]])
        elif w[0] == 'CHANNELS':
            chans.append(w[2:])
        elif w[0] == 'Frames:':
            n = int(w[1])
        elif w[0] == 'Frame':
            step = float(w[2])
            break
    data = np.array([[float(x) for x in ln.split()] for ln in lines if ln.strip()])[:n]
    W, k = np.zeros((len(data), len(names), 3, 3)), 0
    for j, ch in enumerate(chans):
        R = np.broadcast_to(np.eye(3), (len(data), 3, 3))
        for c in ch:
            if c.endswith('rotation'):
                a = np.radians(data[:, k])
                m = np.zeros((len(data), 3, 3))
                i = 'XYZ'.index(c[0])
                u, v = (i + 1) % 3, (i + 2) % 3
                m[:, i, i] = 1
                m[:, u, u] = m[:, v, v] = np.cos(a)
                m[:, v, u], m[:, u, v] = np.sin(a), -np.sin(a)
                R = R @ m
            k += 1
        W[:, j] = R if parents[j] < 0 else W[:, parents[j]] @ R
    return names, parents, np.array(offs) @ AXES.T, step, data[:, :3] @ AXES.T, AXES @ W @ AXES.T


def quats(R):
    """Rotation matrices to quaternions (w, x, y, z), without jumps of sign along the first axis."""
    m = R.reshape(-1, 3, 3)
    q = np.empty((len(m), 4))
    q[:, 0] = np.sqrt(np.maximum(0, 1 + m[:, 0, 0] + m[:, 1, 1] + m[:, 2, 2])) / 2
    q[:, 1] = np.copysign(np.sqrt(np.maximum(0, 1 + m[:, 0, 0] - m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 2, 1] - m[:, 1, 2])
    q[:, 2] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] + m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 0, 2] - m[:, 2, 0])
    q[:, 3] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] - m[:, 1, 1] + m[:, 2, 2])) / 2, m[:, 1, 0] - m[:, 0, 1])
    q = (q / np.linalg.norm(q, axis=1, keepdims=True)).reshape(*R.shape[:-2], 4)
    for i in range(1, len(q)):
        q[i] *= np.where((q[i] * q[i - 1]).sum(-1, keepdims=True) < 0, -1, 1)
    return q


def yaw(a):
    c, s = np.cos(a), np.sin(a)
    z, o = np.zeros_like(c), np.ones_like(c)
    return np.stack([np.stack([c, -s, z], -1), np.stack([s, c, z], -1), np.stack([z, z, o], -1)], -2)


def convert(path, a, b, kind):
    names, parents, offs, step, pos, W = read(path)
    leg = np.linalg.norm(offs[names.index('LeftLeg')]) + np.linalg.norm(offs[names.index('LeftFoot')])
    pos, offs = pos / leg, offs / leg
    pos, W = pos[2:], W[2:]   # The first frame is a pose for measuring, not a move.
    lo, hi = int(a / step), int(b / step) if b else len(pos)
    pos, W = pos[lo:hi], W[lo:hi]
    face = lambda R: np.arctan2(-R[..., 0, 1], R[..., 1, 1])   # How far the hips are turned from facing -y.
    if kind == 'gait':
        go = pos[-1] - pos[0]
        turn = np.arctan2(go[0], -go[1])
    else:
        turn = np.angle(np.exp(1j * face(W[:round(1 / step), 0])).mean())
    Z = yaw(np.array(-turn))
    pos, W = pos @ Z.T, Z @ W
    every = max(1, round(1 / 30 / step))
    pos, W = pos[::every], W[::every]
    if kind == 'gait':
        # Whole strides, from where the pose comes back closest to itself.
        legs = [names.index(n) for n in ('LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftArm', 'RightArm', 'Spine1')]
        f = W[:, legs].reshape(len(W), -1)
        best = None
        for i in range(len(f)):
            for j in range(i + 15, min(i + 130, len(f) - 1)):
                still = np.linalg.norm(f[i] - f[j]) + np.linalg.norm((f[i + 1] - f[i]) - (f[j + 1] - f[j])) * 1.5
                score = still - .006 * min(70, j - i)
                if best is None or score < best[0]:
                    best = (score, i, j, still)
        _, i, j, still = best
        pos, W = pos[i:j + 1], W[i:j + 1]
        print(f'    loops {j - i} frames, {(j - i) / 30:.2f} s, off by {still:.2f}')
    q = quats(W[:, [names.index(n) for n in JOINTS]])
    if kind == 'gait':
        # The small difference between end and start is spread over the loop.
        d = q[-1] * np.where((q[-1] * q[0]).sum(-1, keepdims=True) < 0, -1, 1) - q[0]
        q = q - d[None] * np.linspace(0, 1, len(q))[:, None, None]
        q /= np.linalg.norm(q, axis=-1, keepdims=True)
        pos[:, 2] -= (pos[-1, 2] - pos[0, 2]) * np.linspace(0, 1, len(pos))
    pos = pos - [pos[0, 0], pos[0, 1], 0]
    rest = np.array([offs[names.index(n)] for n in JOINTS])
    # How each limb lies in the recording's own resting pose: from its joint to the next.
    nxt = {'Arm': 'ForeArm', 'ForeArm': 'Hand', 'UpLeg': 'Leg', 'Leg': 'Foot', 'Hand': 'FingerBase'}
    lie = np.zeros((len(JOINTS), 3))
    for k, n in enumerate(JOINTS):
        side = next((s for s in ('Left', 'Right') if n.startswith(s)), None)
        if side and n[len(side):] in nxt:
            v = offs[names.index(side + nxt[n[len(side):]])]
            if np.linalg.norm(v) < 1e-6:
                v = offs[names.index(side + 'HandIndex1')]
            lie[k] = v / np.linalg.norm(v)
    return q.astype(np.float16), pos.astype(np.float32), lie.astype(np.float32), rest


if __name__ == '__main__':
    src, out = sys.argv[1:3]
    pack = {'joints': np.array(JOINTS)}
    for name, (rec, a, b, kind) in MOVES.items():
        f = os.path.join(src, rec + '.bvh')
        if not os.path.exists(f):
            print('not here yet:', rec, name)
            continue
        print(name, rec)
        q, pos, lie, _ = convert(f, a, b, kind)
        pack[f'{name}/turn'], pack[f'{name}/hips'], pack[f'{name}/lie'], pack[f'{name}/kind'] = q, pos, lie, np.array(kind)
    np.savez_compressed(out, **pack)
    print(len(pack) // 4, 'moves,', round(os.path.getsize(out) / 1e6, 2), 'MB')
