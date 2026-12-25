"""Models that are known to work, to learn from: print one with kit.py example NAME, and build it with kit.py model."""
import math, random
import bpy, cine, model, world

def camera():
    """Hard and precise: a 1950s rangefinder camera, 139 mm wide. Outline first, then plates, then parts seated on them, then the smallest."""
    chrome, dark, black = model.stuff('stainless', wear=.35, dirt=.35, scale=8), model.stuff('iron', '#1b1c1f', wear=.5, scale=8), model.stuff('paint', '#0c0d0f', wear=.1, scale=8)
    hide, ink = model.stuff('leather', '#17171a', wear=.3, scale=11), model.stuff('paint', '#101114', wear=0, dirt=0)
    glass = world.glass('coated glass', '#e9e4ff')
    W, D, H = .139, .033, .066
    form = model.rounded(W, D, D * .495, 14)                                   # Seen from above: round ends.
    tube = lambda name, z, h, m, grow=0.0, e=.0009: model.plate(name, model.rounded(W + grow, D + grow, (D + grow) * .495, 14), h, m, e, flat=True, loc=(0, 0, z))
    tube('base plate', 0, .0052, chrome, .0008)
    tube('leather body', .0048, .0470, hide, 0, .0004)
    top = tube('top plate', .0514, .0150, chrome, .0008, .0016)
    step = model.plate('raised housing', model.rounded(.088, D * .92, .006, 8), .0052, chrome, .0012, flat=True, loc=(-.012, 0, .0660))
    # Windows: a hole, a frame, glass in it. What is dark inside makes it look deep.
    for x, w, h in ((-.043, .0175, .0100), (.004, .0098, .0076), (.0245, .0090, .0076)):
        model.cut(top, model.block('hole', (w, .012, h), None, .0008, (x, -D / 2, .0600)))
        model.plate('frame', [model.rounded(w + .0026, h + .0026, .0018), model.rounded(w, h, .0010)], .0016, chrome, .0004, loc=(x, -D / 2 - .0008, .0600))
        model.block('dark', (w, .0008, h), black, 0, (x, -D / 2 + .0050, .0600)); model.block('pane', (w, .0010, h), glass, .0002, (x, -D / 2 - .0001, .0600))
    # Lens: turned round z, then laid to look at -y. Each ring overlaps the one before.
    L = []
    rings = [('mount', [(0, 0), (.0290, 0), (.0290, .0030), (.0275, .0042), (0, .0042)], chrome), ('barrel', [(0, .003), (.0245, .003), (.0245, .0150), (.0232, .0165), (0, .0165)], black),
             ('focus ring', [(0, .0145), (.0268, .0145), (.0268, .0225), (.0258, .0235), (0, .0235)], chrome), ('nose', [(.0150, .022), (.0222, .022), (.0222, .0330), (.0208, .0350), (.0186, .0350), (.0168, .0290), (.0150, .0262), (.0150, .022)], black), ('front ring', [(.0186, .0340), (.0226, .0340), (.0226, .0372), (.0214, .0385), (.0190, .0385), (.0186, .0340)], chrome)]
    L += [model.soften(model.turned(n, p, m), .0003, 2) for n, p, m in rings]
    ribs = model.block('rib', (.0016, .0016, .0070), chrome, .0004, (.0268, 0, .0190)); L.append(model.join('knurls', *model.ring(ribs, 64)))
    L.append(model.turned('front element', [(0, .0318), (.0100, .0310), (.0168, .0286), (.0168, .0270), (0, .0270)], glass, smooth=True))
    L.append(model.turned('iris', [(0, .0236), (.0165, .0236), (.0165, .0244), (0, .0244)], black)); L.append(model.turned('inner ring', [(.0092, .0240), (.0150, .0240), (.0150, .0262), (.0120, .0266), (.0092, .0250), (.0092, .0240)], dark))
    for i, t in enumerate(('1.5', '2', '3', '5', '10', 'oo')):
        a = math.radians(140 - i * 20); q = model.lettering(t, .0034, .0003, ink); q.data.transform(__import__('mathutils').Matrix.Rotation(a - math.pi / 2, 4, 'Z')); q.location = (.0236 * math.cos(a), .0236 * math.sin(a), .0236); L.append(q)
    lens = model.group('lens', *L); lens.rotation_euler = (math.radians(90), 0, 0); lens.location = (.012, -D / 2 + .0006, .0300)
    # Controls sit on the top: seat() finds the surface, so nothing floats.
    dial = model.join('shutter dial', model.knob(.0080, .0062, chrome, 40, None), *[_mark(i, 12, .0062, .0063, ink) for i in range(12)])
    model.seat(dial, [top, step], (.0440, 0, .2), sink=.0002)
    model.seat(model.knob(.0102, .0085, chrome, 44, None), top, (-.0585, 0, .2), sink=.0002)
    model.seat(model.turned('release collar', [(0, 0), (.0056, 0), (.0056, .0022), (.0046, .0030), (.0034, .0030), (.0034, .0024), (0, .0024)], chrome), top, (.0585, -.004, .2)); model.seat(model.turned('release', [(0, 0), (.0030, 0), (.0030, .0046), (.0024, .0054), (.0010, .0049), (0, .0049)], chrome), top, (.0585, -.004, .2))
    lever = model.loft('advance lever', [(.0585, .0050, .0688, .0085, .0024, 6), (.0500, .0120, .0692, .0070, .0022, 6), (.0380, .0150, .0694, .0060, .0022, 5), (.0290, .0150, .0688, .0052, .0026, 4)], chrome, dome=.6); model.turned('lever pin', [(0, .0655), (.0050, .0655), (.0050, .0712), (.0042, .0720), (0, .0720)], chrome).location = (.0585, .0050, 0)
    shoe = model.block('shoe', (.0205, .0190, .0016), chrome, .0003, (-.012, .001, .0718))
    for s in (-1, 1): model.block('shoe rail', (.0024, .0190, .0030), chrome, .0003, (-.012 + s * .0093, .001, .0732)); model.block('shoe lip', (.0040, .0190, .0010), chrome, .0003, (-.012 + s * .0083, .001, .0746))
    t = model.lettering('MERIDIAN', .0072, .0004, ink); t.matrix_world = model.Matrix.Translation((-.0170, -D / 2 - .0005, .0545)) @ model.Matrix.Rotation(math.radians(90), 4, 'X')
    # The smallest things sell it: screws, strap lugs with rings, a self-timer, the seam of the leather.
    for x in (-.060, .060):
        for z in (.0026, .0545): model.seat(model.bolt(.0017, 'slot', .002, chrome), [top, bpy.data.objects['base plate']], (x * .86, -.2, z), (0, 1, 0), sink=.0001, spin=random.uniform(0, 180))
    for s in (-1, 1):
        model.seat(model.turned('lug', [(0, 0), (.0034, 0), (.0030, .0014), (.0017, .0024), (.0017, .0044), (.0026, .0052), (0, .0060)], chrome), top, (s * .2, 0, .0580), (-s, 0, 0), sink=.0004)
        x = s * (W / 2 + .0036); model.sweep('strap ring', [(x + .0002 * math.sin(a), .0062 * math.sin(a), .0522 + .0062 * math.cos(a), .0006) for a in [i / 24 * math.tau for i in range(24)]], None, chrome, closed=True, soft=False)
    timer = model.loft('self timer', [(-.0420, -D / 2 - .0022, .0400, .0072, .0030, 3), (-.0420, -D / 2 - .0028, .0320, .0050, .0024, 3), (-.0420, -D / 2 - .0024, .0225, .0056, .0026, 3)], chrome, dome=.7); model.seat(model.turned('timer base', [(0, 0), (.0062, 0), (.0062, .0016), (.0050, .0024), (0, .0024)], chrome), bpy.data.objects['leather body'], (-.0420, -.2, .0400), (0, 1, 0), sink=.0002)
    for x in (-.048, .048): model.turned('foot', [(0, -.0006), (.0034, -.0006), (.0036, 0), (.0036, .0008), (0, .0008)], black).location = (x, 0, .0006)

