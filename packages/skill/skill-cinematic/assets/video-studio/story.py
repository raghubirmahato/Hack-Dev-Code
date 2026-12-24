"""A whole film from one description: painted, moving, with sound, music and written words. One command does every step.

    python kit.py story film.json [--quick]          makes film.mp4 and film-sheet.png beside film.json

film.json:
    {"style":  "hand-painted animated film, soft gouache, thin brown lines, warm light, paper grain",
     "people": "Asha, a young woman with long black hair, yellow blouse, red scarf; Dev, a young man in a white shirt",
     "place":  "an old town street with tall trees and stone houses, autumn",
     "music":  "tender ballad, solo bansuri, warm strings, slow, studio recording",
     "shots": [{"see":  "wide: Asha walks down a street of old trees at sunset, one road, one car",
                "move": "she walks towards us, scarf and hair flow, leaves drift; the camera stays still",
                "hear": "soft shoes on stone, dry leaves, light wind, close",
                "check": {"people": 1, "cars": 1, "Is she looking away from us?": "no"},
                "words": "I walked home slowly", "seconds": 3}, ...]}

check is how mistakes are found: count everything that must not be doubled or missing, above all the things people hold and sit in (oars 2, boats 1,
umbrellas 1), and ask yes-or-no questions. A picture that fails is painted again, up to four times, and the best is kept.
place is what all shots share. people: persons parted by semicolons, each beginning with the name that see uses; they are painted first, on their own.
style, people and at least one shot with see and move are needed; the rest may be left out. For a photograph say so in style: "85 mm
photograph, natural skin with visible pores". More for a shot: "from": a 3D still or picture that gives its camera and pose; "seed": 2 for
another picture, "take": 2 for another movement of the same picture; "into": how it begins (cut, dissolve, brush, ink ...); "at": [x, y] of its words. For the film: "size": "3840x2160", "wide": false to keep places mono.

What is made is kept in film-parts and used again: change one shot and only that one is made anew. --quick shows movement fast and a little
soft; the same file without it then gives the same movement in full quality. Both are Full HD films to deliver; when
somebody asks for a quick one, --quick is it. On a laptop card two shots of three seconds take about 8 minutes quick and 12 in full, three
about 11 and 16; a picture that has to be painted again adds one or two.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))

# What may fly about on purpose; anywhere else, small things in the air are a fault of the movement.
FLYING = r'lea(f|ves)|petal|snow|firefl|butterfl|bubble|spark|bird|gull|dust|confetti|rain|feather|insect|ember|smoke|seed'


def key(*what):
    return hashlib.sha1(json.dumps(what, sort_keys=True).encode()).hexdigest()[:8]


def who(people, see):
    """Only those who are in the shot: whoever is described gets painted. Persons are parted by semicolons and begin with a name or what they are."""
    each = [p.strip() for p in people.split(';') if p.strip()]
    small = {'the', 'his', 'her', 'their', 'old', 'young', 'little', 'small', 'tall', 'and'}

    def there(p):
        head = re.split(r',| is | with | in | who | wears ', p)[0]
        return any(re.search(r'\b' + re.escape(w) + r'\b', see, re.I) for w in re.findall(r'\w+', head) if len(w) > 1 and w.lower() not in small)
    return '; '.join([p for p in each if there(p)] or (each if len(each) == 1 else []))


def sheet(told, folder):
    """The people on plain ground, painted first: every shot follows it, so they stay the same without copying a whole picture."""
    each = [p.strip().rstrip('.') for p in told.get('people', '').split(';') if p.strip()]
    if not each:
        return None
    say = f"Character sheet: {len(each)} {'person' if len(each) == 1 else 'people'} standing side by side, full figure from head to feet, facing us, arms at their sides, holding nothing, on a plain light grey ground, nothing else. {'; '.join(each)}. {told['style'].rstrip('.')}. No text."
    seed = int(told.get('seed') or 7)
    return dict(prompt=say, refs=[], out=os.path.join(folder, f'people-{key(say, seed)}.png'), seed=seed, w=1280, h=704)


def alike(a, b):
    """How much two pictures are the same picture, from 0 to 1."""
    import numpy as np
    small = [np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-vf', 'scale=48:27', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout, np.uint8).astype(float) for p in (a, b)]
    x, y = (v - v.mean() for v in small)
    return float((x * y).sum() / max(1e-9, ((x * x).sum() * (y * y).sum()) ** .5))


def plan(told, folder, quick, seeds, takes=None):
    """Every file that will be made. seeds: which try of each shot's picture is used; takes: which try of its movement."""
    style, people, shots = told['style'], told.get('people', ''), told['shots']
    base = os.path.dirname(folder)
    pictures, clips, sounds = [], [], []
    cast = sheet(told, folder)
    for i, s in enumerate(shots, 1):
        refs = [os.path.join(base, s['from'])] if s.get('from') else []
        say = 'Camera, pose and place as in image 1. ' if refs else ''
        here = who(people, s['see'])
        if cast and here:
            refs.append(cast['out'])
            say += f'The people of image {len(refs)}, with exactly the same faces, hair and clothes and in the same way of painting, now in a real scene and in new poses. '
        say += f"{s['see'].rstrip('.')}. {('Place: ' + told['place'].rstrip('.') + '. ') if told.get('place') else ''}{('Who is who: ' + here.rstrip('.') + '. Nobody else is in the picture. ') if here else ''}{style.rstrip('.')}. One single picture that fills the whole frame to every edge, without a border, without text."
        seed, sec = int(s.get('seed') or 7) + 100 * seeds[i - 1], min(4.5, float(s.get('seconds') or 3))
        picture = os.path.join(folder, f'shot{i}-{key(say, refs, seed)}.png')
        take = int(s.get('take') or 1) + (takes or {}).get(i - 1, 0)
        clip = os.path.join(folder, f"shot{i}-{key(picture, s['move'], sec, take)}{'-quick' if quick else ''}.mp4")
        pictures.append(dict(prompt=say, refs=refs, out=picture, seed=seed, w=1376, h=768, trim=[1280, 704]))   # The mover's size after a rim is cut off: painted films tend to grow a paper border.
        w, h = (1280, 704) if quick else map(int, told.get('size', '1920x1080').lower().split('x'))
        clips.append(dict(image=picture, prompt=f"{style.split(',')[0]}. {s['move'].rstrip('.')}. Clear air, nothing passes in front of the faces.", out=clip, seconds=sec + .5, seed=take, quick=quick, w=w, h=h))
        sounds.append(dict(prompt=s['hear'], out=os.path.join(folder, f"hear{i}-{key(s['hear'], sec, seed)}.wav"), seconds=sec + 1, seed=seed, wide=told.get('wide', True)) if s.get('hear') else None)
    length = sum(c['seconds'] - .5 for c in clips)
    music = dict(prompt=told['music'], out=os.path.join(folder, f"music-{key(told['music'], length, told.get('bpm'))}.wav"), seconds=max(12, length + 3), bpm=told.get('bpm'), seed=3) if told.get('music') else None
    return pictures, clips, sounds, music


