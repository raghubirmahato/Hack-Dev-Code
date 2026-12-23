"""Whole edits in one call: a finished first version in a minute or two. Look at it, then change its words, or copy the function and change it.

    from edits import reel, talk            # a script for: kit.py run film.py
    reel(['raw/sea.mp4', ('raw/street.mp4', 2.5)], voice='raw/memo.wav', lines='What is said. Word for word.', out='reel.mp4')
"""
import os

import desk
from edit import Film, Mix, check, listen, load, music, probe, scratch, shutil, snap  # noqa: F401
from post import Clip, Words, sheet
from sound import RATE


def reel(clips, voice=None, lines=(), out='reel.mp4', size=(1080, 1920), look='film print', amount=.6, tune='calm', captions='pop', like=None, song=None, length=None, title=None, tight=2.6):
    """Raw clips and a spoken voice become one film: repairs, one look, cuts on the speech, clean voice, quiet music, live captions.
    clips: files, or (file, start) for the good moment, in order. lines: what is said, as plain text: the times of the words are found in the
    recording (or a list with 'start', 'end', 'text'). like: the number of the clip
    the others are matched to (found by itself). song: a music file instead of tune. tight: longest shot in seconds. Prints what was repaired."""
    clips = [c if isinstance(c, (tuple, list)) else (c, None) for c in clips]
    said, talk_ = [], None
    if voice:
        raw = load(voice)
        said.append(f"voice: {', '.join(desk.measure(raw)['problems']) or 'nothing broken'}; cleaned and levelled")
        talk_ = desk.voice(raw, 'podcast')
        lines = desk.timed(lines, talk_) if isinstance(lines, str) else lines
    total = length or (len(talk_) / RATE + .7 if voice else min(15, 2.2 * len(clips)))
    # Cuts: where sentences begin, and more where a shot would get long; without a voice on the beat.
    lead = .25 if voice else 0
    tune_, beats = (load(song, mono=False), listen(song)['beats']) if song else music(tune, total + .5)
    marks = [lead + q['start'] - .12 for q in lines if q['start'] > .8] or list(beats[::2])
    cuts, step = [0.0], total / max(len(clips), round(total / tight))
    while cuts[-1] + step * 1.35 < total:
        cuts.append(snap(cuts[-1] + step, [m for m in marks if m - cuts[-1] > .7], step * .3))
    cuts.append(total)
    d, film = scratch('reel'), Film(*size, 24)
    try:
        parts, used = [], {}
        for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
            path, start = clips[i % len(clips)]
            whole, need = probe(path)['duration'], b - a + .1
            at = used.get(path, start if start is not None else max(0, (whole - need) * .3))
            at = min(at, max(0, whole - need))
            used[path] = at + need if at + 2 * need < whole else 0.0
            c = Clip(path, at, min(need, whole))
            if whole < need:   # Too short: a little slower instead of a frozen end.
                c.slow(max(.4, whole / need), smooth=whole / need < .8)
            said += [f'{os.path.basename(path)}: {t}' for t in c.repair()]
            parts.append(c)
        if len(parts) > 1:
            best = like if like is not None else max(range(len(parts)), key=lambda k: parts[k].worth())
            ref = parts[best].save(os.path.join(d, 'ref.mkv'))
            for k, c in enumerate(parts):
                if clips[k % len(clips)][0] != clips[best % len(clips)][0]:
                    c.match(ref, strength=.65)
            said.append(f'colours matched to {os.path.basename(clips[best % len(clips)][0])}')
        for i, c in enumerate(parts):
            shape = c.info['width'] / c.info['height']
            c.reframe(*size) if shape > size[0] / size[1] * 1.2 else c.size(*size)
            film.shot(c.grade(look, amount=amount).save(os.path.join(d, f'{i:02d}.mkv')), cuts[i + 1] - cuts[i], into='cut' if i % 3 else 'dissolve' if i else 'dip', punch=.03 if i % 3 == 1 else 0)
        mix = Mix(film.at)
        if voice:
            mix.add(talk_, lead, bus='voice')
        mix.add(tune_[:int(film.at * RATE)], 0, .5 if voice else .9, bus='music')
        rough = os.path.join(d, 'film.mp4')
        film.save(rough, mix.save(os.path.join(d, 'mix.wav'), fade=.8), look=None)
        words = Words(*size)
        if lines and captions:
            words.live(lines, captions, at=lead)
        if title:
            words.letters(title, .2, min(2.4, total * .4), y=.22, size=.075)
        words.burn(rough, out) if words.events else shutil.copyfile(rough, out)
    finally:
        shutil.rmtree(d, ignore_errors=True)
    return _told(out, film, said)


