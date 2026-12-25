"""Finished Office files from short scripts: slides, workbooks and letters that look designed, and are checked when saved.

    import sys; sys.path.insert(0, r'KIT')
    from office_kit import Deck, Book, Doc

SLIDES, 13.33 x 7.5 inches; x, y, w, h in inches from the top left.
    d = Deck('slides.pptx', theme='sky')                  # themes: sky, paper, night, leaf, clay, plain
    s = d.title('How rainbows form', 'Light and water', notes='Say hello ...')
    s = d.slide('Sunlight is many colours', notes='...')  # a title and an empty page, body from y 1.5 to 7
    s = d.bullets('What you need', ['Sun behind you', 'Rain in front'], notes='...')
    s.text(1, 2, 5, 1, 'White light', size=24, color='accent', bold=True, align='center')
    s.shape('ellipse', 1, 2, 3, 3, fill='FFD54A', line=None, text='Sun')   # rect, round, ellipse, triangle, drop, cloud, star, heart, arrow, chevron, hexagon
    s.line(1, 2, 5, 3, color='E53935', width=4, arrow=True)
    s.poly([(1, 1), (3, 1), (2, 3)], fill='sky')          # any outline; points in inches
    s.arc(6.6, 6.5, 3.0, 3.4, 180, 360, fill='E53935')    # a band around a centre: inner and outer radius, angles clockwise from the right
    s.rainbow(6.6, 6.8, 4.5)                              # seven bands around a centre, outer radius
    s.image('photo.jpg', 7, 2, 5, 4)                      # never stretched
    s.table([['City', 'Units'], ['Pokhara', 12]], 1, 2, 6)
    s.chart('bar', ['Jan', 'Feb'], {'Tea': [3, 5]}, 1, 2, 7, 4)            # bar, column, line, pie
    d.save()                                              # prints what is wrong: text that does not fit or is covered, things off the page, missing notes

WORKBOOKS
    b = Book('report.xlsx')
    data = b.data('Data', ['date', 'city', 'revenue'], rows)               # a clean table for formulas to read
    p = b.pivot('Report', 'Revenue by month', data, 'date:month', 'city', 'revenue', money='"Rs" #,##0')   # SUMIFS formulas with totals
    p = b.table('Costs', 'Costs', ['Item', 'Rs'], rows, total=True)        # a formatted table, with a SUM row when total is set
    b.chart(p, 'column', 'Revenue per month')             # below its table and just as wide: column, bar, line, pie
    b.note(p, 'Line 79 was left out: units are missing.')
    b.save()                                              # prints what every total must be; then document_recalculate, so that viewers show the results

LETTERS AND REPORTS (Latin, Devanagari and other scripts get a font that has them)
    t = Doc('letter.docx', lang='ne')                     # A4
    t.letter(sender=['Name', 'Street'], to=['Name', 'Street'], place_date='...', subject='...', greeting='...',
             body=['paragraph', 'paragraph'], closing='...', name='...')
    t.heading('Findings'); t.text('A paragraph with **bold** words.'); t.bullets(['a', 'b']); t.table([['A', 'B'], [1, 2]]); t.image('p.png', 14)
    t.chart('column', ['Jan', 'Feb'], {'Tea': [3, 5]}, 15, 6.5)   # bar, column, line, pie; width and height in cm
    t.save()                                              # then document_convert for a PDF

CHANGE OR TRANSLATE A .docx OR .pptx AND KEEP ITS LOOK
    from office_kit import pieces, rewrite
    pieces('a.docx')                                      # prints every piece of text with its number; a piece has one look (bold, colour, size)
    rewrite('a.docx', 'b.docx', {3: 'new text', 7: '...'}, lang='ne')   # everything else stays; fonts for other scripts and the spelling language are set. lang only for a translation

NEPALI CALENDAR, 2060 to 2086
    from office_kit import nepali, english
    nepali('2026-12-25'); english(2083, 9, 10)            # (2083, 9, 10, 'in words'), today without a date; datetime.date(2026, 12, 25)
    b.calendar(2083)       # a sheet to look dates up
    b.ledger('Shop', income=['Sales'], costs=['Goods', 'Rent'], lang='ne')   # a daily account book, or 'en'

HOW SURE IS IT (df is a pandas table; well under a second, so write no random tests of your own)
    from office_kit import sure
    r = sure(df, 'product', 'revenue')                    # prints and returns one line per product: count, total, share and average, each with its 95 % range,
                                                          # and says whether the products differ or whether chance alone would do that

Every object is plain python-pptx, openpyxl or python-docx underneath: s.page, b.wb, t.doc. Then look at the result once with document_render.
"""
import datetime
import os
import re

THEMES = {   # page, ink, soft ink, accent, second, panel
    'sky': ('EAF6FF', '12324A', '4F6B80', '1E88E5', 'FFB300', 'FFFFFF'),
    'paper': ('FBF7EF', '2B2622', '6F665E', 'B5532A', '2F6F6B', 'FFFFFF'),
    'night': ('111A2E', 'F4F7FF', 'A9B6D3', '7CC4FF', 'FFC857', '1C2947'),
    'leaf': ('F2F8EE', '1F3A22', '5B7360', '3E8E41', 'E0912F', 'FFFFFF'),
    'clay': ('F7EEE8', '3A2720', '7D665B', 'A8452C', '3B6E8F', 'FFFFFF'),
    'plain': ('FFFFFF', '1B1F24', '5F6872', '2459C4', 'D9822B', 'F3F5F8'),
}
RAINBOW = ('E53935', 'FB8C00', 'FDD835', '43A047', '1E88E5', '3949AB', '8E24AA')
SCRIPTS = ((0x0900, 0x097F, 'Nirmala UI'), (0x0980, 0x0DFF, 'Nirmala UI'), (0x0600, 0x06FF, 'Segoe UI'), (0x0E00, 0x0E7F, 'Leelawadee UI'),
           (0x3040, 0x30FF, 'Yu Gothic'), (0xAC00, 0xD7AF, 'Malgun Gothic'), (0x4E00, 0x9FFF, 'Microsoft YaHei'))
FILES = {'Segoe UI': ('segoeui.ttf', 'segoeuib.ttf'), 'Nirmala UI': ('Nirmala.ttc', 'Nirmala.ttc'), 'Calibri': ('calibri.ttf', 'calibrib.ttf')}


def font_for(text, base='Segoe UI'):
    """A font that has the letters of a text; the base font for Latin."""
    for c in str(text):
        for a, b, name in SCRIPTS:
            if a <= ord(c) <= b:
                return name
    return base


def _ruler(text, size, bold):
    """A function that tells how many inches wide a piece of this text is."""
    from PIL import ImageFont
    name = FILES.get(font_for(text), FILES['Segoe UI'])[1 if bold else 0]
    font = None
    for path in (os.path.join(os.environ.get('WINDIR', 'C:/Windows'), 'Fonts', name), '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Helvetica.ttc'):
        try:
            font = ImageFont.truetype(path, 100)
            break
        except OSError:
            continue
    return (lambda t: font.getlength(t) / 100 * size / 72) if font else (lambda t: len(t) * size * .52 / 72)


def _measure(text, size, bold, width):
    """How many inches high a text gets when wrapped to a width."""
    wide = _ruler(text, size, bold)
    lines, longest = 0, 0
    for part in str(text).split('\n'):
        now = 0
        lines += 1
        for word in part.split(' '):
            w = wide(word + ' ')
            longest = max(longest, wide(word))
            if now and now + w - wide(' ') > width:
                lines, now = lines + 1, 0
            now += w
    return lines * size * 1.22 / 72, longest


