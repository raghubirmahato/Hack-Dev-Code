"""How people move: real recordings of people, fitted to the bones of whoever plays them, with feet that stand still on the ground.

    r = people.meet('ana')
    motion.act(r, 'walk', path=[(0, 0, 0), (0, -6, 0)])      # or 'run', 'stroll', 'talk', 'sit down', 'dance', ...
    motion.look(r, (1, -4, 1.6), frame=40)                   # the head and eyes turn to something
"""
import math
import os
import random

import bpy
import numpy as np
from mathutils import Matrix, Vector

_DATA = None
# bone: (recorded joint, second joint, how much of the second)
BONES = {'root': ('Hips',), 'spine05': ('Hips', 'LowerBack', .5), 'spine04': ('LowerBack',), 'spine03': ('LowerBack', 'Spine', .5), 'spine02': ('Spine',), 'spine01': ('Spine1',),
         'neck01': ('Spine1', 'Neck', .5), 'neck02': ('Neck',), 'neck03': ('Neck', 'Neck1', .6), 'head': ('Head',)}
for _s, _n in (('L', 'Left'), ('R', 'Right')):
    BONES.update({f'clavicle.{_s}': (_n + 'Shoulder', _n + 'Arm', .16), f'shoulder01.{_s}': (_n + 'Shoulder', _n + 'Arm', .58), f'upperarm01.{_s}': (_n + 'Arm',), f'upperarm02.{_s}': (_n + 'Arm',),
                  f'lowerarm01.{_s}': (_n + 'ForeArm',), f'lowerarm02.{_s}': (_n + 'ForeArm', _n + 'Hand', .45), f'wrist.{_s}': (_n + 'Hand',), f'upperleg01.{_s}': (_n + 'UpLeg',),
                  f'upperleg02.{_s}': (_n + 'UpLeg',), f'lowerleg01.{_s}': (_n + 'Leg',), f'lowerleg02.{_s}': (_n + 'Leg',), f'foot.{_s}': (_n + 'Foot',)})
# Where a limb begins and ends on the person, to find how their resting pose differs from the recording's.
LIMBS = {'Arm': ('upperarm01', 'lowerarm01'), 'ForeArm': ('lowerarm01', 'wrist'), 'Hand': ('wrist', 'finger3-1'), 'UpLeg': ('upperleg01', 'lowerleg01'), 'Leg': ('lowerleg01', 'foot')}


def _data():
    global _DATA
    if _DATA is None:
        _DATA = dict(np.load(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'moves.npz')))
    return _DATA


def moves():
    """The names of all moves."""
    return sorted({k.split('/')[0] for k in _data() if '/' in k})


def _mat(q):
    w, x, y, z = np.moveaxis(q, -1, 0)
    return np.stack([np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], -1),
                     np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], -1),
                     np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1)], -2)


def _quat(R):
    m = R
    q = np.empty((len(m), 4))
    q[:, 0] = np.sqrt(np.maximum(0, 1 + m[:, 0, 0] + m[:, 1, 1] + m[:, 2, 2])) / 2
    q[:, 1] = np.copysign(np.sqrt(np.maximum(0, 1 + m[:, 0, 0] - m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 2, 1] - m[:, 1, 2])
    q[:, 2] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] + m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 0, 2] - m[:, 2, 0])
    q[:, 3] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] - m[:, 1, 1] + m[:, 2, 2])) / 2, m[:, 1, 0] - m[:, 0, 1])
    q /= np.linalg.norm(q, axis=1, keepdims=True)
    flip = np.cumprod(np.where((q[1:] * q[:-1]).sum(1) < 0, -1, 1))
    q[1:] *= flip[:, None]
    return q


def _mix(a, b, f):
    b = b * np.where((a * b).sum(-1, keepdims=True) < 0, -1, 1)
    q = a * (1 - f) + b * f
    return q / np.linalg.norm(q, axis=-1, keepdims=True)


