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
_PLAYED, _NODS, _GOALS = {}, {}, {}   # Of each person: the pose they were given, how the head moves in speech, and what it is turned to.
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
    """Matrices to quaternions (w, x, y, z), sure at half turns as well: the largest part is found first, the others from it."""
    m = R
    t = m[:, 0, 0] + m[:, 1, 1] + m[:, 2, 2]
    # Four times the products of all pairs of parts; the row with the largest square is the quaternion, but for its length.
    K = np.empty((len(m), 4, 4))
    K[:, 0, 0] = 1 + t
    for i in range(3):
        j, k = (i + 1) % 3, (i + 2) % 3
        K[:, i + 1, i + 1] = 1 + 2 * m[:, i, i] - t
        K[:, 0, i + 1] = K[:, i + 1, 0] = m[:, k, j] - m[:, j, k]
        K[:, i + 1, j + 1] = K[:, j + 1, i + 1] = m[:, i, j] + m[:, j, i]
    q = K[np.arange(len(m)), np.einsum('fii->fi', K).argmax(1)]
    q = q / np.linalg.norm(q, axis=1, keepdims=True)
    flip = np.cumprod(np.where((q[1:] * q[:-1]).sum(1) < 0, -1, 1))
    q[1:] *= flip[:, None]
    return q


def _mix(a, b, f):
    b = b * np.where((a * b).sum(-1, keepdims=True) < 0, -1, 1)
    q = a * (1 - f) + b * f
    return q / np.linalg.norm(q, axis=-1, keepdims=True)


def _onto(a, b):
    """The shortest turns that bring directions a onto directions b, as matrices."""
    q = np.c_[1 + (a * b).sum(1), np.cross(a, b)]
    q[q[:, 0] < 1e-6] = (0, 1, 0, 0)
    return _mat(q / np.linalg.norm(q, axis=1, keepdims=True))


def _limb(A, C, f):
    """Between two ways a bone may lie (it points along its y): where it points and how it is twisted go over separately. Mixing whole
    turns would throw the elbow out sideways, for a hanging and a raised arm differ most in their twist."""
    a, c = A[:, :, 1], C[:, :, 1]
    d = a * (1 - f)[:, None] + c * f[:, None]
    flat = np.linalg.norm(d, axis=1) < .05
    d[flat] = c[flat]
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    P, Q = _onto(a, d) @ A, _onto(c, d) @ C
    twist = np.unwrap(np.arctan2(-(P[:, :, 2] * Q[:, :, 0]).sum(1), (P[:, :, 0] * Q[:, :, 0]).sum(1)))
    twist -= 2 * np.pi * np.round(np.median(twist) / (2 * np.pi))
    g = twist * f
    x = P[:, :, 0] * np.cos(g)[:, None] - P[:, :, 2] * np.sin(g)[:, None]
    return np.stack([x, d, np.cross(x, d)], 2)


def _soft(x, n):
    """Smoothed along time."""
    if n < 1 or len(x) < 3:
        return x
    k = np.exp(-.5 * (np.arange(-3 * n, 3 * n + 1) / n) ** 2)
    k /= k.sum()
    y = np.concatenate([np.repeat(x[:1], 3 * n, 0), x, np.repeat(x[-1:], 3 * n, 0)])
    return np.stack([np.convolve(c, k, 'valid') for c in y.reshape(len(y), -1).T], 1).reshape(x.shape)


def _turns(q):
    return q.astype(float) / 32767 if q.dtype.kind == 'i' else q.astype(float)


def _about(axis, a):
    """Turns by the angles `a` about one axis, as matrices."""
    a = np.atleast_1d(np.asarray(a, float))
    axis = np.asarray(axis, float) / np.linalg.norm(axis)
    return _mat(np.c_[np.cos(a / 2), np.sin(a / 2)[:, None] * axis])