class Page:
    """One slide. Lengths are inches."""

    def __init__(self, deck, page, title=None):
        self.deck, self.page, self.name, self.parts, self.words = deck, page, title or 'slide', [], []

    def _rgb(self, color):
        from pptx.dml.color import RGBColor
        names = dict(zip(('page', 'ink', 'soft', 'accent', 'second', 'panel'), self.deck.theme), white='FFFFFF', black='000000', sky='BFE3FF')
        return RGBColor.from_string(names.get(color, color).lstrip('#').upper())

    def _paint(self, shape, fill, line, width):
        from pptx.util import Pt
        if fill is None:
            shape.fill.background()
        else:
            shape.fill.solid()
            shape.fill.fore_color.rgb = self._rgb(fill)
        if line is None:
            shape.line.fill.background()
        else:
            shape.line.color.rgb = self._rgb(line)
            shape.line.width = Pt(width)
        shape.shadow.inherit = False

    def _say(self, frame, text, size, color, bold, align, w, h, valign='middle'):
        from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
        from pptx.util import Inches, Pt
        frame.word_wrap = True
        frame.margin_left = frame.margin_right = Inches(.08)
        frame.margin_top = frame.margin_bottom = Inches(.04)
        frame.vertical_anchor = dict(top=MSO_ANCHOR.TOP, middle=MSO_ANCHOR.MIDDLE, bottom=MSO_ANCHOR.BOTTOM)[valign]
        asked = size
        while size > 11:   # Smaller letters before letters that run out of their box.
            high, longest = _measure(text, size, bold, w - .16)
            if high <= h - .06 and longest <= w - .14:
                break
            size -= 1
        high, longest = _measure(text, size, bold, w - .16)
        if high > h + .02 or longest > w - .1:
            self.deck.faults.append(f'{self.name}: "{str(text)[:40]}" does not fit {w:.1f} x {h:.1f} inches; make the box larger or say less')
        elif size < min(asked, 14):
            self.deck.faults.append(f'{self.name}: "{str(text)[:40]}" had to shrink from {asked} to {size} points; give it more room')
        for i, line in enumerate(str(text).split('\n')):
            p = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
            p.alignment = dict(left=PP_ALIGN.LEFT, center=PP_ALIGN.CENTER, right=PP_ALIGN.RIGHT)[align]
            run = p.add_run()
            run.text = line
            run.font.size, run.font.bold, run.font.name = Pt(size), bold, font_for(line)
            run.font.color.rgb = self._rgb(color)

    def _keep(self, x, y, w, h, what):
        if x < -.02 or y < -.02 or x + w > 13.35 or y + h > 7.52:
            self.deck.faults.append(f'{self.name}: {what} runs off the page ({x:.1f}, {y:.1f}, {w:.1f} x {h:.1f})')

    def _wrote(self, x, y, w, h, text, size, bold, align, valign):
        """Remember where words stand, so that nothing drawn later hides them."""
        high, wide = min(h, _measure(text, size, bold, w - .16)[0]), min(w, .16 + max(map(_ruler(text, size, bold), str(text).split('\n'))))
        x += dict(left=0, center=(w - wide) / 2, right=w - wide)[align]
        self.words.append((x, y + dict(top=0, middle=(h - high) / 2, bottom=h - high)[valign], wide, high, str(text)))

    def _cover(self, outline, what):
        """Report words that a new filled outline hides."""
        def inside(px, py):
            hit = False
            for (ax, ay), (bx, by) in zip(outline, outline[1:] + outline[:1]):
                if (ay > py) != (by > py) and px < (bx - ax) * (py - ay) / (by - ay) + ax:
                    hit = not hit
            return hit
        for x, y, w, h, text in self.words:
            seen = [inside(x + w * (i + .5) / 24, y + h * (j + .5) / 3) for i in range(24) for j in range(3)]
            if sum(seen) > len(seen) * .1:
                self.deck.faults.append(f'{self.name}: {what} covers the text "{text[:30]}"; move one of them, or draw the words last')

    def text(self, x, y, w, h, text, size=20, color='ink', bold=False, align='left', valign='top'):
        """Words in a box; they shrink a little when they do not fit."""
        from pptx.util import Inches
        self._keep(x, y, w, h, f'the text "{str(text)[:30]}"')
        for a, b, c, d, other in self.parts:
            if x < a + c - .05 and a < x + w - .05 and y < b + d - .05 and b < y + h - .05:
                self.deck.faults.append(f'{self.name}: the texts "{other[:30]}" and "{str(text)[:30]}" lie over each other')
        self.parts.append((x, y, w, h, str(text)))
        self._wrote(x, y, w, h, text, size, bold, align, valign)
        box = self.page.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        self._say(box.text_frame, text, size, color, bold, align, w, h, valign)
        return box

    def shape(self, kind, x, y, w, h, fill='accent', line=None, text=None, size=18, color='white', bold=False, turn=0, width=1.5):
        """A drawn shape, with words in it if asked."""
        from pptx.enum.shapes import MSO_SHAPE as M
        from pptx.util import Inches
        kinds = dict(rect=M.RECTANGLE, round=M.ROUNDED_RECTANGLE, ellipse=M.OVAL, circle=M.OVAL, triangle=M.ISOSCELES_TRIANGLE, drop=None, cloud=M.CLOUD, star=M.STAR_5_POINT,
                     heart=M.HEART, arrow=M.RIGHT_ARROW, chevron=M.CHEVRON, hexagon=M.HEXAGON, sun=M.SUN, moon=M.MOON, diamond=M.DIAMOND)
        if kind not in kinds:
            raise ValueError(f'no shape "{kind}"; there are {", ".join(kinds)}, and poly() for any outline')
        if not turn:
            self._keep(x, y, w, h, f'the {kind}')
        if kind == 'drop':   # PowerPoint's own drop points sideways and swells when it is not square.
            from math import cos, pi, sin
            bow = [(sin(t) * sin(t / 2) ** 1.3, (1 - cos(t)) / 2) for t in (2 * pi * i / 72 for i in range(72))]
            most = max(a for a, _ in bow)
            s = self.poly([(x + w / 2 + a / most * w / 2, y + b * h) for a, b in bow], fill, line, width, bleed=True, check=not turn)
        else:
            if fill is not None and not turn:
                cut = .15 if kind in ('ellipse', 'circle', 'cloud', 'star', 'heart', 'sun', 'moon', 'diamond', 'triangle') else 0
                self._cover([(x + w * cut, y + h * cut), (x + w * (1 - cut), y + h * cut), (x + w * (1 - cut), y + h * (1 - cut)), (x + w * cut, y + h * (1 - cut))], f'the {kind}')
            s = self.page.shapes.add_shape(kinds[kind], Inches(x), Inches(y), Inches(w), Inches(h))
            self._paint(s, fill, line, width)
        s.rotation = turn
        if text:
            self._say(s.text_frame, text, size, color, bold, 'center', w, h)
            self._wrote(x, y, w, h, text, size, bold, 'center', 'middle')
        return s

    def line(self, x1, y1, x2, y2, color='ink', width=3, arrow=False, dash=False):
        """A straight line, with an arrow head at its end if asked."""
        from pptx.enum.dml import MSO_LINE
        from pptx.enum.shapes import MSO_CONNECTOR
        from pptx.util import Inches, Pt
        c = self.page.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
        c.line.color.rgb, c.line.width = self._rgb(color), Pt(width)
        c.shadow.inherit = False
        if dash:
            c.line.dash_style = MSO_LINE.DASH
        if arrow:
            ln = c.line._get_or_add_ln()
            ln.append(ln.makeelement('{http://schemas.openxmlformats.org/drawingml/2006/main}tailEnd', {'type': 'triangle', 'w': 'med', 'len': 'med'}))
        return c

    def poly(self, points, fill='accent', line=None, width=1.5, bleed=False, check=True):
        """Any closed outline; bleed lets it run over the edge of the page on purpose."""
        from pptx.util import Inches
        points = [(float(x), float(y)) for x, y in points]
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        if not bleed:
            self._keep(min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys), 'the outline')
        if fill is not None and check:
            self._cover(points, 'an outline')
        b = self.page.shapes.build_freeform(Inches(points[0][0]), Inches(points[0][1]), scale=1.0)
        b.add_line_segments([(Inches(x), Inches(y)) for x, y in points[1:]], close=True)
        s = b.convert_to_shape()
        self._paint(s, fill, line, width)
        return s

    @staticmethod
    def _ring(cx, cy, inner, outer, start, end):
        from math import cos, radians, sin
        n = max(8, int(abs(end - start) / 3))
        ring = [radians(start + (end - start) * i / n) for i in range(n + 1)]
        return [(cx + outer * cos(a), cy + outer * sin(a)) for a in ring] + [(cx + inner * cos(a), cy + inner * sin(a)) for a in reversed(ring)]

    def arc(self, cx, cy, inner, outer, start, end, fill='accent', line=None, bleed=False, check=True):
        """A band around a centre; angles in degrees, clockwise from the right, so 180 to 360 is the upper half."""
        return self.poly(self._ring(cx, cy, inner, outer, start, end), fill, line, bleed=bleed, check=check)

    def rainbow(self, cx, cy, radius, band=None, start=180, end=360):
        """Seven bands, red outside, around a centre; it may run over the edge of the page."""
        band = band or radius * .075
        self._cover(self._ring(cx, cy, radius - band * len(RAINBOW), radius, start, end), 'the rainbow')
        for i, color in enumerate(RAINBOW):
            self.arc(cx, cy, radius - band * (i + 1), radius - band * i, start, end, color, bleed=True, check=False)

    def image(self, path, x, y, w, h):
        """A picture inside a frame, whole and never stretched."""
        from PIL import Image
        from pptx.util import Inches
        with Image.open(path) as im:
            a = im.width / im.height
        ww, hh = (w, w / a) if w / a <= h else (h * a, h)
        self._keep(x, y, w, h, 'the picture')
        self._cover([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], 'the picture')
        return self.page.shapes.add_picture(path, Inches(x + (w - ww) / 2), Inches(y + (h - hh) / 2), Inches(ww), Inches(hh))

    def table(self, rows, x, y, w, size=16, row=.45):
        """A table with a coloured first row."""
        from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
        from pptx.util import Inches, Pt
        n, m = len(rows), max(map(len, rows))
        self._keep(x, y, w, row * n, 'the table')
        self._cover([(x, y), (x + w, y), (x + w, y + row * n), (x, y + row * n)], 'the table')
        t = self.page.shapes.add_table(n, m, Inches(x), Inches(y), Inches(w), Inches(row * n)).table
        for i, line in enumerate(rows):
            for j in range(m):
                value, cell = line[j] if j < len(line) else '', t.cell(i, j)
                cell.fill.solid()
                cell.fill.fore_color.rgb = self._rgb('accent' if i == 0 else 'panel')
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                p = cell.text_frame.paragraphs[0]
                p.alignment = PP_ALIGN.RIGHT if isinstance(value, (int, float)) and i else PP_ALIGN.LEFT
                r = p.add_run()
                r.text = f'{value:,}' if isinstance(value, (int, float)) else str(value)
                r.font.size, r.font.bold, r.font.name = Pt(size), i == 0, font_for(value)
                r.font.color.rgb = self._rgb('white' if i == 0 else 'ink')
        return t

    def chart(self, kind, names, series, x, y, w, h, legend=None):
        """A chart that can be edited in PowerPoint."""
        from pptx.chart.data import CategoryChartData
        from pptx.enum.chart import XL_CHART_TYPE as T, XL_LEGEND_POSITION
        from pptx.util import Inches, Pt
        self._keep(x, y, w, h, 'the chart')
        self._cover([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], 'the chart')
        data = CategoryChartData()
        data.categories = names
        for k, v in series.items():
            data.add_series(k, v)
        kinds = dict(bar=T.BAR_CLUSTERED, column=T.COLUMN_CLUSTERED, line=T.LINE_MARKERS, pie=T.PIE)
        c = self.page.shapes.add_chart(kinds[kind], Inches(x), Inches(y), Inches(w), Inches(h), data).chart
        c.font.size, c.font.name = Pt(14), 'Segoe UI'
        c.font.color.rgb = self._rgb('ink')
        c.has_title = False
        c.has_legend = (len(series) > 1 or kind == 'pie') if legend is None else legend
        if c.has_legend:
            c.legend.position, c.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
        colors = ('accent', 'second', '3E8E41', 'A8452C', '6D5BD0', '00838F')
        if kind == 'pie':
            for i in range(len(names)):
                f = c.plots[0].series[0].points[i].format.fill
                f.solid()
                f.fore_color.rgb = self._rgb(colors[i % 6])
        else:
            for i, s in enumerate(c.plots[0].series):
                if kind == 'line':
                    s.format.line.color.rgb, s.smooth = self._rgb(colors[i % 6]), False
                else:
                    s.format.fill.solid()
                    s.format.fill.fore_color.rgb = self._rgb(colors[i % 6])
            from pptx.dml.color import RGBColor
            ink, page = self._rgb('ink'), self._rgb('page')
            c.value_axis.major_gridlines.format.line.color.rgb = RGBColor(*(round(p + (i - p) * .18) for i, p in zip(ink, page)))
            c.value_axis.major_gridlines.format.line.width = Pt(.5)
            if kind != 'line' and min((v for vs in series.values() for v in vs if v is not None), default=0) >= 0:
                c.value_axis.minimum_scale = 0   # Bars that do not start at zero lie.
            if kind == 'bar':   # The first name on top, the scale still below.
                from pptx.oxml.ns import qn
                c.category_axis.reverse_order = True
                c.value_axis._element.find(qn('c:crosses')).set('val', 'max')
        space = c._chartSpace   # No frame around it.
        from lxml import etree
        ns = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main', 'c': 'http://schemas.openxmlformats.org/drawingml/2006/chart'}
        plain = etree.fromstring('<c:spPr xmlns:c="{c}" xmlns:a="{a}"><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>'.format(**ns))
        space.find('c:chart', ns).addnext(plain)
        return c

    def notes(self, text):
        self.page.notes_slide.notes_text_frame.text = text


