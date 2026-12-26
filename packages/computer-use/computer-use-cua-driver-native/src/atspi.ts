/**
 * Linux window controls through AT-SPI, the Linux accessibility bus: read a window as numbered controls, find
 * controls by name, type or accessible id, and operate them by number, in the same line format the Windows UI
 * Automation helper uses, so `desktop_window read` and `desktop_element` work alike on both systems.
 * @module @hackdevcode/dsh-computer-use-cua-driver-native/atspi
 */

/** Packages for window controls through AT-SPI on Debian and Ubuntu. */
export const ATSPI_HELPERS = 'sudo apt-get install -y python3-gi gir1.2-atspi-2.0 at-spi2-core'

/**
 * Python that reads or operates the controls of one window. Arguments: mode (`read`, `find`, `point`, `act` or
 * `text`), the window's process id, its title, then the mode's own: find takes name, role, accessible id and a limit;
 * point takes an index; act takes an index, an action and a value; text takes an index and the characters to start and
 * end at, and prints the control's line, the length of its whole text and that part as JSON.
 *
 * Every mode walks the window's accessible tree in the same depth-first order (up to 4000 elements and 8 seconds,
 * not entering web pages that are not showing)
 * and numbers each useful element (one with a name, a value, or a control role) from 1, so the numbers of a read
 * stay valid for find, point, act and text while the window keeps the same controls. Of a container with more than 300
 * children only the first 300 and those in view are walked; what is in view beyond the first 300 is numbered after
 * everything else, so scrolling such a list changes no other control's number. A process exists per call, so no
 * numbering survives between calls except through that order.
 */