def _play(name, times, loop, part=None):
    """Turns (time, joint, quaternion) and hips of a move at given seconds; gaits repeat, other moves go back and forth."""
    d = _data()
    if f'{name}/turn' not in d:
        raise ValueError(f'no move is called "{name}"; there are: {", ".join(moves())}')
    q, h = _turns(d[f'{name}/turn']), d[f'{name}/hips'].astype(float)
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
    said = dict(start=start, end=end, speed=speed, path=path, seed=seed, begin=begin)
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
    if gait or what in _CALM:
        _upright(B, W)
    _breathe(B, W, (frames - start) / fps, rnd.uniform(0, 6), .34 if gait else .24)
    sole, lift_ = _soles(B)
    _level(B, W)
    F, bend = _contacts(B, W, sole)   # Heel, ball and tip of the left foot, then of the right.
    low = F[..., 2] + lift_   # How high each of them is above the ground.
    down = -low.min(1)
    if gait:
        step = np.zeros((len(frames), 2))
        move = np.diff(F[:, [0, 1, 3, 4], :2], axis=0)
        # The planted foot is the low one that goes back the fastest; a swinging foot is low for a moment too, but goes forward.
        lift = (low - low.min(1, keepdims=True))[1:, [0, 1, 3, 4]]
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
            h = down + low.min(1)
            down -= _soft((h * np.clip(1.6 - np.abs(h) / .035, 0, 1))[:, None], 1)[:, 0]   # The foot that carries is on the ground.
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
        turn_ = yaw + round((turn0 - yaw[0]) / (2 * math.pi)) * 2 * math.pi
        going_ = (s_[-1] - s_[0]) * k / max(1e-6, (frames[-1] - frames[0]) / fps)
        rig['speed'] = float(going_)
    else:
        off = np.c_[(hips[:, :2] - hips[:1, :2]) * B.leg, _soft(down[:, None], 1)[:, 0]]
        if what == 'sit down':   # The seat may be anywhere: only the feet decide.
            off[:, 2] = down
        at, turn_ = np.tile(np.array(root.location), (len(frames), 1)), np.full(len(frames), root.rotation_euler.z)
    _plant(B, W, F, off, low + off[:, 2:], at, turn_, root.scale.x, fps)
    B.key(W, frames)
    # The body's place is said on the root bone, in its own directions.
    b, R = rig.pose.bones['root'], B.rest[B.at['root']]
    for f, o in zip(frames, off @ R):
        b.location = o
        b.keyframe_insert('location', frame=f)
    _toes(B, frames, bend)
    hands(rig, seed=seed)
    _PLAYED[rig.name] = (B, W, frames, fps, what, said)
    bpy.context.view_layer.update()
    return rig


_CALM = {'stand', 'stand old', 'wait', 'wait bored', 'talk', 'listen', 'shift weight'}


def _upright(B, W, much=.85):
    """Whoever was recorded may have held the head low or to one side: on the whole it looks ahead and is level. How it moves stays."""
    i = B.at['head']
    T = (W[i] @ B.rest[i].T).mean(0)

    def frame(ahead, up):
        y = -np.asarray(ahead, float) / np.linalg.norm(ahead)
        x = np.cross(y, up)
        x /= np.linalg.norm(x)
        return np.stack([x, y, np.cross(x, y)], 1)
    C = frame((0, -1, -.05), (0, 0, 1)) @ frame(T @ (0, -1, 0), T @ (0, 0, 1)).T
    axis, angle = Matrix(C.tolist()).to_quaternion().to_axis_angle()
    for n, part in (('neck01', .2), ('neck02', .45), ('neck03', .7), ('head', 1.0)):
        if n in B.at:
            W[B.at[n]] = _about(axis, angle * much * part) @ W[B.at[n]]


def _breathe(B, W, t, late, rate):
    """The chest rises and sinks, quickly in and slowly out, and the shoulders go with it."""
    x = ((t + late) * rate) % 1.0
    a = np.where(x < .4, .5 - .5 * np.cos(np.pi * x / .4), .5 + .5 * np.cos(np.pi * (x - .4) / .6))
    for n, axis, much in (('spine02', (1, 0, 0), -.009), ('spine01', (1, 0, 0), -.020), ('clavicle.L', (0, 1, 0), -.026), ('clavicle.R', (0, 1, 0), .026)):
        if n in B.at:
            W[B.at[n]] = _about(axis, a * much) @ W[B.at[n]]


def _soles(B):
    """Heel, ball and tip of each foot as they stand, with the shoes on, and how far the person was lifted to stand on them."""
    got = B.rig.get('soles')
    if got:
        q = np.array(list(got), float)
        return q[1:].reshape(2, 3, 3), q[0]
    out = []
    for s in 'LR':
        foot, ball = B.head[B.at[f'foot.{s}']], B.head[B.at[f'toe3-1.{s}']]
        ahead = (ball - foot) * (1, 1, 0)
        out.append([(*(foot - ahead * .45)[:2], 0), (*ball[:2], 0), (*(ball + ahead * .55)[:2], 0)])
    return np.array(out, float), 0.0