def talk(path, out='talk.mp4', name=None, what='', lines=(), size=None, look='clean', start=0.0, end=None, tune=None, captions='clean', zoom=.06):
    """Someone who speaks to the camera: pauses cut out, light and colour repaired, clean voice, a name strap, captions. lines: what is
    said, as plain text, or with times of the whole file; they are moved with the cuts. zoom: jumps nearer on every second cut to hide the joins."""
    d = scratch('talk')
    try:
        c = Clip(path, start, (end - start) if end else None)
        said = c.repair()
        w, h = size or (c.info['width'], c.info['height'])
        if c.info['width'] / c.info['height'] > w / h * 1.2:
            c.reframe(w, h)
        good = c.grade(look, amount=.7).save(os.path.join(d, 'good.mkv'))
        x = load(good)
        said.append(f"voice: {', '.join(desk.measure(x)['problems']) or 'nothing broken'}; cleaned and levelled")
        x, film = desk.voice(x, 'podcast'), Film(w, h, round(c.info['fps']) or 24)
        near = Clip(good).filter(f'crop=iw/{1 + zoom}:ih/{1 + zoom}:(iw-ow)/2:(ih-oh)*.35,scale={w}:{h}:flags=lanczos').save(os.path.join(d, 'near.mkv')) if zoom else good
        spoken = desk.talking(good)
        if isinstance(lines, str):
            lines = [dict(q, start=q['start'] + start, end=q['end'] + start) for s in desk.timed(lines, x) for q in s['words']]
        for i, (a, b) in enumerate(spoken):
            film.shot(near if i % 2 else good, b - a, start=a)
        mix = Mix(film.at)
        words, at = Words(w, h), 0.0
        for a, b in spoken:
            piece = x[int(a * RATE):int(b * RATE)].copy()
            n = min(len(piece) // 2, RATE // 100)
            piece[:n] *= [k / n for k in range(n)]
            piece[-n:] *= [1 - k / n for k in range(n)]
            mix.add(piece, at, bus='voice')
            mine = [dict(start=max(0, q['start'] - start - a), end=min(b - a, q['end'] - start - a), text=q['text']) for q in lines if a - .05 <= (q['start'] + q['end']) / 2 - start < b + .05]
            if mine and captions:
                words.live(mine, captions, at=at)
            at += round((b - a) * film.fps) / film.fps
        said.append(f"{len(spoken) - 1} pauses cut: {c.info['duration']:.1f} s became {film.at:.1f} s")
        if tune:
            mix.add(music(tune, film.at)[0], 0, .4, bus='music')
        if name:
            words.strap(name, what, .6, 4, y=.72)
        rough = os.path.join(d, 'film.mp4')
        film.save(rough, mix.save(os.path.join(d, 'mix.wav')), look=None, vignette=False, grain=2)
        words.burn(rough, out) if words.events else shutil.copyfile(rough, out)
    finally:
        shutil.rmtree(d, ignore_errors=True)
    return _told(out, film, said)


def _told(out, film, said):
    """Say what was done and what still is not right."""
    facts = check(out, film.cuts)
    look = sheet(out, os.path.splitext(out)[0] + '-sheet.png')
    print(f"{out}: {facts['duration']:.1f} s, {facts['width']}x{facts['height']}, {facts.get('loudness')} LUFS")
    for t in dict.fromkeys(said):
        print('  repaired -', t)
    for t in facts['problems']:
        print('  STILL WRONG -', t)
    print(f'  now open {look} with read_image, judge every shot, and change only what is wrong')
    return facts
