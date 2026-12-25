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
umbrellas 1), and ask yes-or-no questions about what matters, colours too ("Is the tea brown?": "yes"). Everything in the picture is counted, the background too: where the place
has more of a thing (cups on a kitchen shelf, boats in a harbour), do not count it but ask about the one that matters ("Does she hold exactly one cup?": "yes").
Four or five checks for a shot are enough; each one that fails for no good reason costs two minutes. Ask only
what anybody would answer the same way ("Is a red kite in the sky?"), nothing about degree (high, clearly, very, big). Extra arms, legs, spouts and wheels are looked for anyway. In a picture that fails only the
mistake is painted anew; if that does not help, the whole picture, up to four tries (quick: two), and the best is kept.
place is what all shots share. people: persons parted by semicolons, each beginning with the name that see uses; they are painted first, on their own.
style, people and at least one shot with see and move are needed; the rest may be left out. For a photograph say so in style: "85 mm
photograph, natural skin with visible pores". More for a shot: "picture": your own finished picture, used as it is; "from": a 3D still or picture that gives its camera and pose; "seed": 2 for
another picture, "take": 2 for another movement of the same picture; "into": how it begins (cut, dissolve, brush, ink ...); "at": [x, y] of its words. For the film: "out": "baker.mp4", "size": "3840x2160", "wide": false to keep places mono.

Two things in two hands need a sentence for each hand, and room between them, or they melt into one: "His right hand holds one wooden mallet
raised high beside his head, about to strike. His left hand holds one steel chisel upright, its blade on the wood." Said like this 6 of 6 pictures
came right; "carves with a chisel and a mallet, the chisel in his left hand, the mallet in his right" gave 0 of 6.

When no picture of a shot comes right, it stops once before filming and says so: change that shot's words and run it again.
What is made is kept in film-parts and used again: change one shot and only that one is made anew. --quick shows movement fast and a little
soft. Both are Full HD films to deliver, so make one of them, not both: --quick when somebody asks for a quick one,
otherwise the full one at once. A quick film first, as a trial, takes nearly as long as the film itself. On a laptop card two shots of three seconds take about 10 minutes quick and 13 in full, three
about 14 and 19; a picture that has to be painted again adds one or two.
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
OWN = 'a picture of its own'
UNSEEN = []   # Pictures the judge could not look at.
# On 16 clips every good one got at least .98 for this and every bad one (a loaf gone, a violin plate that became a violin) at most .68.
SAME = 'The left and the right half are two moments of one film shot. Has any object changed its shape, disappeared or newly appeared?'
STILL = 'Almost a still moment: breathing, a blink, a small turn of the head, cloth and hair stir a little, the light lives. The camera glides slowly closer. Hands and everything in them stay as they are; nothing new comes into the picture.'
# Movement that is meant to change, bring or take away something.
CHANGING = r"\b(open|clos|break|broke|tear|cut|slic|carv|peel|pour|fill|empt|melt|burn|light up|lights? (?:a|the)|ignit|explod|burst|bloom|grow|shrink|fold|unfold|unwrap|wrap|build|assembl|mould|mold|shap|transform|turns? into|becom|appear|disappear|vanish|enter|leav|arriv|walks? (?:in|out|away)|flies? (?:in|out|away)|drops?|falls?|throw|catch|picks? up|puts? (?:down|on|away)|takes? (?:off|out|from)|hands? over|eat|bit(?:e|es)|drink)"
FLYING = r'lea(f|ves)|petal|snow|firefl|butterfl|bubble|spark|bird|gull|dust|confetti|rain|feather|insect|ember|smoke|seed'


def melting(see):
    """Two tools of which one strikes the other, without room between them: the painter makes one tool of them."""
    both = re.search(r'\b(mallet|hammer)s?\b', see, re.I), re.search(r'\b(chisel|nail|punch|peg|wedge|stake)s?\b', see, re.I)
    if all(both) and not re.search(r'raised|lifted|high (?:above|beside|over)|above (?:his|her|the) (?:head|shoulder)|swings? back', see, re.I):
        return both[0].group(1).lower(), both[1].group(1).lower()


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