def _mark(i, n, r, z, mat):
    a = math.tau * i / n
    q = model.block('mark', (.0011, .00032, .0003), mat, 0)
    q.matrix_world = model.Matrix.Translation((r * math.cos(a), r * math.sin(a), z)) @ model.Matrix.Rotation(a, 4, 'Z')
    return q

def fox():
    """Soft and alive: an animal from balls and limbs over its real skeleton, one skin with colours, a coat of single hairs, wet eyes."""
    red, white, sock = '#a8481a', '#e8ddcc', '#1c1412'
    c = model.Clay(detail=.0055, blend=.030)                                   # Shoulder height .40 m, facing -y.
    c.ball((0, -.115, .335), (.074, .125, .092), (8, 0, 0), colour=red); c.ball((0, .04, .345), (.066, .16, .074), colour=red); c.ball((0, .165, .345), (.070, .10, .080), (-10, 0, 0), colour=red)   # Rib cage, waist, hips.
    c.ball((0, -.16, .285), (.050, .070, .055), colour=white); c.ball((0, 0, .292), (.040, .13, .030), colour=white)
    c.limb([(0, -.18, .375, .066), (0, -.235, .435, .056), (0, -.265, .485, .050)], colour=red); c.limb([(0, -.215, .345, .046), (0, -.275, .430, .040)], colour=white)   # Neck and throat.
    c.ball((0, -.300, .515), (.058, .064, .052), colour=red); c.ball((.034, -.318, .500), (.028, .036, .030), colour=white, mirror=True)                                 # Skull, cheeks.
    c.limb([(0, -.345, .512, .032), (0, -.395, .496, .021), (0, -.437, .486, .0135)], colour=red, blend=.022); c.limb([(0, -.345, .490, .024), (0, -.395, .480, .0155), (0, -.430, .476, .0105)], colour=white, blend=.014)
    c.ball((0, -.449, .490), (.0105, .0095, .0090), blend=.004, colour='#0b0808')
    c.limb([(.034, -.285, .553, .027), (.043, -.279, .592, .017), (.048, -.276, .624, .005)], flat=.5, blend=.016, colour=sock, mirror=True); c.limb([(.035, -.303, .556, .014), (.044, -.297, .592, .009), (.047, -.292, .610, .003)], flat=.5, blend=.006, cut=True, colour=white, mirror=True)
    c.ball((.0285, -.3455, .5255), .0125, blend=.008, cut=True, mirror=True)                                                                                             # Eye sockets.
    c.limb([(.052, -.150, .345, .046), (.054, -.125, .270, .031), (.052, -.150, .215, .021)], colour=red, mirror=True); c.limb([(.052, -.150, .215, .020), (.051, -.150, .120, .0135), (.051, -.147, .055, .0125)], colour=sock, blend=.012, mirror=True)   # Shoulder, elbow, wrist.
    c.limb([(.054, .165, .335, .062), (.060, .120, .255, .044), (.056, .185, .185, .022)], colour=red, mirror=True); c.limb([(.056, .190, .185, .0195), (.055, .222, .130, .0145), (.054, .196, .055, .0125)], colour=sock, blend=.012, mirror=True)          # Thigh, knee, hock.
    for y in (-.160, .180):
        c.ball((.052, y, .022), (.020, .028, .020), blend=.012, colour=sock, mirror=True)
        for k in (-1, 0, 1): c.ball((.052 + k * .0115, y - .020 + abs(k) * .005, .0125), (.0078, .0145, .0115), blend=.006, colour=sock, mirror=True)
    c.limb([(0, .235, .365, .034), (0, .330, .325, .056), (0, .440, .265, .068), (0, .535, .215, .052)], colour=red); c.limb([(0, .550, .208, .046), (0, .610, .180, .022)], colour=white, blend=.02)
    body = c.mesh('fox', model.stuff('hide', scale=3))

    def long_(x, y, z):   # Short on face and legs, long on neck and tail.
        if y < -.335: return .0045
        if z > .545: return .0075
        if z < .20: return .0060
        if y > .26: return .048
        return .030 if y < -.17 else .024 if y < .1 else .021
    bare = lambda x, y, z: 0.0 if y < -.441 or abs(math.dist((abs(x), y, z), (.0285, -.3455, .5255))) < .0125 else 1.0
    model.fur(body, long_, 230000, lie=(0, 1, -.38), lay=.80, wild=.20, where=bare)
    # Eyes: an amber iris with an upright pupil under a clear wet shell, a dark rim round them.
    amber, black, wet = model.stuff('gloss plastic', '#b5701a', wear=0, dirt=0, rough=.25), model.stuff('gloss plastic', '#050404', wear=0, dirt=0, rough=.08), world.glass('wet', thin=False)
    for s in (-1, 1):
        e = model.group('eye', model.turned('iris', [(0, -.009), (.0088, -.004), (.0092, 0), (.0070, .0058), (0, .0084)], amber, smooth=True), model.loft('pupil', [(0, 0, .0070, .0022, .0064), (0, 0, .0090, .0014, .0046)], black, dome=.3), model.turned('wet shell', [(0, -.0092), (.0091, -.0040), (.0096, 0), (.0074, .0063), (0, .0097)], wet, smooth=True), model.sweep('rim', [(.0094 * math.cos(a), .0082 * math.sin(a), .0022, .0013) for a in [i / 28 * math.tau for i in range(28)]], None, black, closed=True, soft=False))
        e.matrix_world = model.Matrix.Translation((s * .0290, -.3450, .5250)) @ model.Vector((s * .62, -.78, .12)).to_track_quat('Z', 'Y').to_matrix().to_4x4()
    for s in (-1, 1):
        for i in range(9):
            y, z = -.408 + .008 * (i % 3), .487 - .006 * (i // 3)
            model.sweep('whisker', [(s * .013, y, z, .00022), (s * .045, y + .018, z + .004 - .006 * (i // 3), .00016), (s * .085, y + .052, z - .012 * (i // 3), .00004)], None, black, sides=6)


def stand():
    """For a 3D printer: a phone stand in one piece, all sizes in millimetres. One outline from the side, made wide, then cut: brackets, hooks and
    holders go the same way. Change the numbers, build it, read what it says about the .stl, look at the sheet once."""
    from mathutils import Matrix
    phone, thick, tilt, slot = 78, 11, 65, 14                                  # The phone lying across, its thickness, degrees from the table, the cable.
    wall, foot, rest, lip = 5, 6, 95, 10                                       # Thickness of the back and the foot, length of the back, height of the lip.
    e = .4                                                                     # Rounded edges push every face out by this much, also into the pocket.
    a = math.radians(tilt)
    up, out = (math.cos(a), math.sin(a)), (-math.sin(a), math.cos(a))          # Along the back, and from the back to the front.
    at = lambda q, along, front: (q[0] + along * up[0] + front * out[0], q[1] + along * up[1] + front * out[1])
    seat, gap = (0, 12), thick + 1.5 + 2 * e                                        # Where back and seat meet; room for the phone.
    behind = lambda z: (at(seat, 0, -wall)[0] + (z - at(seat, 0, -wall)[1]) / math.tan(a), z)
    side = [(-22, 0), (62, 0), (62, foot), (20, foot), behind(foot + 9), at(seat, rest, -wall), at(seat, rest, 0), seat,
            at(seat, 0, gap), at(seat, lip, gap), at(seat, lip, gap + 4), at(seat, 0, gap + 4), (-22, foot)]
    mat = model.stuff('plastic', '#d8672f', wear=0, dirt=0)
    one = model.plate('stand', [(y / 1000, (z + e) / 1000) for y, z in side], (phone + 6) / 1000, mat, e / 1000)
    one.data.transform(Matrix.Rotation(math.radians(90), 4, 'Z'))              # The outline runs from front to back.
    model.cut(one, model.block('cable', (slot / 1000, .0295, .06), None, .001, (0, -.01525, .025)))
    model.export('stand.stl', [one])
    return one