def make(what, jobs, folder):
    jobs = [j for j in jobs if j and not os.path.exists(j['out'])]
    if not jobs:
        return
    path = os.path.join(folder, what + '.json')
    json.dump(jobs, open(path, 'w', encoding='utf-8'), indent=1)
    for wait in (0, 45, 120):   # Another program may hold the memory for a while; what is made already is not made again.
        time.sleep(wait)
        left = [j for j in jobs if not os.path.exists(j['out'])]
        json.dump(left, open(path, 'w', encoding='utf-8'), indent=1)
        if not left or not subprocess.run([sys.executable, os.path.join(HERE, 'kit.py'), what, '--jobs', path]).returncode:
            break
    if not all(os.path.exists(j['out']) for j in jobs):
        raise SystemExit(f'story: "{what}" did not finish; what was made is kept, so the same command goes on from there')


def look(jobs, folder):
    """How sure the judge is of each fact in each picture."""
    if not jobs:
        return []
    path, out = os.path.join(folder, 'look.json'), os.path.join(folder, 'facts.json')
    json.dump(jobs, open(path, 'w', encoding='utf-8'), indent=1)
    if subprocess.run([sys.executable, os.path.join(HERE, 'kit.py'), 'look', '--jobs', path, '--out', out]).returncode:
        raise SystemExit('story: the judge could not look')
    return json.load(open(out, encoding='utf-8'))