# Month lengths less 29, one line a year from 2060. Two of three public tables agree on 2062, all three on the others.
_YEARS = ("223321101011 232321110012 132322010102 223222101011 223321101011 232321110012 222322011002 223222101011 223321101011 "
          "232321110012 222322011011 223222101011 232321101011 232321110012 222322101011 223222101011 232321110011 232321110102 "
          "222322101011 223222101011 232321110011 232321110102 223222101011 223222101011 223221110111 232312110111 132321110111 ").split()
_MONTHS = "\u092c\u0948\u0936\u093e\u0916 \u091c\u0947\u0920 \u0905\u0938\u093e\u0930 \u0938\u093e\u0909\u0928 \u092d\u0926\u094c \u0905\u0938\u094b\u091c \u0915\u093e\u0924\u094d\u0924\u093f\u0915 \u092e\u0902\u0938\u093f\u0930 \u092a\u0941\u0937 \u092e\u093e\u0918 \u092b\u093e\u0917\u0941\u0928 \u091a\u0948\u0924".split()
_DAYS = "\u0938\u094b\u092e\u092c\u093e\u0930 \u092e\u0919\u094d\u0917\u0932\u092c\u093e\u0930 \u092c\u0941\u0927\u092c\u093e\u0930 \u092c\u093f\u0939\u0940\u092c\u093e\u0930 \u0936\u0941\u0915\u094d\u0930\u092c\u093e\u0930 \u0936\u0928\u093f\u092c\u093e\u0930 \u0906\u0907\u0924\u092c\u093e\u0930".split()

_WORDS = {
    'ne': dict(daily='\u0926\u0948\u0928\u093f\u0915 \u0939\u093f\u0938\u093e\u092c', months='\u092e\u0939\u093f\u0928\u093e\u0915\u094b \u0938\u093e\u0930\u093e\u0902\u0936', date='\u092e\u093f\u0924\u093f', weekday='\u092c\u093e\u0930', cost='\u091c\u092e\u094d\u092e\u093e \u0916\u0930\u094d\u091a', profit='\u0928\u093e\u092b\u093e', note='\u0915\u0948\u092b\u093f\u092f\u0924', month='\u092e\u0939\u093f\u0928\u093e', income='\u092c\u093f\u0915\u094d\u0930\u0940', total='\u091c\u092e\u094d\u092e\u093e', year='\u092f\u094b \u0935\u0930\u094d\u0937', hint='\u092a\u0939\u0947\u0901\u0932\u094b \u0915\u094b\u0920\u093e\u092e\u093e \u092e\u093e\u0924\u094d\u0930 \u0932\u0947\u0916\u094d\u0928\u0941\u0939\u094b\u0938\u094d\u0964 \u092c\u093e\u0901\u0915\u0940 \u0906\u092b\u0948\u0901 \u0939\u093f\u0938\u093e\u092c \u0939\u0941\u0928\u094d\u091b\u0964 \u0918\u093e\u091f\u093e \u0930\u093e\u0924\u094b\u092e\u093e \u0926\u0947\u0916\u093f\u0928\u094d\u091b\u0964', today='\u0906\u091c'),
    'en': dict(daily='Daily accounts', months='Months', date='Date', weekday='Day', cost='Costs', profit='Profit', note='Note', month='Month', income='Income', total='Total', year='This year', hint='Write in the yellow cells only. The rest adds itself up. A loss is shown in red.', today='Today'),
}