export const ATSPI_CONTROLS = String.raw`
import json, re, sys, time
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

ROLES = {
    'PushButton': 'Button', 'ToggleButton': 'Button', 'CheckBox': 'CheckBox', 'RadioButton': 'RadioButton',
    'Text': 'Edit', 'Entry': 'Edit', 'PasswordText': 'Edit', 'Terminal': 'Edit', 'DocumentText': 'Document',
    'DocumentFrame': 'Document', 'DocumentWeb': 'Document', 'ComboBox': 'ComboBox', 'MenuItem': 'MenuItem',
    'CheckMenuItem': 'MenuItem', 'RadioMenuItem': 'MenuItem', 'Menu': 'MenuItem', 'PageTab': 'TabItem',
    'ListItem': 'ListItem', 'TableCell': 'ListItem', 'TreeItem': 'TreeItem', 'Link': 'Hyperlink', 'Slider': 'Slider',
    'SpinButton': 'Spinner', 'Label': 'Text', 'Static': 'Text',
}
CONTROLS = set(['Edit', 'Document', 'ComboBox', 'Button', 'CheckBox', 'RadioButton', 'Slider', 'Spinner', 'MenuItem', 'TabItem', 'ListItem', 'TreeItem', 'Hyperlink'])

# A native Wayland app knows positions inside its window only. The compositor's rectangles of the window (its frame, and
# its buffer with the shadow around it) come as a last argument, and turn those into desktop positions.
RECTS = None
if sys.argv[-1].startswith('\x01'):
    RECTS = [int(n) for n in sys.argv.pop()[1:].split(',')]
ORIGIN = None

class States:
    """The state bits of one element, asked like Atspi.StateSet."""
    def __init__(self, words):
        self.bits = words[0] | (words[1] << 32 if len(words) > 1 else 0) if words else 0
    def contains(self, state):
        return bool(self.bits >> int(state) & 1)

class Node:
    """
    One element read over the accessibility bus directly. Atspi asks for every property in its own round trip, about a
    thousand for a file manager; here all elements of one level are asked at once, which takes a fraction of the time.
    """
    __slots__ = ('ref', 'at', 'parent', 'name', 'role', 'states', 'boxes', 'kids', 'value')
    def __init__(self, ref, at, parent):
        self.ref, self.at, self.parent = ref, at, parent
        self.name, self.role, self.states, self.boxes, self.kids, self.value = '', '', States(None), {}, [], ''
    def get_name(self):
        return self.name
    def get_role_name(self):
        return self.role
    def get_state_set(self):
        return self.states
    def get_accessible_id(self):
        return BUS.one((self.ref, PROPS, 'Get', ('(ss)', (ACC, 'AccessibleId')))) or ''

ACC, PROPS = 'org.a11y.atspi.Accessible', 'org.freedesktop.DBus.Properties'
TEXT, VALUE, COMPONENT = 'org.a11y.atspi.Text', 'org.a11y.atspi.Value', 'org.a11y.atspi.Component'
ROOT = ('org.a11y.atspi.Registry', '/org/a11y/atspi/accessible/root')

class Bus:
    """The accessibility bus, with many calls in flight at once."""
    def __init__(self):
        from gi.repository import Gio, GLib
        self.Gio, self.GLib = Gio, GLib
        session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        address = session.call_sync('org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus', 'GetAddress', None, None, 0, 2000, None).unpack()[0]
        flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
        self.connection = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
        self.end = time.time() + 8
    def one(self, call):
        return self.all([call])[0]
    def all(self, calls):
        """The first value of each reply in order; None for a call that failed, as one for a missing interface does."""
        out, left, loop = [None] * len(calls), [len(calls)], self.GLib.MainLoop()
        def done(connection, result, index):
            try:
                out[index] = connection.call_finish(result).unpack()[0]
            except Exception:
                pass
            left[0] -= 1
            if left[0] == 0:
                loop.quit()
        wait = max(200, int((self.end - time.time()) * 1000))
        for index, (ref, interface, method, args) in enumerate(calls):
            packed = self.GLib.Variant(*args) if args else None
            self.connection.call(ref[0], ref[1], interface, method, packed, None, self.Gio.DBusCallFlags.NO_AUTO_START, wait, None, done, index)
        if calls:
            loop.run()
        return out

BUS = None
# The window, and whether entries of a long list were left out of the walk.
FRAME, CUT, AWAY = None, False, None
# The entries kept from further down a long list, and the place in the window of each numbered element.
LATE, ORDER = set(), []
# So many children of a container are walked wherever they are; of so many it is looked up whether they are in view.
FIRST, MOST = 300, 5000

def fast_frame(pid, title):
    """The window as a Node with everything in it read, or None when it has to be read through Atspi."""
    global BUS
    try:
        BUS = Bus()
        apps = [ref for ref in BUS.one((ROOT, ACC, 'GetChildren', None)) or []]
        dbus = ('org.freedesktop.DBus', '/org/freedesktop/DBus')
        pids = BUS.all([(dbus, 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', ('(s)', (ref[0],))) for ref in apps])
        mine = [ref for ref, owner in zip(apps, pids) if owner == pid]
        frames = []
        for ref in mine:
            app = Node(ref, 0, None)
            frames += [Node(child, at, app) for at, child in enumerate(BUS.one((ref, ACC, 'GetChildren', None)) or [])]
        for frame, name in zip(frames, BUS.all([(f.ref, PROPS, 'Get', ('(ss)', (ACC, 'Name'))) for f in frames])):
            frame.name = name or ''
        frame = pick(frames, title)
        if frame is None:
            return None
        load(frame)
        return frame if frame.role else None
    except Exception:
        return None

# Roles whose number says nothing: invalid, unknown and extended.
OWN_ROLES = (int(Atspi.Role.INVALID), int(Atspi.Role.UNKNOWN), int(Atspi.Role.EXTENDED)) if hasattr(Atspi, 'Role') else ()

def load(frame):
    """
    Read the tree below a window, level by level: first everything on screen, then what is hidden or scrolled away while
    the limit allows, so a long web page never crowds out what the person sees. Pages of other tabs are not entered.
    """
    global FRAME
    FRAME = frame
    coord = int(Atspi.CoordType.SCREEN if RECTS is None else Atspi.CoordType.WINDOW)
    level, later, total = [frame], [], 0
    while level and total < 4000 and time.time() < BUS.end:
        total += len(level)
        size = len(level)
        out = BUS.all([(n.ref, ACC, 'GetRole', None) for n in level] + [(n.ref, ACC, 'GetState', None) for n in level]
            + [(n.ref, PROPS, 'Get', ('(ss)', (ACC, 'Name'))) for n in level] + [(n.ref, ACC, 'GetChildren', None) for n in level])
        # Toolkits word their role names differently (table cell, grid cell); the number means the same everywhere.
        own = [i for i in range(size) if out[i] in OWN_ROLES]
        words = dict(zip(own, BUS.all([(level[i].ref, ACC, 'GetRoleName', None) for i in own])))
        for i, node in enumerate(level):
            node.role = words.get(i) or (Atspi.role_get_name(Atspi.Role(out[i])) if out[i] is not None else '') or ''
            node.states, node.name = States(out[size + i]), out[2 * size + i] or ''
            closed = node is not frame and kind(node) == 'Document' and not showing(node)
            node.kids = [] if closed else [Node(ref, at, node) for at, ref in enumerate((out[3 * size + i] or [])[:MOST])]
        shown = [n for n in level if showing(n) or n is frame]
        for node, box in zip(shown, BUS.all([(n.ref, COMPONENT, 'GetExtents', ('(u)', (coord,))) for n in shown])):
            node.boxes[coord] = box
        for node in level:
            if node.parent is not None and closed_choices(node.parent, coord):
                # Qt calls the entries of a closed list of choices showing, at places where they are not.
                node.states.bits &= ~(1 << int(Atspi.StateType.SHOWING))
        for node in level:
            if len(node.kids) > FIRST:
                shorten(node, coord)
        valued = [n for n in (shown if showing(frame) else level) if kind(n) not in NO_VALUE]
        read_values(valued)
        later += [kid for node in level if not showing(node) for kid in node.kids]
        level = [kid for node in level if showing(node) for kid in node.kids]
        if not level:
            level, later = later, []

def closed_choices(node, coord):
    """Whether this is a list of choices, or a part of one, that is not open: hidden, or without a size."""
    if node.parent is None or kind(node) == 'ComboBox':
        return False
    box = node.boxes.get(coord)
    if showing(node) and not (box and box[2] == 0 and box[3] == 0):
        return False
    while node.parent is not None and kind(node) != 'ComboBox':
        node = node.parent
    return kind(node) == 'ComboBox'

def shorten(node, coord):
    """Keep the first children of a long list and those in view, wherever it is scrolled."""
    global CUT
    if len(sys.argv) > 8 and sys.argv[8] and showing(node):
        measure(node, coord, clean(sys.argv[4]).lower())
    rest = node.kids[FIRST:] if showing(node) else []
    size = len(rest)
    out = BUS.all([(k.ref, ACC, 'GetState', None) for k in rest] + [(k.ref, COMPONENT, 'GetExtents', ('(u)', (coord,))) for k in rest])
    for kid, state, box in zip(rest, out, out[size:]):
        kid.states, kid.boxes[coord] = States(state), box
    seen = [kid for kid in rest if in_view(kid)]
    CUT = CUT or len(seen) < size
    LATE.update(seen)
    node.kids = node.kids[:FIRST] + seen

def measure(node, coord, name):
    """How many entries lie between those of a long list in view and the one with this name."""
    global AWAY
    size = len(node.kids)
    out = BUS.all([(k.ref, PROPS, 'Get', ('(ss)', (ACC, 'Name'))) for k in node.kids] + [(k.ref, ACC, 'GetState', None) for k in node.kids]
        + [(k.ref, COMPONENT, 'GetExtents', ('(u)', (coord,))) for k in node.kids])
    names = [clean(n or '').lower() for n in out[:size]]
    for kid, state, box in zip(node.kids, out[size:], out[2 * size:]):
        kid.states, kid.boxes[coord] = States(state), box
    hits = [i for i, n in enumerate(names) if n == name] or [i for i, n in enumerate(names) if name in n]
    seen = [i for i, k in enumerate(node.kids) if in_view(k)]
    if hits and seen:
        # The one in the middle: column headers stay in view wherever the list is scrolled.
        AWAY = hits[0] - seen[len(seen) // 2]

def in_view(node):
    """Whether a control overlaps the window: GTK 3 calls rows scrolled away showing too, but places them far outside."""
    try:
        if not showing(node):
            return False
        coord = Atspi.CoordType.SCREEN if RECTS is None else Atspi.CoordType.WINDOW
        box, view = extents(node, coord), extents(FRAME, coord)
        return (box.width > 0 and box.height > 0 and box.x < view.x + view.width and box.x + box.width > view.x
            and box.y < view.y + view.height and box.y + box.height > view.y)
    except Exception:
        return False

def read_values(nodes):
    counts = BUS.all([(n.ref, PROPS, 'Get', ('(ss)', (TEXT, 'CharacterCount'))) for n in nodes])
    texts = [(n, c) for n, c in zip(nodes, counts) if isinstance(c, int)]
    parts = [(n, a, b) for n, c in texts for a, b in ([(0, c)] if c <= 4000 else [(0, 2000), (c - 2000, c)]) if c > 0]
    for (node, start, end), text in zip(parts, BUS.all([(n.ref, TEXT, 'GetText', ('(ii)', (a, b))) for n, a, b in parts])):
        node.value = (node.value + ' ... ' if node.value else '') + (text or '')
    numbers = [n for n, c in zip(nodes, counts) if not isinstance(c, int)]
    for node, number in zip(numbers, BUS.all([(n.ref, PROPS, 'Get', ('(ss)', (VALUE, 'CurrentValue'))) for n in numbers])):
        if number is not None:
            node.value = str(int(number)) if number == int(number) else str(number)

def gtk3(node):
    """
    Whether this is a GTK 3 app. One that opens a dialog while it answers an accessibility request stops answering all
    of them and then hangs, so its controls are pressed with the mouse.
    """
    while node.parent is not None:
        node = node.parent
    name, version = BUS.all([(node.ref, PROPS, 'Get', ('(ss)', ('org.a11y.atspi.Application', key))) for key in ('ToolkitName', 'Version')])
    return (name or '').lower() == 'gtk' and str(version or '').startswith('3')

def refresh(node):
    """Read one element again after it was used; its place in the window is known already."""
    name, state = BUS.all([(node.ref, PROPS, 'Get', ('(ss)', (ACC, 'Name'))), (node.ref, ACC, 'GetState', None)])
    if state is None:
        raise ValueError('gone')
    node.name, node.states, node.value = name or '', States(state), ''
    if kind(node) not in NO_VALUE:
        read_values([node])

def reveal(node):
    """Have the app scroll a hidden element into view, which browsers do for what is further down a page; its point after."""
    if not isinstance(node, Node) or showing(node):
        return None
    window = node
    while window.parent.parent is not None:
        window = window.parent
    try:
        frame, box = extents(window, Atspi.CoordType.WINDOW), extents(node, Atspi.CoordType.WINDOW)
        middle, anywhere = frame.y + frame.height // 2, 6
        if not BUS.one((node.ref, COMPONENT, 'ScrollToPoint', ('(uii)', (int(Atspi.CoordType.WINDOW), box.x, middle)))):
            if not BUS.one((node.ref, COMPONENT, 'ScrollTo', ('(u)', (anywhere,)))):
                return None
        time.sleep(0.4)
        # Chrome goes on calling the element hidden for a while, so its place tells whether it can be clicked now.
        node.boxes.clear()
        box = extents(node, Atspi.CoordType.WINDOW)
        x, y = box.x + box.width // 2, box.y + box.height // 2
        if box.width <= 0 or not (frame.x <= x < frame.x + frame.width and frame.y <= y < frame.y + frame.height):
            return None
        if ORIGIN is not None:
            return (ORIGIN[0] + x, ORIGIN[1] + y)
        box = extents(node, Atspi.CoordType.SCREEN)
        return (box.x + box.width // 2, box.y + box.height // 2)
    except Exception:
        return None

def real(node):
    """The Atspi element of a Node, which carries out actions; refuses when something else is in its place by now."""
    if not isinstance(node, Node):
        return node
    path, top = [], node
    while top.parent is not None:
        path.append(top.at)
        top = top.parent
    owner = BUS.one((('org.freedesktop.DBus', '/org/freedesktop/DBus'), 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', ('(s)', (top.ref[0],))))
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        try:
            found = desktop.get_child_at_index(i)
            if found is None or found.get_process_id() != owner:
                continue
            for at in reversed(path):
                found = found.get_child_at_index(at)
            if found is not None and found.get_role_name() == node.role and (found.get_name() or '') == node.name:
                return found
        except Exception:
            continue
    sys.exit('element [?] changed while it was being used; read the window again')

def extents(node, coord):
    """A rectangle with x, y, width and height."""
    if isinstance(node, Node):
        key = int(coord)
        if key not in node.boxes:
            node.boxes[key] = BUS.one((node.ref, COMPONENT, 'GetExtents', ('(u)', (key,))))
        x, y, width, height = node.boxes[key]
        return Box(x, y, width, height)
    return Atspi.Component.get_extents(node.get_component_iface(), coord)

class Box:
    __slots__ = ('x', 'y', 'width', 'height')
    def __init__(self, x, y, width, height):
        self.x, self.y, self.width, self.height = x, y, width, height

def children_of(node):
    if isinstance(node, Node):
        return node.kids
    global CUT
    count = node.get_child_count()
    kids = [node.get_child_at_index(k) for k in range(min(count, FIRST))]
    if count > FIRST and showing(node):
        # Each child is a round trip or two here, so this part ends after a while.
        end = time.time() + 3
        for k in range(FIRST, min(count, MOST)):
            if time.time() > end:
                break
            kid = node.get_child_at_index(k)
            if kid is not None and in_view(kid):
                kids.append(kid)
                LATE.add(kid)
        CUT = CUT or len(kids) < count
    return kids

def pick(frames, title):
    """
    The window with this title among an app's windows. A question box has no title, or the desktop shows the app's name
    for it, so without one it is the window of this size, or the one in use, never just the main window behind it.
    """
    named = [f for f in frames if (f.get_name() or '') == title]
    if not named and title:
        # Chrome adds the profile's name to the title it tells accessibility.
        named = [f for f in frames if f.get_name() and (f.get_name().startswith(title) or title.startswith(f.get_name()))]
    pool = named or frames
    if len(pool) > 1 and RECTS is not None:
        # A question of a program is often titled like its main window; their sizes tell them apart.
        def misfit(f):
            try:
                return abs(extents(f, Atspi.CoordType.WINDOW).width - RECTS[2])
            except Exception:
                return 1 << 20
        pool.sort(key=misfit)
    elif len(pool) > 1 and not named:
        def idle(f):
            try:
                states = States(BUS.one((f.ref, ACC, 'GetState', None))) if isinstance(f, Node) else f.get_state_set()
                return not states.contains(Atspi.StateType.ACTIVE)
            except Exception:
                return True
        pool.sort(key=idle)
    return (pool or [None])[0]

def set_origin(frame):
    """Whether this toolkit counts from the frame or from the buffer shows in the size it reports for the window."""
    global ORIGIN
    if RECTS is None:
        return
    fx, fy, fw, bx, by = RECTS
    try:
        box = extents(frame, Atspi.CoordType.WINDOW)
        shadowed = fx != bx and abs(box.width - (fw + 2 * (fx - bx))) < abs(box.width - fw)
        ORIGIN = (bx - box.x, by - box.y) if shadowed else (fx - box.x, fy - box.y)
    except Exception:
        ORIGIN = (fx, fy)

# Every property is a round trip to the app (about 0.5 ms), so roles and states are asked for once per element.
ROLE_NAMES, STATE_SETS = {}, {}

def role_name(node):
    if node not in ROLE_NAMES:
        ROLE_NAMES[node] = node.get_role_name()
    return ROLE_NAMES[node]

def state_set(node):
    if node not in STATE_SETS:
        STATE_SETS[node] = node.get_state_set()
    return STATE_SETS[node]

def kind(node):
    raw = (role_name(node) or '').title().replace(' ', '')
    return ROLES.get(raw, raw)

# Web content fills container values with object replacement characters, one per embedded child: noise to drop.
EMBEDDED = chr(0xFFFC)

def clean(text):
    return ' '.join((text or '').replace(EMBEDDED, ' ').split())

def lined(text):
    # A document or a box of several lines: each line break shows as a sign, a run of them as the sign with their number.
    def sign(run):
        count = run.group().count('\n')
        return ' \u21b5x%d ' % count if count > 2 else ' \u21b5 ' * count
    return clean(re.sub(r'\n\s*', sign, text))

def quote(text, limit=200):
    # Long values keep their start and their end, where new typing usually lands.
    if len(text) > limit:
        text = text[:limit // 2] + ' ... ' + text[-(limit // 2):]
    return '"' + text.replace('"', "'") + '"'

# Roles whose text or value, if any, is only their label again or the text of what is inside them.
NO_VALUE = set(['Panel', 'Filler', 'ScrollPane', 'Viewport', 'ToolBar', 'Button', 'MenuItem', 'Menu', 'MenuBar', 'Image', 'Icon',
    'Separator', 'Frame', 'Window', 'LayeredPane', 'SplitPane', 'TabList', 'CheckBox', 'RadioButton', 'Grouping'])

def value_of(node):
    # As the app gives it, line breaks included.
    if kind(node) in NO_VALUE:
        return ''
    if isinstance(node, Node):
        return node.value
    try:
        text = node.get_text_iface()
        if text is not None:
            count = Atspi.Text.get_character_count(text)
            if count <= 4000:
                return Atspi.Text.get_text(text, 0, count)
            return Atspi.Text.get_text(text, 0, 2000) + ' ... ' + Atspi.Text.get_text(text, count - 2000, count)
    except Exception:
        pass
    try:
        value = node.get_value_iface()
        if value is not None:
            number = Atspi.Value.get_current_value(value)
            return str(int(number)) if number == int(number) else str(number)
    except Exception:
        pass
    return ''

def states(node):
    out = []
    try:
        s = state_set(node)
        if not s.contains(Atspi.StateType.SENSITIVE):
            out.append('disabled')
        if s.contains(Atspi.StateType.FOCUSED):
            out.append('focused')
        if s.contains(Atspi.StateType.CHECKABLE) or kind(node) in ('CheckBox', 'RadioButton'):
            out.append('checked' if s.contains(Atspi.StateType.CHECKED) else 'unchecked')
        if s.contains(Atspi.StateType.EXPANDABLE):
            out.append('expanded' if s.contains(Atspi.StateType.EXPANDED) else 'collapsed')
        if s.contains(Atspi.StateType.SELECTED):
            out.append('selected')
        if kind(node) == 'Edit' and not s.contains(Atspi.StateType.EDITABLE):
            out.append('read-only')
    except Exception:
        pass
    return ' (' + ', '.join(out) + ')' if out else ''

def showing(node):
    try:
        return state_set(node).contains(Atspi.StateType.SHOWING)
    except Exception:
        return False

# Rectangles inside the window as reported, and how far each is moved back, by element.
BOXES, SHIFTS = {}, {}

def popup_start(node):
    """
    Where the popup of an open GTK 3 menu starts inside the window, for an item in it: the item counts from the popup,
    which opens below an entry of the menu bar and beside an entry of another menu.
    """
    menu = node.parent if isinstance(node, Node) else None
    if menu is None or menu.role != 'menu' or menu.parent is None or kind(node) != 'MenuItem':
        return (0, 0)
    x, y, width, height = inside(menu)
    # The popup's own shadow and border come before its first entry, and nothing says how wide they are.
    first = extents(menu.kids[0], Atspi.CoordType.WINDOW)
    left, top = (x, y + height) if menu.parent.role == 'menu bar' else (x + width, y)
    return (left - first.x, top - first.y + 4)

def menus_of(node):
    """The names of the closed menus around an item, the outermost first."""
    names, above = [], node.parent if isinstance(node, Node) else None
    while above is not None and kind(above) == 'MenuItem':
        names.insert(0, clean(above.get_name()))
        above = above.parent
    return names

def entries_of(node):
    """The names of the entries of a drop-down list, in lower case."""
    entries, stack = [], list(children_of(node))
    while stack:
        entry = stack.pop(0)
        if kind(entry) in ('MenuItem', 'ListItem') and not children_of(entry):
            entries.append(clean(entry.get_name()).lower())
        else:
            stack = list(children_of(entry)) + stack
    return entries

def choose(node, value):
    """Choose the entry with this name in a drop-down list without opening it."""
    entries = entries_of(node)
    selection = real(node).get_selection_iface()
    wanted = clean(value).lower()
    # Behind the first ones a place in this list is not the place in the app's.
    return selection is not None and wanted in entries[:FIRST] and Atspi.Selection.select_child(selection, entries.index(wanted))

def inside(node):
    """The rectangle of a control inside its window, with the offsets GTK 4 counts twice taken out."""
    if node not in BOXES:
        box = extents(node, Atspi.CoordType.WINDOW)
        x, y = popup_start(node)
        BOXES[node] = (x + box.x, y + box.y, box.width, box.height)
    x, y, width, height = BOXES[node]
    dx, dy = SHIFTS.get(node, (0, 0))
    return (x - dx, y - dy, width, height)

def surplus(start, size, parent_start, parent_size):
    # A child no larger than its parent that would stick out past its end: that much of its offset is not real.
    offset = start - parent_start
    return max(0, min(offset, offset + size - parent_size)) if offset > 0 and size <= parent_size else 0

def settle(node, parent):
    """
    GTK 4 adds some margins twice when it reports positions, and hit testing over the bus has the same error. It shows
    where a control as wide as its parent claims to start inside it; everything below that control is off as well.
    """
    if ORIGIN is None or parent is None or not showing(node):
        return
    try:
        inside(node)
        inside(parent)
        (x, y, w, h), (px, py, pw, ph) = BOXES[node], BOXES[parent]
        dx, dy = SHIFTS.get(parent, (0, 0))
        if popup_start(node) != (0, 0):
            return
        SHIFTS[node] = (dx + surplus(x, w, px, pw), dy + surplus(y, h, py, ph))
    except Exception:
        pass

# No screen is that far away, and no control that large.
FAR = 1000000

def absurd(*box):
    # GTK 4 gives a panel it has not laid out random numbers at every read.
    return max(map(abs, box)) > FAR

def far(node):
    try:
        box = extents(node, Atspi.CoordType.WINDOW)
        return absurd(box.x, box.y)
    except Exception:
        return False

def centre(node):
    try:
        s = state_set(node)
        if not s.contains(Atspi.StateType.SHOWING):
            return None
        if ORIGIN is not None:
            x, y, width, height = inside(node)
            if width <= 0 or height <= 0 or absurd(x, y, width, height):
                return None
            return (int(round(ORIGIN[0] + x + width / 2.0)), int(round(ORIGIN[1] + y + height / 2.0)))
        box = extents(node, Atspi.CoordType.SCREEN)
        if box.width <= 0 or box.height <= 0:
            return None
        if absurd(box.x, box.y, box.width, box.height):
            # GTK 3 calls rows scrolled out of view showing, at the lowest number there is.
            return None
        if box.x == 0 and box.y == 0:
            # GTK 4 knows positions inside its window only and reports (0, 0) on screen for every control.
            inner = extents(node, Atspi.CoordType.WINDOW)
            if inner.x != 0 or inner.y != 0:
                return None
        return (int(round(box.x + box.width / 2.0)), int(round(box.y + box.height / 2.0)))
    except Exception:
        return None

def on_screen(node):
    if ORIGIN is not None:
        x, y, width, height = inside(node)
        return (ORIGIN[0] + x, ORIGIN[1] + y, width, height)
    box = extents(node, Atspi.CoordType.SCREEN)
    return (box.x, box.y, box.width, box.height)

def view_beyond(node, point):
    """
    The visible part of the scrolled area a control lies outside of: another control is at its place there. Qt does not
    name such an area; it is a box whose content, larger than itself, covers it from end to end.
    """
    try:
        while isinstance(node, Node) and node.parent is not None and node.parent.parent is not None:
            node, content = node.parent, node
            if kind(node) in ('ComboBox', 'MenuItem'):
                # An open list lies above the area its button is in.
                return None
            if kind(node) not in ('Filler', 'Panel', 'ScrollPane', 'Viewport'):
                continue
            x, y, width, height = on_screen(node)
            if x <= point[0] < x + width and y <= point[1] < y + height or width <= 0 or height <= 0 or absurd(x, y, width, height):
                continue
            left, top, wide, high = on_screen(content)
            if top <= y and top + high >= y + height and high > height or left <= x and left + wide >= x + width and wide > width:
                return (int(x), int(y), int(x + width), int(y + height))
    except Exception:
        pass
    return None

def describe(node):
    name = clean(node.get_name())
    role = kind(node)
    text = value_of(node)
    value, long = clean(text), role in ('Edit', 'Document')
    if role == 'ComboBox' and name and not value and name.lower() in entries_of(node):
        # GTK 3 calls a list by the entry chosen in it.
        name, value = '', name
    line = role
    if name:
        line += ' ' + quote(name)
    if value and value != name:
        line += ' = ' + quote(lined(text) if long else value, 2000 if long else 200)
    point = centre(node)
    if point is not None:
        line += ' @(' + str(point[0]) + ',' + str(point[1]) + ')'
        if view_beyond(node, point):
            line += ' (scrolled out of view)'
        if role == 'MenuItem' and not name:
            # GTK 4 menus name none of their items: the caller reads the names off the screen, inside this size.
            try:
                box = inside(node) if ORIGIN is not None else None
                line += ' {' + str(box[2]) + 'x' + str(box[3]) + '}' if box else ''
            except Exception:
                pass
    return line + states(node), bool(name or value or role in CONTROLS)

def accessible_id(node):
    try:
        return node.get_accessible_id() or ''
    except Exception:
        return ''

def frame_of(pid, title):
    desktop = Atspi.get_desktop(0)
    other = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        try:
            if app is None:
                continue
            if app.get_process_id() != pid:
                # A sandboxed app or a terminal's server has another process id: its window is known by its title.
                if title and other is None:
                    for j in range(min(app.get_child_count(), 50)):
                        child = app.get_child_at_index(j)
                        if child is not None and (child.get_name() or '') == title:
                            other = child
                continue
        except Exception:
            continue
        frames = [app.get_child_at_index(j) for j in range(app.get_child_count())]
        frames = [f for f in frames if f is not None]
        if frames:
            return pick(frames, title)
    return other

def repeats(node, owner):
    """Whether this part of a control only says again what the control around it says: its label, icon or inner button."""
    if not owner:
        return False
    role = kind(node)
    if role == 'Image':
        return True
    if role not in ('Text', 'Button'):
        return False
    return (clean(node.get_name()) or (clean(value_of(node)) if role == 'Text' else '')) == owner

def walk(frame):
    """Every useful element with its depth, in the order of the numbers all modes share."""
    global ORDER
    start, numbered, stack, visited = time.time(), [], [(frame, 0, None, '', False)], 0
    while stack and visited < 4000 and time.time() - start < 8:
        node, depth, parent, owner, late = stack.pop()
        late = late or node in LATE
        if isinstance(node, Node) and not node.role:
            continue
        visited += 1
        try:
            settle(node, parent)
            line, useful = describe(node)
            if node is not frame and useful and not repeats(node, owner):
                numbered.append((node, depth, line, late))
            if kind(node) in CONTROLS and kind(node) != 'Document':
                owner = clean(node.get_name()) or owner
            # A web page that is not showing (a browser's background tab) can hold thousands of elements: it is listed
            # but not walked, so the window's own controls fit in the walk.
            if kind(node) == 'Document' and node is not frame and not showing(node):
                continue
            for child in reversed([c for c in children_of(node) if c is not None]):
                stack.append((child, depth + 1, node, owner, late))
        except Exception:
            continue
    # Which entries are in view changes with every scroll, so they come last and leave the other numbers alone.
    ORDER = sorted(range(len(numbered)), key=lambda i: numbered[i][3])
    return [numbered[i][:3] for i in ORDER], bool(stack)

def element(numbered, index):
    if index < 1 or index > len(numbered):
        sys.exit('element [' + str(index) + '] is unknown for this window; read the window or find the element first')
    return numbered[index - 1][0]

def run_action(node, names):
    try:
        action = node.get_action_iface()
        if action is None:
            return False
        for i in range(Atspi.Action.get_n_actions(action)):
            # get_name gives the untranslated name; older AT-SPI has only the deprecated get_action_name.
            label = getattr(Atspi.Action, 'get_name', None) or Atspi.Action.get_action_name
            if (label(action, i) or '').lower() in names:
                return Atspi.Action.do_action(action, i)
    except Exception:
        return False
    return False

def main():
    global FRAME
    mode, pid, title = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    frame = fast_frame(pid, title) or frame_of(pid, title)
    if frame is None:
        sys.exit('no accessible window for this process; the app may not expose accessibility')
    FRAME = frame
    set_origin(frame)
    numbered, more = walk(frame)
    if mode == 'read':
        # Toolkits such as GTK expose every closed menu's items too; a read lists what is on screen (keeping the
        # shared numbers) so the window's own controls are not crowded out. A tree that marks nothing as showing
        # is listed whole.
        visible = set(index for index, (node, depth, line) in enumerate(numbered, 1) if showing(node) and not far(node))
        hidden = len(numbered) - len(visible) if visible else 0
        out, seen, size = [], set(), 0
        for index, (node, depth, line) in sorted(enumerate(numbered, 1), key=lambda row: ORDER[row[0] - 1]):
            if visible and index not in visible:
                continue
            if line in seen:
                continue
            seen.add(line)
            row = '  ' * min(depth, 8) + '[' + str(index) + '] ' + line
            if len(out) >= 300 or size + len(row) > 8000:
                more = True
                break
            out.append(row)
            size += len(row) + 1
        if more:
            out.append('... more elements were not read')
        if CUT:
            out.append('... entries of a long list that are out of view were not read; scrolling it changes the numbers of its entries')
        if hidden:
            out.append('(' + str(hidden) + ' more controls are hidden, such as the items of closed menus; open the menu, or find them by name)')
        print('\n'.join(out))
    elif mode == 'find':
        name, role, wanted_id, limit = clean(sys.argv[4]).lower(), sys.argv[5].strip().lower(), sys.argv[6].strip(), int(sys.argv[7])
        same, partial, unnamed = [], [], []
        for index, (node, depth, line) in enumerate(numbered, 1):
            if role and kind(node).lower() != role and (role_name(node) or '').replace(' ', '').lower() != role:
                continue
            if wanted_id and accessible_id(node) != wanted_id:
                continue
            own = clean(node.get_name()).lower()
            if not name or own == name:
                same.append((index, line))
            elif name in own or name in clean(value_of(node)).lower():
                partial.append((index, line))
            elif not own and kind(node) == 'MenuItem' and showing(node):
                unnamed.append((index, line))
        rows = ['=[' + str(i) + '] ' + l for i, l in same] + ['~[' + str(i) + '] ' + l for i, l in partial]
        print('\n'.join(rows[:limit] + ['?[' + str(i) + '] ' + l for i, l in unnamed] + ([] if AWAY is None else ['AWAY ' + str(AWAY)])))
    elif mode == 'text':
        node, start, end = element(numbered, int(sys.argv[4])), int(sys.argv[5]), int(sys.argv[6])
        if (role_name(node) or '').lower() == 'password text':
            sys.exit('element [' + sys.argv[4] + '] holds a password, which is not read')
        fast = isinstance(node, Node)
        source = None if fast else node.get_text_iface()
        if fast:
            total = BUS.one((node.ref, PROPS, 'Get', ('(ss)', (TEXT, 'CharacterCount'))))
        else:
            total = None if source is None else Atspi.Text.get_character_count(source)
        if total is None:
            sys.exit('element [' + sys.argv[4] + '] has no text to read in parts')
        start, end = min(start, total), min(end, total)
        text = BUS.one((node.ref, TEXT, 'GetText', ('(ii)', (start, end)))) if fast else Atspi.Text.get_text(source, start, end)
        if text is None:
            sys.exit('element [' + sys.argv[4] + '] did not give its text; read the window again')
        print(json.dumps([numbered[int(sys.argv[4]) - 1][2], total, text]))
    elif mode == 'point':
        node = element(numbered, int(sys.argv[4]))
        point = centre(node) or reveal(node)
        if point is None:
            if showing(node):
                sys.exit('element [' + sys.argv[4] + '] has no screen position (the app reports positions inside its window only); press it with invoke')
            menus = menus_of(node)
            sys.exit('element [' + sys.argv[4] + '] is off screen or hidden; scroll it into view or expand its parent first'
                + (' (in the closed menu ' + ' > '.join(menus) + ')' if menus and all(menus) else ''))
        print(' '.join(map(str, point + (view_beyond(node, point) or ()))))
    elif mode == 'act':
        index, action, value = int(sys.argv[4]), sys.argv[5], sys.argv[6]
        node = element(numbered, index)
        fallback = centre(node)
        click = 'CLICK ' + str(fallback[0]) + ' ' + str(fallback[1]) if fallback else None
        listed = node
        if isinstance(node, Node) and action in ('invoke', 'toggle', 'expand', 'collapse', 'select') and gtk3(node):
            if click is None:
                sys.exit('element [' + str(index) + '] is off screen or hidden; open its menu or scroll to it first, then click it')
            print(click)
            return
        node = real(node)
        done = False
        if action == 'invoke':
            done = run_action(node, ('click', 'press', 'activate', 'jump', 'toggle', 'open'))
        elif action == 'toggle':
            done = run_action(node, ('toggle', 'click', 'press', 'activate'))
        elif action in ('expand', 'collapse'):
            done = run_action(node, ('expand or contract', 'expand or collapse', action, 'open' if action == 'expand' else 'close'))
        elif action == 'select':
            try:
                parent = node.get_parent()
                selection = parent.get_selection_iface() if parent is not None else None
                if selection is not None:
                    done = Atspi.Selection.select_child(selection, node.get_index_in_parent())
            except Exception:
                done = False
            done = done or run_action(node, ('select', 'click', 'activate'))
        elif action == 'set_value':
            try:
                editable = node.get_editable_text_iface()
                if kind(listed) == 'ComboBox' and editable is None:
                    done = choose(listed, value)
                elif kind(listed) == 'Spinner' and node.get_value_iface() is not None:
                    # A text put into a number box shows, but the app goes on with the old number.
                    done = Atspi.Value.set_current_value(node.get_value_iface(), float(value))
                elif editable is not None:
                    done = Atspi.EditableText.set_text_contents(editable, value)
                else:
                    number = node.get_value_iface()
                    if number is not None:
                        done = Atspi.Value.set_current_value(number, float(value))
            except Exception:
                done = False
            if not done:
                if fallback is None:
                    sys.exit('element [' + str(index) + '] takes no direct value and is not on screen')
                print('TYPE ' + str(fallback[0]) + ' ' + str(fallback[1]))
                return
        elif action == 'focus':
            try:
                done = Atspi.Component.grab_focus(node.get_component_iface())
            except Exception:
                done = False
        else:
            sys.exit('unknown element action ' + action)
        if not done:
            if click is None:
                sys.exit('element [' + str(index) + '] does not support ' + action + ' and is not on screen')
            print(click)
            return
        time.sleep(0.15)
        STATE_SETS.clear()
        try:
            if isinstance(listed, Node):
                refresh(listed)
            else:
                BOXES.clear()
            line, useful = describe(listed)
        except Exception:
            line = ''
        print(line or 'done; the element is gone now (a dialog or menu may have closed)')
    else:
        sys.exit('unknown mode ' + mode)

main()
`