def moved(told, clips, which, folder):
    """What is no longer right in the middle and at the end of each clip."""
    jobs = []
    for i in which:
        for part, at in (('middle', clips[i]['seconds'] / 2), ('end', clips[i]['seconds'] - .6)):
            out = f"{clips[i]['out']}.{part}.png"
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{at:.2f}', '-i', clips[i]['out'], '-frames:v', '1', '-vf', 'scale=1280:-2', out], check=True)
            s = told['shots'][i]
            air = {} if re.search(FLYING, f"{s['see']} {s['move']} {told['style']}", re.I) else {'Are small scribbles, bubbles or doodles floating in the air?': 'no'}
            jobs.append(dict(image=out, check={**air, **s['check']}))
    facts = look(jobs, folder)
    return {i: sorted({k for f in facts[2 * n:2 * n + 2] for k, v in f.items() if v < .5}) for n, i in enumerate(which)}


def paint(told, folder, quick):
    """Paint the people, then every shot; look, and paint again what is wrong."""
    shots, tries = told['shots'], 4
    make('paint', [sheet(told, folder)], folder)
    memory = os.path.join(folder, 'seen.json')
    seen = json.load(open(memory, encoding='utf-8')) if os.path.exists(memory) else {}
    seeds, wrong, found, open_ = [0] * len(shots), {}, {i: [] for i in range(len(shots))}, list(range(len(shots)))
    for n in range(tries):
        for i in open_:
            seeds[i] = n
        pictures = plan(told, folder, quick, seeds)[0]
        make('paint', [pictures[i] for i in open_], folder)
        new = [i for i in open_ if shots[i].get('check') and key(pictures[i]['out'], shots[i]['check']) not in seen]
        for i, f in zip(new, look([dict(image=pictures[i]['out'], check=shots[i]['check']) for i in new], folder)):
            seen[key(pictures[i]['out'], shots[i]['check'])] = f
        json.dump(seen, open(memory, 'w', encoding='utf-8'))
        for i in open_:
            same = max([alike(pictures[i]['out'], pictures[k]['out']) for k in range(i)], default=0)
            found[i].append({**(seen[key(pictures[i]['out'], shots[i]['check'])] if shots[i].get('check') else {}), 'a picture of its own': 1.0 if same < .9 else 0.0})
        open_ = [i for i in open_ if min(found[i][-1].values()) < .5]
        if not open_:
            break
    for i in open_:   # Nothing passed: keep the try with the fewest mistakes, and say so.
        best = max(range(len(found[i])), key=lambda n: sum(v >= .5 for v in found[i][n].values()) + sum(found[i][n].values()) / 100)
        seeds[i] = best
        wrong[i] = [k for k, v in found[i][best].items() if v < .5]
    return seeds, wrong