def _soft(x, n):
    """Smoothed along time."""
    if n < 1 or len(x) < 3:
        return x
    k = np.exp(-.5 * (np.arange(-3 * n, 3 * n + 1) / n) ** 2)
    k /= k.sum()
    y = np.concatenate([np.repeat(x[:1], 3 * n, 0), x, np.repeat(x[-1:], 3 * n, 0)])
    return np.stack([np.convolve(c, k, 'valid') for c in y.reshape(len(y), -1).T], 1).reshape(x.shape)


def _play(name, times, loop, part=None):
    """Turns (time, joint, quaternion) and hips of a move at given seconds; gaits repeat, other moves go back and forth."""
    d = _data()
    if f'{name}/turn' not in d:
        raise ValueError(f'no move is called "{name}"; there are: {", ".join(moves())}')
    q, h = d[f'{name}/turn'].astype(float), d[f'{name}/hips'].astype(float)
    n = len(q) - 1
    x = np.asarray(times) * 30.0
    if loop:
        x = x % n
    else:
        x = np.abs((x + n) % (2 * n) - n) if x.max() > n else x   # Longer than the recording: it swings back.
    i = np.clip(np.floor(x).astype(int), 0, n - 1)
    f = (x - i)
    return _mix(q[i], q[i + 1], f[:, None, None]), h[i] * (1 - f[:, None]) + h[i + 1] * f[:, None], d[f'{name}/lie']


class Body:
    """The person's bones as numbers, for working out poses many frames at a time."""

    def __init__(self, rig):
        self.rig = rig
        bones = list(rig.data.bones)
        self.names = [b.name for b in bones]
        self.at = {n: i for i, n in enumerate(self.names)}
        self.up = [self.at[b.parent.name] if b.parent else -1 for b in bones]
        self.rest = np.array([b.matrix_local.to_3x3() for b in bones])
        self.head = np.array([b.head_local for b in bones])
        self.tail = np.array([b.tail_local for b in bones])
        need = {self.at[n] for n in BONES if n in self.at} | {self.at[f'{t}.{s}'] for t in ('toe1-1', 'toe3-1') for s in 'LR'}
        for i in list(need):
            while self.up[i] >= 0:
                i = self.up[i]
                need.add(i)
        self.need = sorted(need)
        J = [str(j) for j in _data()['joints']]
        self.J = {n: k for k, n in enumerate(J)}
        self.leg = np.linalg.norm(self.head[self.at['lowerleg01.L']] - self.head[self.at['upperleg01.L']]) + np.linalg.norm(self.head[self.at['foot.L']] - self.head[self.at['lowerleg01.L']])

    def fit(self, lie):
        """For every recorded joint: the turn from the person's resting pose to the recording's."""
        A = np.tile(np.eye(3), (len(self.J), 1, 1))
        for side, s in (('Left', 'L'), ('Right', 'R')):
            for part, (a, b) in LIMBS.items():
                k = self.J[side + part]
                mine = Vector(self.head[self.at[f'{b}.{s}']] - self.head[self.at[f'{a}.{s}']])
                if part == 'ForeArm':   # The elbow of the resting pose is bent; the forearm turns with the upper arm first.
                    up = Matrix(A[self.J[side + 'Arm']].tolist())
                    A[k] = np.array((up @ mine).rotation_difference(Vector(lie[k])).to_matrix() @ up)
                elif part == 'Hand':
                    up = Matrix(A[self.J[side + 'ForeArm']].tolist())
                    A[k] = np.array((up @ mine).rotation_difference(Vector(lie[k])).to_matrix() @ up)
                else:
                    A[k] = np.array(mine.rotation_difference(Vector(lie[k])).to_matrix())
        return A

    def pose(self, q, lie):
        """World turns of every needed bone (frame, 3, 3) from recorded joints."""
        A = self.fit(lie)
        D = _mat(q) @ A[None]
        out = {}
        for i in self.need:
            n = self.names[i]
            if n in BONES:
                j, *more = BONES[n]
                T = D[:, self.J[j]]
                if more:
                    T = _mat(_mix(_quat(T), _quat(D[:, self.J[more[0]]]), more[1]))
                out[i] = T @ self.rest[i]
            else:
                p = self.up[i]
                out[i] = out[p] @ (self.rest[p].T @ self.rest[i]) if p >= 0 else np.broadcast_to(self.rest[i], (len(q), 3, 3))
        return out

    def where(self, W, names):
        """Positions of bone heads, with the root's head at its resting place."""
        got = {}

        def head(i):
            if i in got:
                return got[i]
            p = self.up[i]
            if p < 0:
                got[i] = np.broadcast_to(self.head[i], (len(W[i]), 3)).copy()
            else:
                got[i] = head(p) + np.einsum('fij,j->fi', W[p] @ self.rest[p].T, self.head[i] - self.head[p])
            return got[i]
        return {n: head(self.at[n]) for n in names}

    def key(self, W, frames, only=None):
        """Writes the pose as keys on the bones."""
        for i in self.need:
            n = self.names[i]
            if n not in BONES or (only and n not in only):
                continue
            p = self.up[i]
            if p >= 0:
                R = np.swapaxes(self.rest[p].T @ self.rest[i], -1, -2) @ (np.swapaxes(W[p], -1, -2) @ W[i])
            else:
                R = self.rest[i].T @ W[i]
            q, b = _quat(R), self.rig.pose.bones[n]
            b.rotation_mode = 'QUATERNION'
            for f, v in zip(frames, q):
                b.rotation_quaternion = v
                b.keyframe_insert('rotation_quaternion', frame=f)