def nepali(day=None):
    """An English date in the Nepali calendar: (year, month, day, words)."""
    day = day or datetime.date.today()
    day = datetime.date.fromisoformat(day[:10]) if isinstance(day, str) else day.date() if isinstance(day, datetime.datetime) else day
    left = (day - datetime.date(2003, 4, 14)).days
    for y, year in enumerate(_YEARS, 2060) if left >= 0 else ():
        for m, n in enumerate(year, 1):
            if left < 29 + int(n):
                words = f'{y} {_MONTHS[m - 1]} {left + 1}'
                return y, m, left + 1, ''.join(chr(0x966 + int(c)) if c.isdigit() else c for c in words)
            left -= 29 + int(n)
    raise ValueError(f'{day} is outside the years 2060 to 2086 of the Nepali calendar')


def english(year, month, day):
    """A Nepali date in the English calendar."""
    if not 2060 <= year <= 2086 or not 1 <= month <= 12 or not 1 <= day <= 29 + int(_YEARS[year - 2060][month - 1]):
        raise ValueError(f'{year}-{month}-{day} is no day of the Nepali calendar between 2060 and 2086')
    gone = sum(29 + int(n) for y in _YEARS[:year - 2060] for n in y) + sum(29 + int(n) for n in _YEARS[year - 2060][:month - 1])
    return datetime.date(2003, 4, 14) + datetime.timedelta(gone + day - 1)


def _pieces(path):
    """The open file and its pieces: neighbouring text of one look, as lists of text elements."""
    from lxml import etree
    if str(path).lower().endswith('.pptx'):
        from pptx import Presentation
        file, w = Presentation(path), 'http://schemas.openxmlformats.org/drawingml/2006/main'
        parts = []
        for i, s in enumerate(file.slides, 1):
            parts.append((f'slide {i}', s._element))
            if s.has_notes_slide:
                parts.append((f'notes {i}', s.notes_slide._element))
    else:
        from docx import Document
        file, w = Document(path), 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        parts = [('text', file.element.body)]
        for rel in file.part.rels.values():
            for kind in ('header', 'footer', 'footnotes', 'endnotes'):
                if rel.reltype.endswith('/' + kind) and hasattr(rel.target_part, 'element'):
                    parts.append((kind, rel.target_part.element))
    t, r, props, p = (f'{{{w}}}{n}' for n in ('t', 'r', 'rPr', 'p'))
    found = []

    def look(run):
        el = run.find(props)
        if el is None:
            return b''
        el = etree.fromstring(etree.tostring(el))
        for k in ('lang', 'err', 'dirty'):   # Spelling marks are no look.
            el.attrib.pop(k, None)
        for x in el.findall(f'{{{w}}}lang'):
            el.remove(x)
        return etree.tostring(el) if len(el) or el.attrib else b''

    for where, root in parts:
        for par in root.iter(p):
            last, mark = None, None
            for run in par.iter(r):
                up = run.getparent()
                while up.tag != p:
                    up = up.getparent()
                if up is not par or any(a.tag.endswith('}Fallback') for a in run.iterancestors()):
                    continue
                texts = run.findall(t)
                only = all(c.tag in (t, props) for c in run)
                key = (run.getparent(), look(run))
                if texts and only and last is not None and mark == key:
                    last.extend(texts)
                else:
                    for x in texts:
                        last = [x]
                        found.append((where, last))
                    if not texts:
                        last = None
                mark = key if only else None
    return file, w, [(where, g) for where, g in found if ''.join(x.text or '' for x in g).strip()]


def pieces(path):
    """Print and return the text of a file, numbered for rewrite()."""
    out, before = {}, None
    for i, (where, group) in enumerate(_pieces(path)[2], 1):
        out[i] = ''.join(x.text or '' for x in group)
        if where != before:
            print(f'[{where}]')
        before = where
        print(f'{i}| {out[i]}')
    return out