def even(x, level):
    """Bring a sound to a level in dB, measured where it sounds: models make a breath as quiet as it is, and a score as loud as it can be."""
    import numpy as np
    x = np.asarray(x, float)
    size = 2400
    blocks = np.sqrt((x[:len(x) // size * size].reshape(-1, size * x.shape[1]) ** 2).mean(1))
    now = 20 * np.log10(max(1e-6, float(np.sqrt((blocks[blocks >= np.quantile(blocks, .6)] ** 2).mean()))))
    gain = 10 ** (min(26.0, level - now) / 20)
    peak = float(np.abs(x).max()) * gain
    return np.tanh(x * gain) if peak > .9 else x * gain


def main(argv):
    names = [a for a in argv if not a.startswith('--')]
    if not names or not os.path.exists(names[0]):
        print(__doc__)
        return 2
    import numpy as np
    import edit
    import sound
    path, quick, t0 = os.path.abspath(names[0]), '--quick' in argv, time.time()
    told = json.load(open(path, encoding='utf-8'))
    lost = [k for k in ('style', 'shots') if not told.get(k)] + [f'shot {i}: {k}' for i, s in enumerate(told.get('shots') or [], 1) for k in ('see', 'move') if not s.get(k)]
    if lost:
        print('story: these are missing:', ', '.join(lost))
        return 2
    name = os.path.splitext(path)[0]
    folder = name + '-parts'
    os.makedirs(folder, exist_ok=True)
    seeds, wrong = paint(told, folder, quick)
    pictures, clips, sounds, music = plan(told, folder, quick, seeds)
    make('hear', sounds, folder)
    make('score', [music], folder)
    takes, later = {}, {}
    ends = [i for i, s in enumerate(told['shots']) if s.get('check') and i not in wrong]
    for n in range(3):   # Movement may add or lose things: look at the middle and the end, and do a wrong one again.
        clips = plan(told, folder, quick, seeds, takes)[1]
        make('animate', clips, folder)
        faults = moved(told, clips, ends, folder)
        for i in ends:
            if i not in later or len(faults[i]) < len(later[i][1]):
                later[i] = (takes.get(i, 0), faults[i])
        ends = [i for i in ends if faults[i]]
        if not ends:
            break
        takes.update({i: n + 1 for i in ends})
    takes, later = {i: t for i, (t, _) in later.items()}, {i: f for i, (_, f) in later.items()}
    clips = plan(told, folder, quick, seeds, takes)[1]

    w, h = map(int, told.get('size', '1920x1080').lower().split('x'))   # Also a quick film is delivered in full size, only a little softer.
    for c in clips:   # The size is on purpose here, so the film need not warn about it.
        if quick and not os.path.exists(c['out'] + '.large.mp4'):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', c['out'], '-vf', f'scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h},unsharp=5:5:.5', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p', c['out'] + '.large.mp4'], check=True)
    film, at = edit.Film(w, h, 24), []
    for s, c in zip(told['shots'], clips):
        at.append(film.shot(c['out'] + ('.large.mp4' if quick else ''), c['seconds'] - .5, into=s.get('into', 'dissolve') if at else 'cut'))
        if s.get('words'):
            x, y = s.get('at') or (.5, .84)
            sec = c['seconds'] - .5
            film.write(s['words'], at[-1] + .25, sec - .45, x=x, y=y, size=.06, writing=min(sec * .5, .3 + .06 * len(s['words'])))
    mix = sound.Mix(film.at)
    for t, j in zip(at, sounds):
        if j:
            x = np.array(sound.load(j['out'], mono=False), float)
            a, b = int(.2 * sound.RATE), int(.5 * sound.RATE)
            x[:a] *= np.linspace(0, 1, a)[:, None]
            x[-b:] *= np.linspace(1, 0, b)[:, None]
            mix.add(even(x, -21), max(0.0, t - .1), 1.0, bus='place')
    if music:
        mix.add(even(sound.load(music['out'], mono=False), -27), 0, 1.0, bus='music')   # Under what is seen, never over it.
    out, wav = name + ('-quick.mp4' if quick else '.mp4'), os.path.join(folder, 'mix.wav')
    mix.save(wav, fade=1.0)
    film.save(out, wav, grain=3, look=None, vignette=False, fade=.6)
    sheet = os.path.splitext(out)[0] + '-sheet.png'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', out, '-vf', f'fps={12 / film.at:.4f},scale=640:-2,tile=4x3', '-frames:v', '1', sheet], check=True)
    facts = edit.check(out)
    print(f"story: {out}, {facts['duration']} s, {w}x{h}, made in {(time.time() - t0) / 60:.0f} minutes. Problems: {', '.join(map(str, facts['problems'])) or 'none found'}")
    for i, k in sorted(wrong.items()):
        print(f"story: shot {i + 1} never passed: {', '.join(k)}. Say it in other words, or make the picture simpler.")
    for i, k in sorted(later.items()):
        if k:
            print(f"story: shot {i + 1} is right at first, but not after it moved, in three takes: {', '.join(k)}. Ask for less movement.")
    print(f'story: look once at {sheet}: faces, hands, one of each thing. If a shot is wrong, change its words or "seed" in {path} and run the same command: only that shot is made again.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