def _along(path):
    P = np.array([tuple(p) for p in path], float)
    if len(P) > 2:   # Corners become curves.
        t = np.arange(len(P))
        x = np.linspace(0, len(P) - 1, (len(P) - 1) * 12 + 1)
        i = np.clip(x.astype(int), 0, len(P) - 2)
        f = (x - i)[:, None]
        g = lambda k: P[np.clip(k, 0, len(P) - 1)]
        P = .5 * (2 * g(i) + (g(i + 1) - g(i - 1)) * f + (2 * g(i - 1) - 5 * g(i) + 4 * g(i + 1) - g(i + 2)) * f ** 2 + (3 * g(i) - g(i - 1) - 3 * g(i + 1) + g(i + 2)) * f ** 3)
        del t
    L = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P[:, :2], axis=0), axis=1))]
    return P, L


def act(rig, what='walk', start=1, end=None, speed=1.0, path=None, seed=0, begin=None):
    """Plays a move on a person of the cast: a name from moves(). Walks and runs repeat for as long as the shot lasts, along path
    [(x, y, z), ...] or straight ahead, as fast as the planted foot says, so feet do not slide. Other moves happen where the
    person stands. speed: faster or slower; begin: second of the recording to start from (None: a different one per seed)."""
    s = bpy.context.scene
    end, fps, root = end or s.frame_end, s.render.fps / s.render.fps_base, rig.parent
    what = {'cheer': 'laugh', 'sit': 'sit down'}.get(what, what)
    rnd = random.Random(seed)
    B = Body(rig)
    lead = 24 if start <= s.frame_start else 0   # They are already moving when the shot begins, and cloth has time to fall.
    frames = np.arange(start - lead, end + 1)
    gait = str(_data().get(f'{what}/kind', '')) == 'gait'
    long_ = (len(_data()[f'{what}/turn']) - 1) / 30 if f'{what}/turn' in _data() else 1
    begin = begin if begin is not None else (rnd.uniform(0, long_) if gait else rnd.uniform(0, max(0, long_ - (end - start) / fps)) if seed else 0)
    q, hips, lie = _play(what, begin + np.maximum((frames - start) / fps * speed, -9e9 if gait else 0), gait)
    W = B.pose(q, lie)
    feet = B.where(W, ['foot.L', 'foot.R', 'toe3-1.L', 'toe3-1.R'])
    base = {n: B.head[B.at[n]][2] for n in feet}
    low = np.stack([feet[n][:, 2] - base[n] for n in feet], 1)   # How far each point of the feet is from standing.
    down = -low.min(1)
    if gait:
        step = np.zeros((len(frames), 2))
        F = np.stack([feet[n] for n in feet], 1)
        move = np.diff(F[:, :, :2], axis=0)
        # The planted foot is the low one that goes back the fastest; a swinging foot is low for a moment too, but goes forward.
        lift = (low - low.min(1, keepdims=True))[1:]
        rate = move[..., 1] * fps / max(.2, speed)
        w = np.exp(np.clip(rate / .09 - lift / .012, -60, 60) - np.clip(rate / .09 - lift / .012, -60, 60).max(1, keepdims=True))
        w /= w.sum(1, keepdims=True)
        step[1:] = -(move * w[..., None]).sum(1)
        flying = what.startswith('run') or what == 'jog'
        going = -step[:, 1]
        going[0] = going[1]
        if flying:   # In the air no foot says how fast: the speed is that of the feet while they carry.
            wave_ = hips[:, 2] * B.leg
            down = wave_ - wave_.min()
            down -= np.percentile(down + low.min(1), 6)
            on = (down + low.min(1))[1:] < .02
            going = np.full(len(frames), np.median(going[1:][on]) if on.any() else going.mean())
        else:
            going = _soft(going[:, None], 1)[:, 0]
        s_ = np.cumsum(np.maximum(going, 0))
        s_ -= s_[lead]
        if path is None:
            a = root.rotation_euler.z
            p0 = np.array(root.location)
            path = [p0, p0 + np.array([math.sin(a), -math.cos(a), 0]) * (s_[-1] + 1)]
        P, L = _along(path)
        back = (P[1] - P[0]) / max(1e-6, np.linalg.norm((P[1] - P[0])[:2])) * (1 - s_[0])
        P, L = np.vstack([P[0] - back, P]), np.r_[s_[0] - 1, L]
        if s_[-1] > L[-1]:   # Past the end they go straight on.
            P = np.vstack([P, P[-1] + (P[-1] - P[-2]) / max(1e-6, np.linalg.norm((P[-1] - P[-2])[:2])) * (s_[-1] - L[-1] + 1)])
            L = np.r_[L, L[-1] + s_[-1] - L[-1] + 1]
        at = np.stack([np.interp(s_, L, P[:, k]) for k in range(3)], 1)
        ahead = np.stack([np.interp(s_ + .35, L, P[:, k]) - np.interp(s_ - .1, L, P[:, k]) for k in range(2)], 1)
        yaw = np.unwrap(np.arctan2(ahead[:, 0], -ahead[:, 1]))
        yaw = _soft(yaw[:, None], 3)[:, 0]
        down = _soft(down[:, None], 1)[:, 0]
        k = root.scale.x
        off = np.stack([_soft(step[:, :1], 2)[:, 0].cumsum(), np.zeros(len(frames)), down], 1)
        off[:, 0] -= _soft(off[:, :1], round(fps * .6))[:, 0]
        if abs(k - 1) > 1e-3:   # A taller person takes longer steps.
            P2, L2 = P, L
            at = np.stack([np.interp(s_ * k, L2, P2[:, j]) for j in range(3)], 1)
        turn0 = root.rotation_euler.z
        for f, p, y in zip(frames, at, yaw + round((turn0 - yaw[0]) / (2 * math.pi)) * 2 * math.pi):
            root.location, root.rotation_euler = p, (0, 0, y)
            root.keyframe_insert('location', frame=f)
            root.keyframe_insert('rotation_euler', frame=f)
        going_ = (s_[-1] - s_[0]) * k / max(1e-6, (frames[-1] - frames[0]) / fps)
        rig['speed'] = float(going_)
    else:
        off = np.c_[(hips[:, :2] - hips[:1, :2]) * B.leg, _soft(down[:, None], 1)[:, 0]]
        if what == 'sit down':   # The seat may be anywhere: only the feet decide.
            off[:, 2] = down
    B.key(W, frames)
    # The body's place is said on the root bone, in its own directions.
    b, R = rig.pose.bones['root'], B.rest[B.at['root']]
    for f, o in zip(frames, off @ R):
        b.location = o
        b.keyframe_insert('location', frame=f)
    hands(rig, seed=seed)
    bpy.context.view_layer.update()
    return rig