def _level(B, W):
    """The recorded person's ankles were not these ankles: standing feet lie flat on their soles, not on an edge."""
    for s in 'LR':
        i = B.at[f'foot.{s}']
        T, z = W[i] @ B.rest[i].T, B.where(W, [f'foot.{s}'])[f'foot.{s}'][:, 2]
        d = (B.head[B.at[f'toe3-1.{s}']] - B.head[i]) * (1, 1, 0)
        h = np.einsum('fij,j->fi', T, d) * (1, 1, 0)
        h /= np.maximum(np.linalg.norm(h, axis=1, keepdims=True), 1e-6)
        side, up = np.cross((0, 0, 1), h), T[:, :, 2]
        roll, pitch = (up * side).sum(1), (up * h).sum(1)
        near = np.clip(1 - (z - z.min()) / .045, 0, 1)   # The ankle is lowest while the whole foot stands.
        flat = near > .55
        if flat.any():
            pitch = pitch - np.clip(np.median(pitch[flat]), -.35, .35)
            roll = roll - np.clip(np.median(roll[flat]), -.45, .45)
        roll = np.clip(roll * (1 - .9 * _soft(near[:, None], 1)[:, 0]), -.6, .6)
        pitch = np.clip(pitch, -.95, .95)
        new = side * roll[:, None] + h * pitch[:, None]
        new[:, 2] = np.sqrt(np.maximum(1 - (new ** 2).sum(1), .04))
        new /= np.linalg.norm(new, axis=1, keepdims=True)
        W[i] = _onto(up, new) @ W[i]


def _contacts(B, W, sole):
    """Where heel, ball and tip of both feet are in every frame, and how far the toes bend: when the heel lifts, they stay on the ground."""
    out, bends = [], []
    for k, s in enumerate('LR'):
        i, t = B.at[f'foot.{s}'], B.at[f'toe3-1.{s}']
        T, ankle = W[i] @ B.rest[i].T, B.where(W, [f'foot.{s}'])[f'foot.{s}']
        put = lambda p: ankle + np.einsum('fij,j->fi', T, p - B.head[i])
        d = B.head[t] - B.head[i]
        length = np.linalg.norm(d)
        now = np.einsum('fij,j->fi', T, d)
        heel = np.arcsin(np.clip(d[2] / length, -1, 1)) - np.arcsin(np.clip(now[:, 2] / length, -1, 1))
        a, b = put(sole[k][0]), put(sole[k][1])
        bends.append([heel, b[:, 2]])
        out.append((a, b, put(B.head[t]), T, t, sole[k][2], d))
    ground = np.min([np.minimum(o[0][:, 2], o[1][:, 2]) for o in out], 0)
    F, bent = [], []
    for (a, b, joint, T, t, tip, d), (heel, high) in zip(out, bends):
        bend = _soft((np.clip(heel, 0, .75) * np.clip((.045 - (high - ground)) / .03, 0, 1))[:, None], 1)[:, 0]
        axis = np.cross(d, (0, 0, 1))
        c = joint + np.einsum('fij,fjk,k->fi', T, _about(axis, bend), tip - B.head[t])
        F += [a, b, c]
        bent.append(bend)
    return np.stack(F, 1), bent


def _toes(B, frames, bend):
    for k, s in enumerate('LR'):
        d = B.head[B.at[f'toe3-1.{s}']] - B.head[B.at[f'foot.{s}']]
        axis = Vector(np.cross(d, (0, 0, 1))).normalized()
        for b in B.rig.pose.bones:
            if b.name.startswith('toe') and b.name.endswith('-1.' + s):
                b.rotation_mode = 'QUATERNION'
                mine = b.bone.matrix_local.to_3x3().inverted() @ axis
                for f, a in zip(frames, bend[k]):
                    b.rotation_quaternion = Matrix.Rotation(a, 3, mine).to_quaternion()
                    b.keyframe_insert('rotation_quaternion', frame=f)