def rewrite(path, out, new, lang=None):
    """Put new text into numbered pieces; the look, the pictures and all other text stay."""
    from lxml import etree
    file, w, found = _pieces(path)
    word = 'wordprocessingml' in w
    wrong = [k for k in new if not 1 <= int(k) <= len(found)]
    if wrong:
        raise ValueError(f'There is no piece {wrong}; the file has {len(found)}.')
    if lang and len(new) < len(found):
        left = [i for i in range(1, len(found) + 1) if i not in new and any(c.isalpha() for x in found[i - 1][1] for c in x.text or '')]
        if left:
            print('Still in the old language:', left)
    for k, text in new.items():
        group = found[int(k) - 1][1]
        old = ''.join(x.text or '' for x in group)
        if text.strip() == text:   # Spaces around a piece belong to the sentence.
            text = old[:len(old) - len(old.lstrip())] + text + old[len(old.rstrip()):]
        group[0].text = text
        if word:
            group[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
        for x in group[1:]:
            x.text = ''
        name = font_for(text, None)
        run = group[0].getparent()
        props = run.find(f'{{{w}}}rPr')
        if props is None and (name or lang):
            props = etree.SubElement(run, f'{{{w}}}rPr')
            run.insert(0, props)
        if word and (name or lang):
            _script(props, w, name, lang)
        elif not word and (name or lang):
            if lang:
                props.set('lang', _LANGS.get(lang, lang))
            if name:
                for tag in ('latin', 'ea', 'cs'):
                    for x in props.findall(f'{{{w}}}{tag}'):
                        props.remove(x)
                at = next((i for i, x in enumerate(props) if x.tag.split('}')[1] in ('sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst')), len(props))
                for i, tag in enumerate(('latin', 'ea', 'cs')):
                    props.insert(at + i, etree.Element(f'{{{w}}}{tag}', typeface=name))
    file.save(out)
    print(f'{out}: {len(new)} of {len(found)} pieces are new.')


_LANGS = {'en': 'en-GB', 'ne': 'ne-NP', 'hi': 'hi-IN'}
_ORDER = ('rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern '
          'position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath').split()


def _script(props, w, name, lang):
    """The font, size, weight and language of a piece of Word text in another script; Word keeps those apart from the Latin ones."""
    from lxml import etree

    def put(tag, **values):
        el = props.find(f'{{{w}}}{tag}')
        if el is None:
            el = etree.Element(f'{{{w}}}{tag}')
            rank = _ORDER.index(tag)
            at = next((i for i, x in enumerate(props) if x.tag.split('}')[1] in _ORDER and _ORDER.index(x.tag.split('}')[1]) > rank), len(props))
            props.insert(at, el)
        for k, v in values.items():
            el.set(f'{{{w}}}{k}', v)
        return el

    if name:
        fonts = put('rFonts', ascii=name, hAnsi=name, cs=name, eastAsia=name)
        for k in list(fonts.attrib):
            if 'Theme' in k or k.endswith('}cstheme'):
                del fonts.attrib[k]
        for plain, other in (('sz', 'szCs'), ('b', 'bCs'), ('i', 'iCs')):
            el = props.find(f'{{{w}}}{plain}')
            if el is not None:
                put(other, **{k.split('}')[1]: v for k, v in el.attrib.items()})
    if lang:
        put('lang', val=_LANGS.get(lang, lang), bidi=_LANGS.get(lang, lang))


def sure(df, by, value, tries=4000, seed=1):
    """How much of a difference between groups is more than chance: ranges from resampling, a verdict from shuffling."""
    import numpy as np
    import pandas as pd
    d = df[[by, value]].dropna()
    codes, names = pd.factorize(d[by], sort=True)
    v, k, n = d[value].to_numpy(float), len(names), len(d)
    if k < 2 or n < 5:
        print(f'{value} by {by}: {n} rows in {k} groups are too few to compare.')
        return None
    rng, count = np.random.default_rng(seed), np.bincount(codes, minlength=k)
    tries = max(200, min(tries, 40_000_000 // n))

    def spread(sums, counts):
        """Variation between the groups' averages."""
        return (counts * (sums / np.maximum(counts, 1) - v.mean()) ** 2).sum(-1)

    totals, counts, chance = np.empty((tries, k)), np.empty((tries, k)), np.empty(tries)
    for t in range(tries):
        i = rng.integers(0, n, n)
        totals[t], counts[t] = np.bincount(codes[i], v[i], k), np.bincount(codes[i], minlength=k)
        chance[t] = spread(np.bincount(codes, rng.permutation(v), k), count)
    total = np.bincount(codes, v, k)
    p = (1 + (chance >= spread(total, count) * (1 - 1e-9)).sum()) / (tries + 1)
    low, high = np.nanpercentile(totals / totals.sum(1, keepdims=True) * 100, [2.5, 97.5], axis=0)
    with np.errstate(invalid='ignore', divide='ignore'):
        alow, ahigh = np.nanpercentile(totals / counts, [2.5, 97.5], axis=0)
    out = pd.DataFrame({'count': count, 'total': total, 'share %': total / total.sum() * 100, 'share from': low, 'share to': high,
                        'average': total / count, 'average from': alow, 'average to': ahigh}, index=pd.Index(names, name=by))
    out = out.sort_values('total', ascending=False)
    says = ('clearly more than chance' if p < .01 else 'probably more than chance' if p < .05 else 'may well be chance')
    out.attrs.update(p=float(p), verdict=says)
    print(f'{value} by {by}, {n} rows, 95 % ranges\n{out.round(1).to_string()}\nDifferences between the averages: {says} (p = {p:.3f}).')
    return out


class Deck:
    """A slide deck in one look."""

    def __init__(self, path, theme='plain'):
        from pptx import Presentation
        from pptx.util import Inches
        self.path, self.theme, self.faults, self.pages = path, THEMES[theme], [], []
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(13.333), Inches(7.5)

    def _page(self, title, notes):
        page = Page(self, self.prs.slides.add_slide(self.prs.slide_layouts[5 if title else 6]), title and f'"{title[:30]}"')
        page.page.background.fill.solid()
        page.page.background.fill.fore_color.rgb = page._rgb('page')
        if notes:
            page.notes(notes)
        self.pages.append((page, bool(notes)))
        return page

    def _head(self, page, x, y, w, h, title, size, align='left', valign='middle'):
        """The slide's real title, so that outline view and screen readers know it."""
        from pptx.util import Inches
        t = page.page.shapes.title
        t.left, t.top, t.width, t.height = Inches(x), Inches(y), Inches(w), Inches(h)
        page._say(t.text_frame, title, size, 'ink', True, align, w, h, valign)
        page.parts.append((x, y, w, h, title))
        page._wrote(x, y, w, h, title, size, True, align, valign)

    def title(self, title, subtitle='', notes=None):
        """The opening slide."""
        page = self._page(title, notes)
        page.shape('rect', 0, 0, .35, 7.5, 'accent')
        self._head(page, 1, 2.1, 11.3, 1.7, title, 54, valign='bottom')
        if subtitle:
            page.text(1, 3.95, 11.3, .9, subtitle, 26, 'soft')
        return page

    def slide(self, title, notes=None):
        """A slide with a title and an empty page below it."""
        page = self._page(title, notes)
        self._head(page, .7, .4, 11.9, .85, title, 34)
        page.shape('rect', .78, 1.27, 1.1, .07, 'second')
        return page

    def bullets(self, title, points, notes=None, x=.7, w=11.9, size=26):
        """A slide with a few short points."""
        page = self.slide(title, notes)
        step = min(1.0, 5.2 / max(1, len(points)))
        for i, p in enumerate(points):
            page.shape('ellipse', x + .1, 1.8 + step * i + step / 2 - .09, .18, .18, 'accent')
            page.text(x + .5, 1.8 + step * i, w - .5, step, p, size, valign='middle')
        return page

    def save(self):
        """Write the file and say what still needs a look."""
        for i, (page, noted) in enumerate(self.pages, 1):
            if not noted:
                self.faults.append(f'slide {i} has no speaker notes')
        self.prs.save(self.path)
        print(f'{self.path}: {len(self.pages)} slides. ' + ('Nothing runs over its box or off the page.' if not self.faults else 'To mend:\n  ' + '\n  '.join(self.faults)))
        return self.faults


class Book:
    """A workbook whose numbers are formulas."""

    def __init__(self, path):
        from openpyxl import Workbook
        self.path, self.wb, self.spots, self.faults, self.checked, self.wide = path, Workbook(), {}, [], [], []
        self.wb.remove(self.wb.active)

    def sheet(self, name):
        if name not in self.wb.sheetnames:
            self.wb.create_sheet(name[:31])
            self.wb[name[:31]].sheet_view.showGridLines = False
        return self.wb[name[:31]]

    @staticmethod
    def _value(v):
        if isinstance(v, str):
            t = v.strip()
            if re.fullmatch(r'-?\d+', t) and not re.match(r'-?0\d', t):
                return int(t)
            if re.fullmatch(r'-?\d*\.\d+', t):
                return float(t)
            if re.fullmatch(r'\d{4}-\d\d-\d\d', t):
                return datetime.datetime.strptime(t, '%Y-%m-%d')
            return t if t else None
        return v

    @staticmethod
    def _number(ws, i, j):
        """The number in a cell, also of a plain sum or product of cells in its row, such as =D2*E2; None for anything else."""
        v = ws.cell(i, j).value
        if isinstance(v, str) and v.startswith('='):
            known = re.sub(r'\$?([A-Z]{1,2})\$?(\d+)', lambda m: repr(ws[m[1] + m[2]].value), v[1:])
            if not re.fullmatch(r'[\d.e+\-*/() ]+', known):
                return None
            try:
                v = eval(known, {'__builtins__': {}})   # Digits and arithmetic signs only.
            except (SyntaxError, ZeroDivisionError, TypeError):
                return None
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None

    def data(self, name, headers, rows):
        """Plain rows as an Excel table. Text that is a number or a date becomes one."""
        from openpyxl.utils import get_column_letter as L
        from openpyxl.worksheet.table import Table, TableStyleInfo
        ws = self.sheet(name)
        ws.append(list(headers))
        for r in rows:
            ws.append([self._value(v) for v in r])
        for j, h in enumerate(headers, 1):
            for c in ws[L(j)][1:]:
                if isinstance(c.value, (datetime.date, datetime.datetime)):
                    c.number_format = 'yyyy-mm-dd'
            ws.column_dimensions[L(j)].width = min(40, 3 + max(len(str(h)), *(len(str(c.value)[:10] if isinstance(c.value, datetime.datetime) else str(c.value)) for c in ws[L(j)][:400])))
        t = Table(displayName=re.sub(r'\W', '_', name), ref=f'A1:{L(len(headers))}{ws.max_row}')
        t.tableStyleInfo = TableStyleInfo(name='TableStyleLight9', showRowStripes=True)
        ws.add_table(t)
        ws.freeze_panes = 'A2'
        return dict(sheet=name, headers=list(headers), rows=ws.max_row)

    def calendar(self, year, name='Calendar'):
        """Every day of a Nepali year, for formulas to look up."""
        first, rows = english(year, 1, 1), []
        while True:
            try:
                y, m, d, words = nepali(first)
            except ValueError:
                break
            if y != year:
                break
            rows.append([first, words, y, m, d, _MONTHS[m - 1], _DAYS[first.weekday()]])
            first += datetime.timedelta(1)
        return self.data(name, ['date', 'nepali', 'year', 'month', 'day', 'month_name', 'weekday'], rows)

    def ledger(self, title, income, costs, year=None, lang='ne', rows=()):
        """An account book for every day of a year, with a summary of the months and a chart. income and costs: names of the columns to write in.
        year: 2083 is a Nepali year, 2027 an English one; without it, the present year of the language. rows: {date: [amounts]} already known."""
        from openpyxl.chart import BarChart, Reference
        from openpyxl.formatting.rule import FormulaRule
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
        from openpyxl.utils import get_column_letter as L
        from openpyxl.worksheet.datavalidation import DataValidation
        w = _WORDS.get(lang, _WORDS['en'])
        year = year or (nepali()[0] if lang == 'ne' else datetime.date.today().year)
        bs = year > 2050
        first = english(year, 1, 1) if bs else datetime.date(year, 1, 1)
        after = english(year + 1, 1, 1) if bs and year < 2086 else datetime.date(year + 1, 1, 1) if not bs else first + datetime.timedelta(365)
        days = [first + datetime.timedelta(i) for i in range((after - first).days)]
        months = _MONTHS if bs else [datetime.date(year, m, 1).strftime('%B') for m in range(1, 13)]
        face = font_for(title + w['daily'], 'Segoe UI')
        ink, soft = '1B1F24', '5F6872'
        line = Border(*[Side(style='thin', color='D5DAE1')] * 4)
        paint = lambda c: PatternFill('solid', fgColor=c)
        put = {}

        def cell(ws, at, value=None, size=11, bold=False, color=ink, fill=None, fmt=None, align=None, box=True):
            c = ws[at]
            c.value = value
            c.font = Font(name=face, size=size, bold=bold, color=color)
            c.alignment = Alignment(horizontal=align, vertical='center', wrap_text=False)
            if fill:
                c.fill = paint(fill)
            if fmt:
                c.number_format = fmt
            if box:
                c.border = line
            return c

        names, a, z = [*income, *costs], 4, 4 + len(income) + len(costs) - 1
        cost, gain, note = L(z + 1), L(z + 2), L(z + 3)
        inc, out = (L(a), L(a + len(income) - 1)), (L(a + len(income)), L(z))
        money, top, end = '#,##0;[Red]-#,##0;;@', 5, 4 + len(days)
        d = self.sheet(w['daily'])
        cell(d, 'A1', f'{title} \u2013 {w["daily"]} {"".join(chr(0x966 + int(c)) for c in str(year)) if lang == "ne" else year}', 18, True, box=False)
        cell(d, 'A2', w['hint'], 11, color=soft, box=False)
        heads = [w['date'], w['weekday'], 'AD' if bs else 'Date', *names, w['cost'], w['profit'], w['note']]
        for j, h in enumerate(heads, 1):
            sum_ = f'=SUM({L(j)}{top}:{L(j)}{end})' if a <= j <= z + 2 else w['total'] if j == 1 else None
            cell(d, f'{L(j)}3', sum_, 12, True, fill='E8EEF9', fmt='#,##0;[Red]-#,##0' if a <= j <= z + 2 else None)
            cell(d, f'{L(j)}4', h, 11, True, 'FFFFFF', '2E7D4F' if a <= j < a + len(income) else 'B5532A' if a <= j <= z + 1 else '2459C4', align='center')
        known = {nepali(k)[:3] if bs else str(k)[:10]: v for k, v in dict(rows).items()}
        for i, day in enumerate(days, top):
            y, m, n, words = nepali(day) if bs else (day.year, day.month, day.day, f'{day.day} {months[day.month - 1]}')
            cell(d, f'A{i}', words, bold=n == 1)
            cell(d, f'B{i}', _DAYS[day.weekday()] if lang == 'ne' else day.strftime('%A'), color=soft)
            cell(d, f'C{i}', day, color=soft, fmt='yyyy-mm-dd')
            have = known.get((y, m, n) if bs else str(day)) or []
            for j in range(a, z + 1):
                cell(d, f'{L(j)}{i}', have[j - a] if j - a < len(have) else None, fill='FFFBE6', fmt='#,##0')
            cell(d, f'{cost}{i}', f'=SUM({out[0]}{i}:{out[1]}{i})', fmt=money)
            cell(d, f'{gain}{i}', f'=SUM({inc[0]}{i}:{inc[1]}{i})-{cost}{i}', bold=True, fmt=money)
            cell(d, f'{note}{i}', fill='FFFBE6')
            put.setdefault(m, [i, i])[1] = i
        d.conditional_formatting.add(f'A{top}:C{end}', FormulaRule(formula=[f'$C{top}=TODAY()'], fill=paint('BFE3CB'), font=Font(bold=True)))
        only = DataValidation(type='decimal', operator='greaterThanOrEqual', formula1='0', allow_blank=True)
        only.error, only.errorTitle = '0 1 2 3 ...', w['total']
        only.add(f'{L(a)}{top}:{L(z)}{end}')
        d.add_data_validation(only)
        for j, h in enumerate(heads, 1):
            d.column_dimensions[L(j)].width = 18 if j == 1 else 13 if j <= 3 else 30 if j == len(heads) else max(12, len(h) + 4)
        d.row_dimensions[1].height, d.row_dimensions[4].height, d.freeze_panes = 32, 24, f'D{top}'
        d.print_title_rows = '4:4'
        if first <= datetime.date.today() < after:   # It opens on the row of today.
            row = top + (datetime.date.today() - first).days
            d.sheet_view.pane.topLeftCell = f'D{max(top, row - 4)}'
            for part in d.sheet_view.selection:
                part.activeCell = part.sqref = f'{L(a)}{row}'
        s = self.sheet(w['months'])
        cell(s, 'A1', f'{title} \u2013 {w["months"]}', 18, True, box=False)
        for j, h in enumerate([w['month'], w['income'], w['cost'], w['profit']], 1):
            cell(s, f'{L(j)}3', h, 11, True, 'FFFFFF', ('2459C4', '2E7D4F', 'B5532A', '2459C4')[j - 1], align='center')
            s.column_dimensions[L(j)].width = 18
        q = "'" + d.title.replace("'", "''") + "'!"
        for m in range(1, 13):
            lo, hi = put[m]
            cell(s, f'A{m + 3}', months[m - 1])
            cell(s, f'B{m + 3}', f'=SUM({q}{inc[0]}{lo}:{inc[1]}{hi})', fmt='#,##0')
            cell(s, f'C{m + 3}', f'=SUM({q}{cost}{lo}:{cost}{hi})', fmt='#,##0')
            cell(s, f'D{m + 3}', f'=B{m + 3}-C{m + 3}', bold=True, fmt='#,##0;[Red]-#,##0')
        cell(s, 'A16', w['year'], bold=True, fill='E8EEF9')
        for k in 'BCD':
            cell(s, f'{k}16', f'=SUM({k}4:{k}15)', bold=True, fill='E8EEF9', fmt='#,##0;[Red]-#,##0')
        c = BarChart()
        c.type, c.gapWidth, c.height, c.width, c.legend.position = 'col', 60, 9, 24, 'b'
        c.add_data(Reference(s, min_col=2, max_col=3, min_row=3, max_row=15), titles_from_data=True)
        c.set_categories(Reference(s, min_col=1, min_row=4, max_row=15))
        for series, color in zip(c.series, ('2E7D4F', 'B5532A')):
            series.graphicalProperties.solidFill = color
        c.x_axis.delete = c.y_axis.delete = False
        c.title = f'{w["income"]}, {w["cost"]}'
        c.y_axis.number_format = '#,##0'
        s.add_chart(c, 'F3')
        self.wide += [d.title, s.title]
        self.spots[d.title] = end
        self.checked.append(f'{d.title}: {len(days)} days, write in {L(a)}{top}:{L(z)}{end}; its months add up to row 16 of {s.title}')
        self.checked.append('Finished: frozen under the heads, scrolled to today (openpyxl reads that as other freeze panes; it is right), amounts checked, today marked, landscape, chart beside the months. '
                            'Do not restyle or rebuild it, and make no test copies: look at it once, recalculate, hand it over. Other columns: other names in income and costs')
        return dict(sheet=d.title, top=top, end=end)

    def _title(self, ws, title):
        from openpyxl.styles import Font
        at = 1 if ws.max_row == 1 and ws['A1'].value is None else max(ws.max_row, self.spots.get(ws.title, 0)) + 3
        ws.cell(at, 1, title).font = Font(name='Segoe UI', size=16, bold=True, color='1B1F24')
        return at + 2

    def _grid(self, ws, top, headers, n, money, total_row, total_col):
        """The look of a table that is already filled in."""
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
        from openpyxl.utils import get_column_letter as L
        m, thin = len(headers), Side(style='thin', color='D5DAE1')
        for i in range(top, top + n + 1 + total_row):
            for j in range(1, m + 1):
                c = ws.cell(i, j)
                head, last = i == top, (total_row and i == top + n + 1) or (total_col and j == m)
                c.font = Font(name='Segoe UI', size=11, bold=bool(head or last), color='FFFFFF' if head else '1B1F24')
                c.border = Border(bottom=thin, top=Side(style='medium', color='2459C4') if total_row and i == top + n + 1 else None)
                c.alignment = Alignment(horizontal='left' if j == 1 else 'right', vertical='center')
                if head:
                    c.fill = PatternFill('solid', start_color='2459C4')
                elif last:
                    c.fill = PatternFill('solid', start_color='EEF3FC')
                if not head and j > 1 and not isinstance(c.value, datetime.datetime):
                    c.number_format = money
        for j, h in enumerate(headers, 1):
            wide = max([len(str(h))] + [len(str(ws.cell(i, j).value)) for i in range(top + 1, top + n + 1) if not str(ws.cell(i, j).value).startswith('=')])
            ws.column_dimensions[L(j)].width = max(ws.column_dimensions[L(j)].width or 0, min(44, max(13, wide + 4)))

    def pivot(self, sheet, title, data, rows, cols, value, money='#,##0'):
        """Sums of a data table by two of its columns. rows may be 'date:month'. Every number is a SUMIFS formula, totals included."""
        from openpyxl.utils import get_column_letter as L
        src, ws, head = self.wb[data['sheet']], self.sheet(sheet), data['headers']
        monthly = rows.endswith(':month')
        r, c, v = (head.index(k) + 1 for k in (rows.split(':')[0], cols, value))
        span = lambda j: f"'{data['sheet']}'!${L(j)}$2:${L(j)}${data['rows']}"
        got = [(src.cell(i, r).value, src.cell(i, c).value) for i in range(2, data['rows'] + 1)]
        bad = [i for i, (a, _) in enumerate(got, 2) if monthly and not isinstance(a, datetime.datetime)]
        if bad:
            self.faults.append(f'rows {bad[:6]} of {data["sheet"]} have no date and are in no month')
        keys = sorted({a.replace(day=1) for a, _ in got if isinstance(a, datetime.datetime)} if monthly else {a for a, _ in got if a is not None}, key=lambda k: (str(type(k)), k))
        names = sorted({str(b) for _, b in got if b is not None})
        numbers = [self._number(src, i, v) for i in range(2, data['rows'] + 1)]
        lost = [i for i, (n, (a, b)) in enumerate(zip(numbers, got), 2) if n is None or a is None or b is None or i in bad]
        if lost:
            self.faults.append(f'rows {lost[:6]} of {data["sheet"]} count in no total: a date, a name or a number is missing, or the number is a formula that only Excel can work out')
        summed = sum(n for i, n in enumerate(numbers, 2) if i not in lost)
        self.checked.append(f'{ws.title}: {len(keys)} rows by {len(names)} columns; the total must show {summed:,.10g}, the sum of {len(numbers) - len(lost)} of {len(numbers)} rows of {data["sheet"]}')
        top = self._title(ws, title)
        headers = [rows.split(':')[0].capitalize() if not monthly else 'Month', *names, 'Total']
        for j, h in enumerate(headers, 1):
            ws.cell(top, j, h)
        for i, k in enumerate(keys, top + 1):
            ws.cell(i, 1, k)
            for j in range(2, len(names) + 2):
                when = f'{span(r)},">="&$A{i},{span(r)},"<"&EDATE($A{i},1)' if monthly else f'{span(r)},$A{i}'
                ws.cell(i, j, f'=SUMIFS({span(v)},{when},{span(c)},{L(j)}${top})')
            ws.cell(i, len(headers), f'=SUM(B{i}:{L(len(names) + 1)}{i})')
        end = top + len(keys)
        ws.cell(end + 1, 1, 'Total')
        for j in range(2, len(headers) + 1):
            ws.cell(end + 1, j, f'=SUM({L(j)}{top + 1}:{L(j)}{end})')
        self._grid(ws, top, headers, len(keys), money, 1, 1)
        if monthly:
            for i in range(top + 1, end + 1):
                ws.cell(i, 1).number_format = 'mmm yyyy'
        self.spots[ws.title] = end + 1
        return dict(sheet=ws.title, top=top, end=end, cols=len(names) + 1, width=len(headers), below=end + 1)

    def table(self, sheet, title, headers, rows, total=False, money='#,##0.##'):
        """A formatted table; with total, a last row of SUM formulas under every column of numbers. Cells may be formulas."""
        from openpyxl.utils import get_column_letter as L
        ws = self.sheet(sheet)
        top = self._title(ws, title)
        for j, h in enumerate(headers, 1):
            ws.cell(top, j, h)
        for i, line in enumerate(rows, top + 1):
            for j, v in enumerate(line, 1):
                ws.cell(i, j, self._value(v))
        end = top + len(rows)
        if total:
            ws.cell(end + 1, 1, 'Total')
            for j in range(2, len(headers) + 1):
                if any(isinstance(ws.cell(i, j).value, (int, float)) or str(ws.cell(i, j).value).startswith('=') for i in range(top + 1, end + 1)):
                    ws.cell(end + 1, j, f'=SUM({L(j)}{top + 1}:{L(j)}{end})')
        self._grid(ws, top, headers, len(rows), money, int(total), 0)
        self.spots[ws.title] = end + int(total)
        return dict(sheet=ws.title, top=top, end=end, cols=len(headers), width=len(headers), below=end + int(total))

    def chart(self, spot, kind='column', title='', high=9, wide=None):
        """A chart of a table, right below it and as wide as the table; high and wide are centimetres."""
        from openpyxl.chart import BarChart, LineChart, PieChart, Reference
        from openpyxl.chart.shapes import GraphicalProperties
        from openpyxl.drawing.line import LineProperties
        ws = self.wb[spot['sheet']]
        c = LineChart() if kind == 'line' else PieChart() if kind == 'pie' else BarChart()
        if kind in ('column', 'bar'):
            c.type = 'col' if kind == 'column' else 'bar'
            c.gapWidth = 60
        c.add_data(Reference(ws, min_col=2, max_col=2 if kind == 'pie' else spot['cols'], min_row=spot['top'], max_row=spot['end']), titles_from_data=True)
        c.set_categories(Reference(ws, min_col=1, min_row=spot['top'] + 1, max_row=spot['end']))
        c.title, c.height, c.width, c.legend.position, c.legend.overlay = title or None, high, wide or 20, 'b', False
        if title:
            c.title.overlay = False
        if kind != 'pie':
            c.x_axis.delete = c.y_axis.delete = False   # Newer Excel hides axes that do not say otherwise.
            c.x_axis.number_format, c.y_axis.number_format = ws.cell(spot['top'] + 1, 1).number_format, '#,##0'
            c.y_axis.majorGridlines.spPr = GraphicalProperties(ln=LineProperties(solidFill='D5DAE1', w=6350))
            colors = ('2459C4', 'D9822B', '3E8E41', 'A8452C', '6D5BD0', '00838F')
            for i, s in enumerate(c.series):
                if kind == 'line':
                    s.graphicalProperties.line.solidFill, s.smooth = colors[i % 6], False
                else:
                    s.graphicalProperties.solidFill = colors[i % 6]
        at = max(spot['below'], self.spots.get(ws.title, 0)) + 2
        rows = int(high * 28.35 / 15) + 1
        if wide is None:   # Held by the table's own columns, so both have the same width in every program.
            from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, TwoCellAnchor
            c.anchor = TwoCellAnchor('twoCell', _from=AnchorMarker(col=0, row=at - 1), to=AnchorMarker(col=max(4, spot['width']), row=at - 1 + rows))
            ws.add_chart(c)
        else:
            ws.add_chart(c, f'A{at}')
        self.spots[ws.title] = at + rows
        return c

    def note(self, spot, text):
        """A remark across the table's width, below what is there."""
        from math import ceil
        from openpyxl.styles import Alignment, Font
        from openpyxl.utils import get_column_letter as L
        ws = self.wb[spot['sheet']]
        at = max(spot['below'], self.spots.get(ws.title, 0)) + 2
        ws.merge_cells(start_row=at, start_column=1, end_row=at, end_column=max(4, spot['width']))
        c = ws.cell(at, 1, text)
        c.font, c.alignment = Font(name='Segoe UI', size=10, italic=True, color='5F6872'), Alignment(wrap_text=True, vertical='top')
        room = sum(ws.column_dimensions[L(j)].width or 9 for j in range(1, max(4, spot['width']) + 1))
        ws.row_dimensions[at].height = 15 * sum(ceil((len(p) + 1) / room) for p in text.split('\n'))
        self.spots[ws.title] = at

    def save(self, first=None):
        """Write the file; the report comes first, its data last."""
        order = [ws for ws in self.wb.worksheets if not ws.tables] + [ws for ws in self.wb.worksheets if ws.tables]
        self.wb._sheets = order
        self.wb.active = self.wb.sheetnames.index(first) if first else 0
        for ws in self.wb.worksheets:
            ws.page_setup.orientation, ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = ('landscape' if ws.tables or ws.title in self.wide else 'portrait'), 1, 0 if ws.tables or self.spots.get(ws.title, 0) > 75 else 1
            ws.sheet_properties.pageSetUpPr.fitToPage = True
        self.wb.save(self.path)
        n = sum(str(c.value).startswith('=') for ws in self.wb.worksheets for row in ws.iter_rows() for c in row if c.value is not None)
        print(f'{self.path}: sheets {", ".join(self.wb.sheetnames)}; {n} formulas.' + ''.join(f'\n  {line}' for line in self.checked) + ('\n  To know:\n  ' + '\n  '.join(self.faults) if self.faults else ''))


class Doc:
    """A letter or a report on A4."""

    def __init__(self, path, lang='en', size=11, font='Calibri'):
        from docx import Document
        from docx.shared import Cm, Pt
        self.path, self.lang, self.doc = path, lang, Document()
        s = self.doc.sections[0]
        s.page_width, s.page_height = Cm(21), Cm(29.7)
        s.left_margin = s.right_margin = Cm(2.5)
        s.top_margin = s.bottom_margin = Cm(2.2)
        self.font = {'ne': 'Nirmala UI', 'hi': 'Nirmala UI', 'mr': 'Nirmala UI', 'bn': 'Nirmala UI', 'ar': 'Segoe UI'}.get(lang, font)
        self.size = size
        for name in ('Normal', 'Heading 1', 'Heading 2', 'Heading 3', 'List Bullet', 'List Number'):
            st = self.doc.styles[name]
            self._font(st.element.get_or_add_rPr(), self.font)
            st.font.name = self.font
        n = self.doc.styles['Normal']
        n.font.size, n.paragraph_format.space_after, n.paragraph_format.line_spacing = Pt(size), Pt(6), 1.15

    def _font(self, props, name):
        """One font for every kind of script, and the language for spelling."""
        from docx.oxml.ns import qn
        f = props.find(qn('w:rFonts'))
        if f is None:
            f = props.makeelement(qn('w:rFonts'), {})
            props.insert(0, f)
        for k in list(f.attrib):
            if 'Theme' in k:
                del f.attrib[k]
        for k in ('ascii', 'hAnsi', 'cs', 'eastAsia'):
            f.set(qn(f'w:{k}'), name)
        lang = {'en': 'en-GB', 'ne': 'ne-NP', 'hi': 'hi-IN'}.get(self.lang, self.lang)
        el = props.find(qn('w:lang'))
        if el is None:
            el = props.makeelement(qn('w:lang'), {})
            props.append(el)
        el.set(qn('w:val'), lang)
        el.set(qn('w:bidi'), lang)

    def text(self, text, align='left', bold=False, size=None, after=6, before=0, style=None, keep=False):
        """A paragraph; **words** between stars are bold."""
        from docx.enum.text import WD_ALIGN_PARAGRAPH as A
        from docx.oxml.ns import qn
        from docx.shared import Pt
        p = self.doc.add_paragraph(style=style)
        p.alignment = dict(left=A.LEFT, right=A.RIGHT, center=A.CENTER, justify=A.JUSTIFY)[align]
        p.paragraph_format.space_after, p.paragraph_format.space_before, p.paragraph_format.keep_with_next = Pt(after), Pt(before), keep
        for i, part in enumerate(re.split(r'\*\*', str(text))):
            if not part:
                continue
            r = p.add_run(part)
            r.bold = bold or i % 2 == 1
            self._font(r._element.get_or_add_rPr(), font_for(part, self.font))
            if size:
                r.font.size = Pt(size)
            if any(ord(c) > 0x5FF for c in part):   # Word sizes and bolds complex scripts on their own.
                props = r._element.get_or_add_rPr()
                for tag, value in (('w:cs', None), ('w:szCs', str(int((size or self.size) * 2)))) + ((('w:bCs', None),) if r.bold else ()):
                    el = props.makeelement(qn(tag), {qn('w:val'): value} if value else {})
                    props.append(el)
        return p

    def heading(self, text, level=1):
        return self.doc.add_heading(text, level)

    def bullets(self, items, numbered=False):
        for i in items:
            self.text(i, style='List Number' if numbered else 'List Bullet', after=3)

    def letter(self, sender, to, place_date, subject, greeting, body, closing, name, enclosures=None):
        """A formal letter on one page where it fits."""
        for i, line in enumerate(sender):
            self.text(line, 'right', bold=i == 0, after=0)
        self.text(place_date, 'right', before=10, after=16)
        for i, line in enumerate(to):
            self.text(line, bold=i == 0, after=0)
        self.text(subject, bold=True, before=18, after=12, size=self.size + 1)
        self.text(greeting, after=8)
        for p in body:
            self.text(p, 'justify' if len(p) > 160 else 'left', after=8)
        self.text(closing, before=8, after=34, keep=True)
        self.text(name, bold=True, after=0)
        if enclosures:
            self.text(enclosures, before=14, size=self.size - 1)

    def table(self, rows, widths=None, size=None):
        """A table with a shaded first row that repeats on every page."""
        from docx.enum.text import WD_ALIGN_PARAGRAPH as A
        from docx.oxml.ns import qn
        from docx.shared import Cm, Pt
        t = self.doc.add_table(len(rows), max(map(len, rows)), style='Table Grid')
        for i, line in enumerate(rows):
            for j, v in enumerate(line):
                cell = t.cell(i, j)
                p = cell.paragraphs[0]
                p.paragraph_format.space_after = Pt(2)
                p.alignment = A.RIGHT if i and isinstance(v, (int, float)) else A.LEFT
                r = p.add_run(f'{v:,}' if isinstance(v, (int, float)) else str(v))
                r.bold = i == 0
                self._font(r._element.get_or_add_rPr(), font_for(v, self.font))
                if size:
                    r.font.size = Pt(size)
                if i == 0:
                    props = cell._element.get_or_add_tcPr()
                    props.append(props.makeelement(qn('w:shd'), {qn('w:val'): 'clear', qn('w:color'): 'auto', qn('w:fill'): 'E8EEF9'}))
                if widths:
                    cell.width = Cm(widths[j])
        head = t.rows[0]._tr.get_or_add_trPr()
        head.append(head.makeelement(qn('w:tblHeader'), {}))
        self.doc.add_paragraph().paragraph_format.space_after = Pt(4)
        return t

    def image(self, path, width_cm=14):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Cm
        self.doc.add_picture(path, width=Cm(width_cm))
        self.doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER

    def chart(self, kind, names, series, width_cm=15, height_cm=7, legend=None):
        """A chart that can be edited in Word: drawn by the slide kit, then moved here with its data sheet."""
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.opc.constants import RELATIONSHIP_TYPE as R
        from docx.opc.packuri import PackURI
        from docx.opc.part import Part
        from docx.oxml import parse_xml
        from docx.shared import Cm
        w, h = width_cm / 2.54, height_cm / 2.54
        c = Deck('', 'plain').slide('Chart').chart(kind, names, series, 1, 1.5, w, h, legend)
        from pptx.util import Pt
        c.font.size, c.font.name = Pt(10), self.font
        n = self.charts = getattr(self, 'charts', 0) + 1
        package, source = self.doc.part.package, c.part
        book = source.chart_workbook.xlsx_part
        sheet = Part(PackURI(f'/word/embeddings/chart{n}.xlsx'), book.content_type, book.blob, package)
        rid = next(k for k, rel in source.rels.items() if rel.target_part is book)
        blob = source.blob
        part = Part(PackURI(f'/word/charts/chart{n}.xml'), source.content_type, blob, package)
        new = part.relate_to(sheet, R.PACKAGE)
        part._blob = blob.replace(f'r:id="{rid}"'.encode(), f'r:id="{new}"'.encode())
        ref = self.doc.part.relate_to(part, R.CHART)
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        a = 'http://schemas.openxmlformats.org/drawingml/2006'
        says = f'{kind} chart: ' + ', '.join(map(str, series))
        says = says.replace('&', '&amp;').replace('<', '&lt;').replace('"', '&quot;')
        p.add_run()._r.append(parse_xml(
            f'<w:drawing xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="{a}/wordprocessingDrawing">'
            f'<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{int(Cm(width_cm))}" cy="{int(Cm(height_cm))}"/>'
            f'<wp:docPr id="{9000 + n}" name="Chart {n}" descr="{says}"/><wp:cNvGraphicFramePr/>'
            f'<a:graphic xmlns:a="{a}/main"><a:graphicData uri="{a}/chart">'
            f'<c:chart xmlns:c="{a}/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="{ref}"/>'
            '</a:graphicData></a:graphic></wp:inline></w:drawing>'))

    def save(self):
        self.doc.save(self.path)
        print(f'{self.path}: {len(self.doc.paragraphs)} paragraphs, {len(self.doc.tables)} tables.')