def hands(rig, curl=None, seed=0):
    """Fingers at rest are a little bent, each differently. curl: 0 flat, 1 a fist; {'L': .., 'R': ..} for each hand."""
    rnd = random.Random(seed + 5)
    for s in 'LR':
        c = curl.get(s) if isinstance(curl, dict) else curl
        for k in range(2, 6):
            for j in range(1, 4):
                b = rig.pose.bones.get(f'finger{k}-{j}.{s}')
                if not b:
                    continue
                a = (.10 + .035 * (k - 2) + rnd.uniform(-.04, .05)) if c is None else c * (1.35 if j < 3 else 1.0)
                b.rotation_mode = 'XYZ'
                b.rotation_euler = (a, 0, 0)
    return rig


def look(rig, at, frame=1, ease=9, head=.55, until=None):
    """The head and the eyes turn to a point or an object: the eyes first, as in life. at: (x, y, z), or an object such as the
    camera, which they keep following. until: the frame they turn away again. head: how much of the turn the head takes."""
    import cine
    if hasattr(at, 'matrix_world'):
        goal = at
    else:
        goal = cine.empty('look at')
        goal.location = at
    P = rig.pose.bones
    s = bpy.context.scene
    if frame <= s.frame_start:   # Already looking when the shot begins: a head that snaps round then would whip the hair.
        frame, ease = s.frame_start - 20, 1
    now, most = s.frame_current, {'neck02': .35, 'head': .85, 'eye.L': .42, 'eye.R': .42}   # Radians: nobody turns further.
    for n, part, late, quick in (('neck02', head * .3, 3, ease), ('head', head, 3, ease), ('eye.L', 1.0, 0, max(2, ease // 4)), ('eye.R', 1.0, 0, max(2, ease // 4))):
        b = P.get(n)
        if not b:
            continue
        c = b.constraints.new('DAMPED_TRACK')
        c.target = goal
        ahead = b.bone.matrix_local.to_3x3().inverted() @ Vector((0, -1, 0))
        k = max(range(3), key=lambda j: abs(ahead[j]))
        c.track_axis = ('TRACK_' if ahead[k] > 0 else 'TRACK_NEGATIVE_') + 'XYZ'[k]
        c.influence = 0
        c.keyframe_insert('influence', frame=frame - quick + late)
        s.frame_set(int(frame + late))
        w = rig.matrix_world
        face_ = (w.to_3x3() @ (b.matrix.to_3x3() @ ahead)).normalized()
        off = face_.angle((goal.evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world.translation - w @ b.head).normalized(), 0)
        c.influence = part = min(part, most[n] / max(off, 1e-3))
        c.keyframe_insert('influence', frame=frame + late)
        if until:
            c.keyframe_insert('influence', frame=until + late)
            c.influence = 0
            c.keyframe_insert('influence', frame=until + quick + late)
        if n == 'head':
            # Whoever looks at someone holds the head nearly level; recorded moves alone would leave it lying on a shoulder.
            above = cine.empty('above')
            above.location = (0, 0, 10000)
            c = b.constraints.new('LOCKED_TRACK')
            c.target = above
            up = b.bone.matrix_local.to_3x3().inverted() @ Vector((0, 0, 1))
            j = max((q for q in range(3) if q != k), key=lambda q: abs(up[q]))
            c.track_axis = ('TRACK_' if up[j] > 0 else 'TRACK_NEGATIVE_') + 'XYZ'[j]
            c.lock_axis = 'LOCK_' + 'XYZ'[k]
            for at_, v in ((frame - quick + late, 0), (frame + late, .75)) + (((until + late, .75), (until + quick + late, 0)) if until else ()):
                c.influence = v
                c.keyframe_insert('influence', frame=at_)
    s.frame_set(now)
    return rig