def strangers(people, see):
    """Names as somebody who only sees the picture would say them. Asked "Is Kiran carving?" the judge said no to 5 of 5 pictures of a man carving."""
    here = [p.strip() for p in who(people, see).split(';') if p.strip()]
    out = {}
    for p in here:
        name = re.match(r"([A-Z][\w'-]*(?: [A-Z][\w'-]*)*)\s*(?:,|\(| is | - )", p)
        if not name or re.match(r'(A|An|The|One|Two)\b', name[1]):
            continue
        rest = p[name.end():].strip()
        kind = re.search(r'\b(woman|girl|lady|grandmother|mother|man|boy|grandfather|father|child|baby|dog|cat|horse|robot)\b', rest, re.I)
        look = re.split(r'[,.]', re.sub(r'^(a|an|the)\s+', '', rest, flags=re.I))
        kind = kind[1].lower() if kind else look[0].strip() or 'person'
        if len(here) > 1:   # Tell them apart by how they look.
            kind = ', '.join(x.strip() for x in look[:2] if x.strip()) or kind
        out[name[1]] = 'the ' + kind
        if ' ' in name[1] and not re.match(r'(Old|Young|Little|Big|Uncle|Aunt|Mr|Mrs|King|Queen)\b', name[1]):
            out.setdefault(name[1].split()[0], 'the ' + kind)
    return out


def sheet(told, folder):
    """The people on plain ground, painted first: every shot follows it, so they stay the same without copying a whole picture."""
    each = [p.strip().rstrip('.') for p in told.get('people', '').split(';') if p.strip()]
    if not each:
        return None
    say = f"Character sheet: {len(each)} {'person' if len(each) == 1 else 'people'} standing side by side, full figure from head to feet, facing us, arms at their sides, holding nothing, on a plain light grey ground, nothing else. {'; '.join(each)}. {told['style'].rstrip('.')}. No text."
    seed = int(told.get('seed') or 7)
    return dict(prompt=say, refs=[], out=os.path.join(folder, f'people-{key(say, seed)}.png'), seed=seed, w=1280, h=704)


# What painters build wrongly, asked for by name: "is anything wrong?" finds nothing, "does the kettle have two spouts?" does.
PARTS = [(r'kettle|tea ?pot|watering can', 'Does the {} have two spouts?'), (r'bicycle|bike|motorbike|scooter', 'Does the {} have more than two wheels?'),
         (r'horse|pony|donkey|cow|buffalo|goat|sheep|dog|cat|deer|elephant|yak', 'Does the {} have more than four legs?'), (r'guitar|violin|sitar|sarangi|ukulele', 'Does the {} have more than one neck?'),
         (r'umbrella|parasol', 'Does the {} have two handles?')]


def parts(told, shot):
    """The questions about the build of what is in a shot."""
    asks = {ask.format(m.group(0).lower()): 'no' for words, ask in PARTS for m in [re.search(rf'\b({words})\b', shot['see'], re.I)] if m}
    if who(told.get('people', ''), shot['see']):
        asks['Does anybody have more than two arms or hands?'] = 'no'
    return asks


PERSONS = r'(people|persons?|wom[ae]n|m[ae]n|girls?|boys?|child(ren)?|figures?)\b'


def counted(check):
    """The counts of a check, as the painter should hear them from the start. Not of people, and without a word about the
    background: "also far away in the background, people: exactly 1" made it paint strangers there, in 5 of 6 pictures."""
    many = [f'{k}: exactly {v}' for k, v in (check or {}).items() if isinstance(v, int) and not isinstance(v, bool) and not re.match(PERSONS, k, re.I)]
    return f"There are {', '.join(many)}. " if many else ''