def _plant(B, W, F, off, high, at, yaw, size, fps):
    """A foot that stands on the ground stays where it is: what is left of sliding is taken up by hip and knee."""
    c, s_ = np.cos(yaw), np.sin(yaw)
    spin = np.stack([np.stack([c, -s_], -1), np.stack([s_, c], -1)], -2)
    world = at[:, None, :2] + np.einsum('fij,fpj->fpi', spin, (F[..., :2] + off[:, None, :2]) * size)
    fast = np.linalg.norm(np.gradient(world, axis=0), axis=2) * fps
    for k, side in enumerate('LR'):
        touch = (high[:, [3 * k, 3 * k + 1]] < .016) & (fast[:, [3 * k, 3 * k + 1]] < .75)
        P = world[:, [3 * k, 3 * k + 1]]
        shift, anchor, on = np.zeros((len(P), 2)), [None, None], np.zeros(len(P), bool)
        for f in range(len(P)):
            held = [anchor[j] - P[f, j] for j in range(2) if touch[f, j] and anchor[j] is not None]
            if held:
                shift[f] = np.mean(held, 0)
            for j in range(2):
                if not touch[f, j]:
                    anchor[j] = None
                elif anchor[j] is None:   # It comes down here, or rolls over from heel to ball.
                    anchor[j] = P[f, j] + shift[f]
            on[f] = touch[f].any()
        f = 0
        while f < len(P):   # In the air the shift fades from one step to the next.
            if on[f]:
                f += 1
                continue
            g = f
            while g < len(P) and not on[g]:
                g += 1
            a, b = shift[f - 1] if f else np.zeros(2), shift[g] if g < len(P) else np.zeros(2)
            x = (np.arange(f, g) - f + 1) / (g - f + 1)
            x = (x * x * (3 - 2 * x))[:, None]
            shift[f:g] = a * (1 - x) + b * x
            f = g
        shift = np.clip(shift, -.12, .12)
        local = np.einsum('fji,fj->fi', spin, shift) / size
        got = B.where(W, [f'upperleg01.{side}', f'lowerleg01.{side}', f'foot.{side}'])
        hip, knee, ankle = (got[f'{n}.{side}'] for n in ('upperleg01', 'lowerleg01', 'foot'))
        goal = ankle + np.c_[local, np.zeros(len(local))]
        l1, l2 = np.linalg.norm(knee - hip, axis=1), np.linalg.norm(ankle - knee, axis=1)
        way = goal - hip
        far = np.linalg.norm(way, axis=1)
        far_ = np.minimum(far, (l1 + l2) * .9995)
        way /= far[:, None]
        out = (knee - hip) - ((knee - hip) * way).sum(1, keepdims=True) * way
        size_ = np.linalg.norm(out, axis=1, keepdims=True)
        out = np.where(size_ > 1e-4, out / np.maximum(size_, 1e-9), (0, -1, 0))
        along = (l1 ** 2 - l2 ** 2 + far_ ** 2) / (2 * far_)
        new = hip + way * along[:, None] + out * np.sqrt(np.maximum(l1 ** 2 - along ** 2, 0))[:, None]
        unit = lambda v: v / np.linalg.norm(v, axis=1, keepdims=True)
        up, low = _onto(unit(knee - hip), unit(new - hip)), _onto(unit(ankle - knee), unit(hip + way * far_[:, None] - new))
        for n, R in ((f'upperleg01.{side}', up), (f'upperleg02.{side}', up), (f'lowerleg01.{side}', low), (f'lowerleg02.{side}', low)):
            if n in B.at:
                W[B.at[n]] = R @ W[B.at[n]]