/** What {@link ATSPI_CONTROLS} is asked to do. */
export type AtspiMode = 'read' | 'find' | 'point' | 'act' | 'text'

/** The script as it is sent, with small indents and without comments and empty lines: a command line has a limited length. */
const CONTROLS_CODE = ATSPI_CONTROLS.replace(/^[ \t]*#.*\n/gmu, '').replace(/^[ \t]*"""[^"]*"""\n/gmu, '').replace(/\n{2,}/gu, '\n')
  .replace(/^(?: {4})+/gmu, indent => ' '.repeat(indent.length / 4))

/**
 * Arguments for `python3 -c ATSPI_CONTROLS` in one mode.
 * @param mode - read, find, point, act or text.
 * @param pid - process id of the window's app.
 * @param title - the window's title, which picks its frame.
 * @param rest - the mode's own arguments.
 * @returns the arguments after `python3`.
 */
export function atspiArgs(mode: AtspiMode, pid: number, title: string, ...rest: readonly string[]): string[] {
  return ['-W', 'ignore', '-c', CONTROLS_CODE, mode, String(pid), title, ...rest]
}

/**
 * Python for the focused text field of a process's active window: `read <pid>` prints `TEXT <json>` with its text,
 * `insert <pid> <text>` puts the text at its caret and prints `INSERTED <json>` with the text after; either prints
 * `NONE` without such a field. This goes through the accessibility bus, so it needs none of the remote interaction
 * permission GNOME asks for before it lets simulated keys through.
 */
export const ATSPI_FOCUSED_TEXT = String.raw`
import gi, json, sys
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

def focused(node, depth):
    if node is None or depth > 30:
        return None
    try:
        if node.get_state_set().contains(Atspi.StateType.FOCUSED) and node.get_editable_text_iface() is not None:
            return node
        for i in range(min(node.get_child_count(), 300)):
            found = focused(node.get_child_at_index(i), depth + 1)
            if found is not None:
                return found
    except Exception:
        return None
    return None

def field(pid):
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None or app.get_process_id() != pid:
            continue
        for j in range(app.get_child_count()):
            frame = app.get_child_at_index(j)
            if frame is not None and frame.get_state_set().contains(Atspi.StateType.ACTIVE):
                node = focused(frame, 0)
                if node is not None:
                    return node
    return None

def text_of(node):
    t = node.get_text_iface()
    return Atspi.Text.get_text(t, 0, Atspi.Text.get_character_count(t))

mode, pid = sys.argv[1], int(sys.argv[2])
node = field(pid)
if node is None:
    print('NONE')
elif mode == 'read':
    print('TEXT ' + json.dumps(text_of(node)))
elif mode == 'insert':
    value = sys.argv[3]
    caret = max(0, Atspi.Text.get_caret_offset(node.get_text_iface()))
    if Atspi.EditableText.insert_text(node.get_editable_text_iface(), caret, value, len(value.encode('utf-8'))):
        print('INSERTED ' + json.dumps(text_of(node)))
    else:
        print('NONE')
`

/**
 * Python that prints `PROMPT <title>` for each window the desktop portal is showing (GNOME's prompt to allow remote
 * interaction among them), or `NONE`. While GNOME shows that prompt, simulated input is held, then delivered to
 * whatever window has focus once the person answers.
 */
export const PORTAL_PROMPT = String.raw`
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi
desktop = Atspi.get_desktop(0)
found = []
for i in range(desktop.get_child_count()):
    app = desktop.get_child_at_index(i)
    try:
        if app is None or not (app.get_name() or '').startswith('xdg-desktop-portal'):
            continue
        for j in range(app.get_child_count()):
            window = app.get_child_at_index(j)
            if window is not None and window.get_state_set().contains(Atspi.StateType.SHOWING):
                found.append(window.get_name() or 'a permission prompt')
    except Exception:
        continue
print('\n'.join('PROMPT ' + name for name in found) if found else 'NONE')
`
