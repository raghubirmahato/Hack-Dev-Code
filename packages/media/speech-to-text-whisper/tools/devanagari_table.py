"""Build src/devanagari-table.ts: which letter triples speak for Nepali and which for Hindi.

    python tools/devanagari_table.py hi_in.train.tsv ne_np.train.tsv

The two files are the training transcripts of Google FLEURS (CC BY 4.0,
https://huggingface.co/datasets/google/fleurs, data/<language>/train.tsv). Each triple gets the logarithm of how much
more often it occurs in Nepali than in Hindi; the 1,500 that matter most are kept, four bytes each.
"""
import base64
import collections
import math
import os
import re
import sys
import unicodedata

KEEP, UNIT = 1500, 20


def clean(text):
    return ' ' + re.sub(r'\s+', ' ', re.sub('[^\u0900-\u0963\u0966-\u097f ]', ' ', unicodedata.normalize('NFC', text))).strip() + ' '


def triples(path):
    sentences = sorted({row.split('\t')[2] for row in open(path, encoding='utf-8').read().split('\n') if row})
    return collections.Counter(s[i:i + 3] for s in map(clean, sentences) for i in range(len(s) - 2))


hindi, nepali = map(triples, sys.argv[1:3])
h, n = sum(hindi.values()), sum(nepali.values())
weight = {t: math.log((nepali[t] + .5) / n) - math.log((hindi[t] + .5) / h) for t in {*hindi, *nepali}}
kept = sorted(sorted(weight, key=lambda t: (-abs(weight[t]) * (hindi[t] + nepali[t]) ** .5, t))[:KEEP])
data = b''.join(bytes([0 if c == ' ' else ord(c) - 0x900 for c in t] + [max(-120, min(120, round(weight[t] * UNIT))) + 128]) for t in kept)
text = base64.b64encode(data).decode()
lines = '\n'.join(f"  '{text[i:i + 116]}'," for i in range(0, len(text), 116))
out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'devanagari-table.ts')
open(out, 'w', encoding='utf-8', newline='\n').write(f"""/**
 * Letter triples that tell Nepali from Hindi, built by tools/devanagari_table.py from the training transcripts of
 * Google FLEURS (CC BY 4.0). Four bytes each: three letters as offsets from U+0900 (0 is a space), then the weight
 * times {UNIT} plus 128; more than 128 speaks for Nepali.
 */
export const DEVANAGARI_TABLE = [
{lines}
].join('')

/** What one unit of a stored weight stands for. */
export const DEVANAGARI_WEIGHT_UNIT = 1 / {UNIT}
""")
print(len(kept), 'triples,', len(text), 'characters')