def loudness(sound):
    """How loud a voice is, fifty times a second; 1 is loud for this voice."""
    import wave
    with wave.open(sound) as w:
        rate, ch = w.getframerate(), w.getnchannels()
        x = np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, ch).mean(1) / 32768
    h = rate // 50
    e = np.sqrt((x[:len(x) // h * h].reshape(-1, h) ** 2).mean(1))
    return np.clip(e / (np.percentile(e, 92) + 1e-6), 0, 1.15)


def _phrases(lines, loud):
    """What is said in one breath: (from, to) in seconds, between about one and three seconds long."""
    out = []
    for q in lines:
        a, b = float(q['start']), float(q['end'])
        parts = [[a, b]]
        if loud is not None:
            still, parts, since = 0, [], a
            for i in range(int(a * 50), min(len(loud), int(b * 50))):
                still = still + 1 if loud[i] < .12 else 0
                if still == 15:   # Three tenths of a second of silence.
                    parts.append([since, (i - 14) / 50])
                elif still > 15:
                    since = i / 50
            parts.append([since, b])
        for p in parts:
            if out and (p[1] - p[0] < 1.1 or out[-1][1] - out[-1][0] < 1.1) and p[0] - out[-1][1] < .6 and p[1] - out[-1][0] < 2.8:
                out[-1][1] = p[1]
            elif p[1] - p[0] > .15:
                out.append(list(p))
    cut = []
    for a, b in out:
        n = math.ceil((b - a) / 2.8)
        cut += [(a + (b - a) * k / n, a + (b - a) * (k + 1) / n) for k in range(n)]
    return cut


def gesture(rig, lines, start=1, sound=None, strength=1.0, seed=0):
    """The hands and head speak along: for every phrase the recorded gesture whose strokes fall best on the loud words. Call it after
    act(); people.talk() does so by itself. strength: 0 for hands that stay down, 1 for a conversation, 1.5 for a stage. seed: other gestures."""
    if rig.name not in _PLAYED or not lines:
        return rig
    if _PLAYED[rig.name][4] == 'talk':   # That recording has gestures of its own, for another voice: these go on top of someone who stands and listens.
        act(rig, 'listen', **_PLAYED[rig.name][5])
    B, W, frames, fps, what, said = _PLAYED[rig.name]
    d, rnd = _data(), random.Random(seed + 11 + sum(map(ord, rig.name)))   # Two speakers never move alike.
    joints, cut, lies = [str(j) for j in d['gestures.joints']], d['gestures.cut'], d['gestures.lie']
    turn, high, fast = _turns(d['gestures.turn']), d['gestures.high'].astype(float), d['gestures.fast'].astype(float).max(1)
    fast = _soft(fast[:, None], 2)[:, 0]
    # People talk with their hands between belt and breast, near the body. Only a lively speaker (strength over 1) reaches further.
    top, side = high.max(1), d['gestures.wide'].astype(float).max(1)
    most, size = -.05 + .6 * max(0.0, strength - 1), min(1.0, .82 * strength)
    raised = np.clip(top + .72, 0, .5) - 2.5 * np.clip(top - most, 0, 1) - 1.6 * np.clip(side - .62 - .5 * max(0.0, strength - 1), 0, 1) - .10 * np.clip(fast - 2.6 * strength, 0, 4)
    loud = loudness(sound) if sound else None
    t = (frames - start) / fps
    breast = B.at['spine01']
    arm = [i for i in B.need if B.names[i].split('.')[0] in ('clavicle', 'shoulder01', 'upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist')]
    nod = [B.at[n] for n in ('neck02', 'neck03', 'head') if n in B.at]
    now = {i: W[i] for i in arm}
    now.update({i: W[i] for i in nod})
    curl = {s: np.full(len(frames), .30) for s in 'LR'}
    used, taste = np.zeros(len(turn)), [rnd.uniform(0, .8) for _ in range(len(turn) // 20 + 1)]   # Everyone has favourite gestures.
    idle = True
    for a, b in _phrases(lines, loud):
        idle = not idle and rnd.random() < .22 * (2 - min(1.5, strength))   # Now and then the hands rest for a phrase.
        if idle:
            continue
        lead, tail = .45, .6
        n = int((b - a + lead + tail) * 30) + 1
        voice = np.interp(np.arange(n) / 30 - lead + a + .06, np.arange(len(loud)) / 50, _soft(loud[:, None], 4)[:, 0]) if loud is not None else np.zeros(n)
        voice = voice - voice.mean()
        best = None
        for k in range(len(cut) - 1):
            i0, i1 = cut[k], cut[k + 1]
            if i1 - i0 < n + 2:
                continue
            F = np.lib.stride_tricks.sliding_window_view(fast[i0:i1], n)
            C = F - F.mean(1, keepdims=True)
            fit = C @ voice / (np.linalg.norm(C, axis=1) * (np.linalg.norm(voice) + 1e-9) + 1e-9)
            up = np.lib.stride_tricks.sliding_window_view(raised[i0:i1], n).mean(1)
            old = np.lib.stride_tricks.sliding_window_view(used[i0:i1], n).mean(1)
            wild = np.lib.stride_tricks.sliding_window_view(np.minimum(raised[i0:i1], 0), n).min(1)   # One wild moment spoils a phrase.
            score = .8 * fit + 3.0 * up + .9 * wild - 1.5 * old
            score += np.array([taste[(i0 + q) // 20] for q in range(len(score))])
            j = int(score.argmax())
            if best is None or score[j] > best[0]:
                best = (score[j], i0 + j, k)
        if best is None:
            continue
        _, i, k = best
        used[i:i + n] = 1
        x = np.clip((t - a + lead) * 30, 0, n - 1.001)
        j = i + np.floor(x).astype(int)
        q = np.zeros((len(t), len(B.J), 4))
        q[..., 0] = 1
        q[:, [B.J[m] for m in joints]] = _mix(turn[j], turn[j + 1], (x % 1)[:, None, None])
        for m, of in (('Hips', 'Spine1'), ('LowerBack', 'Spine1'), ('Spine', 'Spine1')):
            q[:, B.J[m]] = q[:, B.J[of]]
        G = B.pose(q, lies[k])
        ease = lambda v: v * v * (3 - 2 * v)
        w = ease(np.clip((t - a + lead) / lead, 0, 1)) * ease(np.clip((b + tail - t) / tail, 0, 1))
        for m in arm + nod:
            new = W[breast] @ np.swapaxes(G[breast], 1, 2) @ G[m]
            part = w * size if m in arm else w * .35 * size
            now[m] = _limb(now[m], new, np.clip(part, 0, 1))
        for c, s in enumerate('LR'):   # A raised hand opens, a hanging one curls.
            h = high[j, c]
            curl[s] = curl[s] * (1 - w) + w * np.clip(.24 - .20 * (h + .3), .10, .32)
    # Loud words take the head along, a little and never all of them.
    dip = np.zeros(len(t))
    if loud is not None:
        e = _soft(loud[:, None], 5)[:, 0]
        last = -9
        for i in range(2, len(e) - 2):
            if e[i] == e[i - 2:i + 3].max() and e[i] > .55 and i / 50 - last > .5 and any(q['start'] <= i / 50 <= q['end'] for q in lines):
                last = i / 50
                dip += rnd.uniform(.5, 1.0) * np.exp(-.5 * ((t - last - .04) / .10) ** 2) - .35 * np.exp(-.5 * ((t - last + .22) / .12) ** 2)
    dip *= .060 * strength
    for i, part in zip(nod, (.3, .6, 1.0)):
        now[i] = _about((1, 0, 0), dip * part) @ now[i]
    new = dict(W)
    new.update(now)
    kids = {i for i in B.need if any(B.up[i] == m for m in now)} | set(now)
    B.key(new, frames, {B.names[i] for i in kids})
    _PLAYED[rig.name] = (B, new, frames, fps, what, said)
    hands(rig, seed=seed, along=(frames, {s: _soft(curl[s][:, None], 3)[:, 0] for s in 'LR'}))
    _NODS[rig.name] = (frames, dip)
    for bob in _GOALS.get(rig.name, ()):
        _bob(bob, rig)
    return rig


def _bob(bob, rig):
    """What the head is turned to moves a little, so that it nods while the eyes hold still; and no living head is ever quite at rest."""
    s = bpy.context.scene
    f0, f1 = s.frame_start - 24, s.frame_end + 1
    frames, dip = _NODS.get(rig.name, (np.arange(f0, f1 + 1), None))
    fps, late = s.render.fps, sum(map(ord, rig.name)) % 97
    for f in range(f0, f1 + 1):
        t = f / fps + late
        a = .010 * math.sin(t * 1.9) + .006 * math.sin(t * 3.7 + 1)
        b = .012 * math.sin(t * 1.3 + 2) + .007 * math.sin(t * 2.9)
        if dip is not None:
            a -= 1.15 * float(np.interp(f, frames, dip))
        bob.location = (b * bob['far'], 0, a * bob['far'])
        bob.keyframe_insert('location', frame=f)


def _bend(rig, s, c, rnd=None):
    """How every finger bone of one hand turns for a curl of c: 0 flat, .3 at rest, 1 a fist. {bone: quaternion}"""
    B, out = rig.data.bones, {}
    ahead = lambda n: (B[n].tail_local - B[n].head_local).normalized()
    if f'finger3-1.{s}' not in B:
        return out
    mid, fist = ahead(f'finger3-1.{s}'), max(0.0, min(1.0, (c - .35) / .65))
    fist = fist * fist * (3 - 2 * fist)
    for k in range(1, 6):
        for j in range(1, 4):
            n = f'finger{k}-{j}.{s}'
            if n not in B:
                continue
            if k == 1:   # The thumb lies loosely beside the hand.
                a = (.10, .18, .16)[j - 1] * min(1.3, c / .3) + fist * (.25, .55, .6)[j - 1]
            else:   # Every finger bends a little more than its neighbour, and most in the middle joint.
                rest = (.20 + .075 * (k - 2), .40 + .065 * (k - 2), .22 + .04 * (k - 2))[j - 1]
                a = rest * min(1.25, c / .3) * (1 - fist) + (1.35 if j < 3 else 1.0) * fist
            if rnd:
                a += rnd.uniform(-.05, .05) * min(1, c / .3)
            q = Matrix.Rotation(a, 3, 'X').to_quaternion()
            if j == 1 and k != 3:   # At rest the fingers lie side by side, not spread.
                own = B[n].matrix_local.to_3x3()
                near = ahead(n).rotation_difference(mid)
                near = near.slerp(near.__class__(), 1 - ((.30 if k == 1 else .62) * min(1, c / .2)))
                q = (own.inverted() @ near.to_matrix() @ own).to_quaternion() @ q
            out[n] = q
    return out


def hands(rig, curl=None, seed=0, along=None):
    """Fingers at rest are bent, each a little more than its neighbour. curl: 0 flat, .3 at rest, 1 a fist; {'L': .., 'R': ..} for
    each hand. along: (frames, {'L': curls, 'R': curls}) for hands that open and close."""
    P = rig.pose.bones
    for s in 'LR':
        c = curl.get(s) if isinstance(curl, dict) else curl
        if along:
            frames, curls = along[0], along[1][s]
            for i in sorted({*range(0, len(frames), 3), len(frames) - 1}):
                for n, q in _bend(rig, s, float(curls[i]), random.Random(seed + 5 + ord(s))).items():
                    P[n].rotation_mode = 'QUATERNION'
                    P[n].rotation_quaternion = q
                    P[n].keyframe_insert('rotation_quaternion', frame=int(frames[i]))
            continue
        for n, q in _bend(rig, s, .3 if c is None else c, random.Random(seed + 5 + ord(s)) if c is None else None).items():
            P[n].rotation_mode = 'QUATERNION'
            P[n].rotation_quaternion = q
    return rig


def look(rig, at, frame=1, ease=9, head=.55, until=None):
    """The head and the eyes turn to a point, a person or an object: the eyes first, as in life. at: (x, y, z), someone from
    people.meet(), or an object such as the camera, which they keep following. until: the frame they turn away again. head: how much of the turn the head takes."""
    import cine
    if getattr(at, 'type', '') == 'ARMATURE' and 'head' in at.data.bones:   # Someone: we look at their eyes, wherever they go.
        goal = cine.empty('eyes of ' + at.name)
        c = goal.constraints.new('COPY_LOCATION')
        # From the foot of the neck, which no look turns: two people who look at each other must not wait for each other.
        c.target, c.subtarget, c.use_offset = at, 'neck01', True
        b_ = at.data.bones
        goal.location = (0, 0, ((b_['eye.L'].head_local if 'eye.L' in b_ else b_['head'].tail_local).z - b_['neck01'].head_local.z) * at.matrix_world.to_scale().z)
        bpy.context.view_layer.update()
    elif hasattr(at, 'matrix_world'):
        goal = at
    else:
        goal = cine.empty('look at')
        goal.location = at
    P = rig.pose.bones
    s = bpy.context.scene
    bob = cine.empty('head turns to')
    c = bob.constraints.new('COPY_LOCATION')
    c.target, c.use_offset = goal, True
    bob['far'] = max(.5, (goal.matrix_world.translation - rig.matrix_world @ rig.data.bones['head'].head_local).length) if 'head' in rig.data.bones else 2.0
    _GOALS.setdefault(rig.name, []).append(bob)
    _bob(bob, rig)
    if frame <= s.frame_start:   # Already looking when the shot begins: a head that snaps round then would whip the hair.
        frame, ease = s.frame_start - 20, 1
    now, most = s.frame_current, {'neck02': .35, 'head': .85, 'eye.L': .42, 'eye.R': .42}   # Radians: nobody turns further.
    for n, part, late, quick in (('neck02', head * .3, 3, ease), ('head', head, 3, ease), ('eye.L', 1.0, 0, max(2, ease // 4)), ('eye.R', 1.0, 0, max(2, ease // 4))):
        b = P.get(n)
        if not b:
            continue
        c = b.constraints.new('DAMPED_TRACK')
        c.target = goal if n.startswith('eye') else bob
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