def mend(picture, check, faults, out, seed):
    """Paint only the mistakes of a picture anew: what was right stays, so this succeeds where another try only makes other mistakes."""
    say = []
    for k in faults:
        v = check[k]
        if isinstance(v, int) and not isinstance(v, bool):
            say.append(f'there are no {k} at all' if v == 0 else f'the number of {k} in the whole picture is exactly {v}: take away any more of them, also small ones far away in the background, and show the empty place there; add one only if it is missing')
        else:
            say.append(f'the answer to "{k}" is {v}')
    return dict(prompt=f"Change only this in image 1: {'; '.join(say)}. Everything else stays exactly the same: the same people, faces, clothes, pose, place, light, camera and way of painting. No text.",
                refs=[picture['out']], out=out, seed=seed, w=1280, h=704)


def alike(a, b):
    """How much two pictures are the same picture, from 0 to 1."""
    import numpy as np
    small = [np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-vf', 'scale=48:27', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True, check=True).stdout, np.uint8).astype(float) for p in (a, b)]
    x, y = (v - v.mean() for v in small)
    return float((x * y).sum() / max(1e-9, ((x * x).sum() * (y * y).sum()) ** .5))


def plan(told, folder, quick, seeds, takes=None, chosen=None):
    """Every file that will be made. seeds: which try of each shot's picture is used; takes: which try of its movement; chosen: pictures that were mended."""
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
            one = len([p for p in here.split(';') if p.strip()]) == 1
            say += (f'The one person of image {len(refs)}, alone, with exactly the same face, hair and clothes' if one else f'The people of image {len(refs)}, alone together, with exactly the same faces, hair and clothes') + ' and in the same way of painting, now in a real scene and in new poses. '
        say += f"{s['see'].rstrip('.')}. {('Place: ' + told['place'].rstrip('.') + '. ') if told.get('place') else ''}{('Who is who: ' + here.rstrip('.') + '. Nobody else is in the picture. ') if here else ''}{counted(s.get('check'))}{style.rstrip('.')}. One single picture that fills the whole frame to every edge, without a border, without text."
        seed, sec = int(s.get('seed') or 7) + 100 * seeds[i - 1], min(4.5, float(s.get('seconds') or 3))
        picture = os.path.join(folder, f'shot{i}-{key(say, refs, seed)}.png')
        used = os.path.join(base, s['picture']) if s.get('picture') else (chosen or {}).get(i - 1, picture)
        take = int(s.get('take') or 1) + (takes or {}).get(i - 1, 0)
        again = (takes or {}).get(i - 1, 0)
        # After a take in which things melted, no word names an object any more: the mover adds what belongs to a word (a bow
        # to a violin) in every take, however calm. Without words both test takes kept the violin whole.
        move = STILL if again else s['move'].rstrip('.') + '.'
        clip = os.path.join(folder, f"shot{i}-{key(used, move if again else s['move'], sec, take)}{'-quick' if quick else ''}.mp4")
        pictures.append(dict(prompt=say, refs=refs, out=picture, seed=seed, w=1376, h=768, trim=[1280, 704]))   # The mover's size after a rim is cut off: painted films tend to grow a paper border.
        w, h = map(int, told.get('size', '1920x1080').lower().split('x'))
        clips.append(dict(image=used, prompt=f"{style.split(',')[0]}. {move} Clear air, nothing passes in front of the faces.", out=clip, seconds=sec + .5, seed=take, quick=quick, w=w, h=h))
        sounds.append(dict(prompt=s['hear'], out=os.path.join(folder, f"hear{i}-{key(s['hear'], sec, s.get('seed'))}.wav"), seconds=sec + 1, seed=int(s.get('seed') or 7), wide=told.get('wide', True)) if s.get('hear') else None)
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
    for wait in (0, 30, 90):   # The card may be full for a moment.
        time.sleep(wait)
        if not subprocess.run([sys.executable, os.path.join(HERE, 'kit.py'), 'look', '--jobs', path, '--out', out]).returncode:
            return json.load(open(out, encoding='utf-8'))
    UNSEEN.extend(os.path.basename(j['image']) for j in jobs)   # A film nobody checked is better than none, as long as that is said.
    return [{} for _ in jobs]


def gone(fact, now, still):
    """Whether a fact that the still picture showed is gone in a moment of its clip. now, still: how sure the judge is of it in each. A question
    the judge could not answer firmly about the still says nothing about the movement, and a new take costs over three minutes."""
    if fact == SAME:
        return now < .9
    if '?' in fact:
        return still >= .8 and now < .35
    return now < .5


def moved(told, clips, which, folder, still):
    """What is no longer right in the middle and at the end of each clip, and whether things stayed the same from its first moment to its last.
    still: how sure the judge was of each fact in the picture that the clip began with."""
    jobs, whose = [], []
    for i in which:
        s, clip = told['shots'][i], clips[i]['out']
        for part, at in (('start', .05), ('middle', clips[i]['seconds'] / 2), ('end', clips[i]['seconds'] - .6)):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{at:.2f}', '-i', clip, '-frames:v', '1', '-vf', 'scale=1280:-2', f'{clip}.{part}.png'], check=True)
            if part != 'start':
                air = {} if re.search(FLYING, f"{s['see']} {s['move']} {told['style']}", re.I) else {'Are small scribbles, bubbles or doodles floating in the air?': 'no'}
                jobs.append(dict(image=f'{clip}.{part}.png', check={**air, **s['check']}, names=strangers(told.get('people', ''), s['see'])))
                whose.append(i)
        if not re.search(CHANGING, s['move'], re.I):
            both = f'{clip}.both.png'
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{clip}.start.png', '-i', f'{clip}.end.png', '-filter_complex', '[0]scale=768:-2[a];[1]scale=768:-2[b];[a][b]hstack', both], check=True)
            jobs.append(dict(image=both, check={SAME: 'no'}))
            whose.append(i)
    faults = {i: set() for i in which}
    for i, f in zip(whose, look(jobs, folder)):
        faults[i] |= {k for k, v in f.items() if gone(k, v, still.get(i, {}).get(k, 1.0))}
    return {i: sorted(f) for i, f in faults.items()}


def paint(told, folder, quick):
    """Paint the people, then every shot; look, and paint again what is wrong."""
    shots, tries = told['shots'], 2 if quick else 4   # Quick: one picture and one correction. The same file in full looks further.
    make('paint', [sheet(told, folder)], folder)
    memory = os.path.join(folder, 'seen.json')
    seen = json.load(open(memory, encoding='utf-8')) if os.path.exists(memory) else {}
    chosen = {i: os.path.join(os.path.dirname(folder), s['picture']) for i, s in enumerate(shots) if s.get('picture')}
    wrong, found, open_ = {}, {i: [] for i in range(len(shots))}, [i for i, s in enumerate(shots) if not s.get('picture')]
    for n in range(tries):
        fresh, now = plan(told, folder, quick, [n // 2] * len(shots))[0], {}
        for i in open_:   # Every second try mends the one before; if that is a copy of another shot, only a new picture helps.
            old = found[i][-1] if found[i] else None
            faults = [k for k, v in old[1].items() if v < .5] if old else []
            now[i] = fresh[i]
            if n % 2 and OWN not in faults:
                now[i] = mend(old[0], shots[i]['check'], faults, os.path.join(folder, f"shot{i + 1}-{key(old[0]['out'], faults)}.png"), old[0]['seed'])
            elif n % 2:
                now[i] = plan(told, folder, quick, [10 + n] * len(shots))[0][i]
        make('paint', list(now.values()), folder)
        new = [i for i in open_ if shots[i].get('check') and key(now[i]['out'], shots[i]['check']) not in seen]
        for i, f in zip(new, look([dict(image=now[i]['out'], check=shots[i]['check'], names=strangers(told.get('people', ''), shots[i]['see'])) for i in new], folder)):
            seen[key(now[i]['out'], shots[i]['check'])] = f
        json.dump({k: v for k, v in seen.items() if v}, open(memory, 'w', encoding='utf-8'))
        for i in open_:
            same = max([alike(now[i]['out'], (now.get(k) or {'out': chosen.get(k)})['out']) for k in range(i)], default=0)
            found[i].append((now[i], {**(seen[key(now[i]['out'], shots[i]['check'])] if shots[i].get('check') else {}), OWN: 1.0 if same < .9 else 0.0}))
            chosen[i] = now[i]['out']
        open_ = [i for i in open_ if min(found[i][-1][1].values()) < .5]
        if not open_:
            break
    for i in open_:   # Nothing passed: keep the try with the fewest mistakes, and say so.
        picture, facts = max(found[i], key=lambda f: sum(v >= .5 for v in f[1].values()) + sum(f[1].values()) / 100)
        chosen[i] = picture['out']
        wrong[i] = [k for k, v in facts.items() if v < .5]
    still = {i: next((facts for picture, facts in reversed(tries_) if picture['out'] == chosen[i]), {}) for i, tries_ in found.items() if tries_}
    return chosen, wrong, still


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
    if not names:
        print(__doc__)  # Asking for the form is no mistake.
        return 0
    if not os.path.exists(names[0]):
        print(f'{names[0]} is not here. Write it first; kit.py story without a file prints the form.')
        return 2
    import numpy as np
    import edit
    import sound
    path, quick, t0 = os.path.abspath(names[0]), '--quick' in argv, time.time()
    told = json.load(open(path, encoding='utf-8'))
    lost = [f'shot {i}: there is no picture {s["picture"]}' for i, s in enumerate(told.get('shots') or [], 1) if s.get('picture') and not os.path.exists(os.path.join(os.path.dirname(path), s['picture']))]
    lost += [k for k in ('style', 'shots') if not told.get(k)] + [f'shot {i}: {k}' for i, s in enumerate(told.get('shots') or [], 1) for k in ('see', 'move') if not s.get(k)]
    if lost:
        print('story: these are missing:', ', '.join(lost))
        return 2
    for s in told['shots']:
        s['check'] = {**(s.get('check') or {}), **parts(told, s)}
    name = os.path.splitext(path)[0]
    folder = name + '-parts'
    os.makedirs(folder, exist_ok=True)
    asked, warned = os.path.join(folder, 'asked.json'), os.path.join(folder, 'warned.json')
    tools = {i: t for i, s in enumerate(told['shots'], 1) if not s.get('picture') and (t := melting(s['see']))}
    if tools and not os.path.exists(warned):   # Said before anything is painted, and once.
        json.dump(tools, open(warned, 'w', encoding='utf-8'))
        for i, (a, b) in tools.items():
            print(f'story: shot {i} has a {a} and a {b}. Said like this the painter melts them into one tool. If somebody uses both, give each hand its own sentence in "see", with room between: "The right hand '
                  f'holds one {a} raised high beside the head, about to strike. The left hand holds one {b} upright, its tip on the work." Say in "move" that the {a} comes down on the {b}.')
        print(f'story: nothing is painted yet. Change {path} and run the same command again; it goes on in any case.')
        return 3
    chosen, wrong, still = paint(told, folder, quick)
    if wrong and not os.path.exists(asked):   # Other words cost a minute now, and five after filming. Once is enough: some pictures never come right.
        json.dump(sorted(wrong), open(asked, 'w', encoding='utf-8'))
        for i, k in sorted(wrong.items()):
            print(f"story: shot {i + 1} is not right in any picture, so nothing is filmed yet: {', '.join(k)}. The best one is {chosen[i]}")
        print(f'story: look at it. If the check is at fault, take the check out; if the picture is, make "see" simpler, in {path}. Then run the same command again: it films in any case, and what is right is not painted again. '
              'Do this once. Do not stop it while it films, and do not paint by hand: what the painter cannot show now, it will not show in ten tries. Say at the end what differs from the wish.')
        return 3
    seeds = [0] * len(told['shots'])
    pictures, clips, sounds, music = plan(told, folder, quick, seeds, None, chosen)
    make('hear', sounds, folder)
    make('score', [music], folder)
    takes, later = {}, {}
    ends = list(range(len(told['shots'])))
    for n in range(3):   # Movement may add or lose things: look at the middle and the end, and do a wrong one again.
        clips = plan(told, folder, quick, seeds, takes, chosen)[1]
        make('animate', clips, folder)
        faults = {i: [k for k in f if k not in wrong.get(i, ())] for i, f in moved(told, clips, ends, folder, still).items()}   # What the picture had wrong already, no other movement mends.
        for i in ends:
            if i not in later or len(faults[i]) < len(later[i][1]):
                later[i] = (takes.get(i, 0), faults[i])
        # A question gets one more take: if that does not settle it, its wording is at fault. Things missing, doubled or melting get two.
        ends = [i for i in ends if any(n == 0 or k == SAME or '?' not in k for k in faults[i])]
        if not ends:
            break
        takes.update({i: n + 1 for i in ends})
    takes, later = {i: t for i, (t, _) in later.items()}, {i: f for i, (_, f) in later.items()}
    clips = plan(told, folder, quick, seeds, takes, chosen)[1]

    w, h = map(int, told.get('size', '1920x1080').lower().split('x'))
    film, at = edit.Film(w, h, 24), []
    for s, c in zip(told['shots'], clips):
        at.append(film.shot(c['out'], c['seconds'] - .5, into=s.get('into', 'dissolve') if at else 'cut'))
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
    out, wav = os.path.join(os.path.dirname(path), told['out']) if told.get('out') else name + ('-quick.mp4' if quick else '.mp4'), os.path.join(folder, 'mix.wav')
    mix.save(wav, fade=1.0)
    film.save(out, wav, grain=3, look=None, vignette=False, fade=.6)
    sheet = os.path.splitext(out)[0] + '-sheet.png'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', out, '-vf', f'fps={12 / film.at:.4f},scale=640:-2,tile=4x3', '-frames:v', '1', sheet], check=True)
    facts = edit.check(out)
    print(f"story: {out}, {facts['duration']} s, {w}x{h}, made in {(time.time() - t0) / 60:.0f} minutes. Problems: {', '.join(str(p) for p in facts['problems'] if not (str(p).startswith('loudness') and -24 < facts['loudness'] < -11)) or 'none found'}")
    for i, k in sorted(wrong.items()):
        print(f"story: shot {i + 1} never passed: {', '.join(k)}. Say it in other words, or make the picture simpler.")
    for i, k in sorted(later.items()):
        if k:
            print(f"story: shot {i + 1} is right at first, but not after it moved, also when filmed again: {', '.join('something changed its shape, vanished or appeared' if x == SAME else x for x in k)}. Ask for less movement.")
    if UNSEEN:
        print(f'story: not checked, the graphics card had no room: {", ".join(UNSEEN)}. Look at these yourself. Close no programs of the person for it.')
    elif any(s.get('check') for s in told['shots']):
        print('story: already checked, so not needed again: every count and question, in the picture, in the middle and at the end of each clip, and that things keep their shape while they move.')
    if any(sounds) or music:
        x = np.asarray(sound.load(wav, mono=False), float)
        print(f"story: the sound is balanced and ready: places at -21 dB, music under them at -27 dB, loudest point {20 * np.log10(max(1e-6, float(np.abs(x).max()))):.0f} dB.")
    print(f'story: only this is left: look once at {sheet}: faces, hands, one of each thing. If a shot is wrong, change its words or "seed" in {path} and run the same command: only that shot is made again. If it is right, the film is finished; hand over {out}. More than one more round is only for who asks for it.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
