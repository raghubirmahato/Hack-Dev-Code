"""Lettering as pictures: any script, also Devanagari, with a hand-lettered face of its own (Kalam, free under the SIL Open Font License)."""
import os, re, shutil, subprocess, tempfile
import numpy as np
import paint

HERE = os.path.dirname(os.path.abspath(__file__))


def font(script='latin', bold=False, hand=False):
    """The font file for a script: 'latin' or 'deva'. hand: as if written by hand."""
    if hand and os.path.exists(os.path.join(HERE, 'kalam.ttf')):
        return os.path.join(HERE, 'kalam.ttf')
    import edit
    return edit._font(bold, script)


def script_of(text):
    return 'deva' if re.search(r'[\u0900-\u097f]', text) else 'latin'


def picture(text, px, colour='#f3d9a0', script=None, hand=False, bold=False, shade='soft', spacing=.35):
    """Words as a see-through picture, trimmed. px: height of the letters; shade: 'soft', a glow of dark, 'hard', a cut shadow, or
    None. Lines are split by line breaks and lie under each other, each set in a little."""
    script = script or script_of(text)
    file = font(script, bold, hand)
    rows = [_row(line, px, file) for line in text.split('\n')]
    step = int(px * (1 + spacing) * 1.25)
    pad = int(px * .5)
    w = max(r.shape[1] for r in rows) + 2 * pad + int(px * 1.4) * (len(rows) > 1)
    h = step * (len(rows) - 1) + max(r.shape[0] for r in rows) + 2 * pad
    m = np.zeros((h, w), np.float32)
    for i, r in enumerate(rows):
        x = pad + ((w - 2 * pad - r.shape[1]) if len(rows) > 1 and i % 2 == 0 else 0)
        y = pad + i * step
        m[y:y + r.shape[0], x:x + r.shape[1]] = np.maximum(m[y:y + r.shape[0], x:x + r.shape[1]], r)
    c = paint.hexed(colour)
    down = np.linspace(1.10, .86, h)[:, None, None]
    top = np.clip(c * down, 0, 1) * np.ones((h, w, 3), np.float32)
    if shade == 'hard':
        d = max(1, round(px * .055))
        s = np.maximum(paint.shifted(m, d, d), paint.shifted(m, d * .5, d * .5)) * .92
        s = np.maximum(s, np.clip(paint.blur(m, px * .06) * .7, 0, 1))
    elif shade:
        s = np.clip(paint.blur(paint.shifted(m, px * .03, px * .04), px * .05) * 1.5, 0, .85)
    else:
        s = np.zeros_like(m)
    al = m + s * (1 - m)
    out = (top * m[..., None] + np.array([.10, .05, .03], np.float32) * (s * (1 - m))[..., None]) / np.maximum(al, 1e-4)[..., None]
    a = np.dstack([out, al])
    a.flags.writeable = True
    return a.astype(np.float32)


def _row(text, px, file):
    """One line as a mask, made by FFmpeg, which knows how letters of every script join."""
    ff = shutil.which('ffmpeg')
    if not ff:
        raise RuntimeError('FFmpeg is needed for lettering')
    w, h = int(px * (len(text) * 1.1 + 3)) // 2 * 2, int(px * 2.4) // 2 * 2
    path = os.path.join(tempfile.gettempdir(), f'letters-{os.getpid()}.txt')
    with open(path, 'w', encoding='utf8', newline='') as f:
        f.write(text)
    esc = lambda p: p.replace('\\', '/').replace(':', '\\:')
    face = f"fontfile='{esc(file)}':" if file else ''
    try:
        p = subprocess.run([ff, '-v', 'error', '-f', 'lavfi', '-i', f'color=black:s={w}x{h}', '-vf', f"format=gray,drawtext={face}textfile='{esc(path)}':fontsize={px}:fontcolor=white:x={int(px * .8)}:y={int(px * .5)}", '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True)
    finally:
        os.remove(path)
    if len(p.stdout) != w * h:
        raise RuntimeError('FFmpeg could not write "' + text + '": ' + p.stderr.decode('utf8', 'replace')[-300:])
    a = np.frombuffer(p.stdout, np.uint8).reshape(h, w).astype(np.float32) / 255
    a = np.clip((a - 16 / 255) / (219 / 255), 0, 1) if a.max() < .97 or a.min() > .03 else a
    on = np.flatnonzero(a.max(0) > .05)
    if not len(on):
        return np.zeros((h, 4), np.float32)
    return a[:, max(0, on[0] - 2):on[-1] + 3]


def written(a, t, rows=1, soft=.16):
    """A picture of words as far as the pen has come: t from 0 to 1. With several rows one is written after the other."""
    h, w = a.shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    row = np.minimum((y / h * rows).astype(int), rows - 1)
    on = a[..., 3].max(0) > .05
    x0, x1 = np.flatnonzero(on)[[0, -1]] if on.any() else (0, w)
    u = (x - x0 + (y % (h / rows)) * .12) / max(1, x1 - x0)
    go = np.clip(t, 0, 1) * rows - row
    m = paint.smooth(go * (1 + soft) - u, 0, soft)
    out = a.copy()
    out[..., 3] *= m
    return out
