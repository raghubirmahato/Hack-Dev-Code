"""Test stand-in for gi.repository.Atspi.

The accessible tree comes from the JSON file named by FAKE_ATSPI_TREE: a list of applications, each
{"pid": n, "children": [frame, ...]}, where a node is {"name", "role", "text"?, "value"?, "states": [...],
"box": [x, y, w, h]?, "actions": [...]?, "editable"?, "selectable"?, "id"?, "children": [...]}. Every operation
that changes the app is appended as one line to the file named by FAKE_ATSPI_LOG.

With FAKE_ATSPI_BUS set there are Gio and GLib too, and the accessibility bus answers from the same tree; without it
they cannot be imported, as where the bus cannot be reached.
"""

import json
import os


def _log(line):
    with open(os.environ['FAKE_ATSPI_LOG'], 'a', encoding='utf-8') as handle:
        handle.write(line + '\n')


class _States:
    def __init__(self, names):
        self.names = set(names)

    def contains(self, state):
        return state in self.names


class _Box:
    def __init__(self, box):
        self.x, self.y, self.width, self.height = box


class Node:
    def __init__(self, data, parent=None, index=0):
        self.data = data
        self.parent = parent
        self.index = index
        self.children = [Node(child, self, i) for i, child in enumerate(data.get('children', []))]

    def get_name(self):
        return self.data.get('name', '')

    def get_role_name(self):
        return self.data.get('role', 'filler')

    def get_process_id(self):
        return self.data.get('pid', 0)

    def get_child_count(self):
        return len(self.children)

    def get_child_at_index(self, index):
        return self.children[index] if index < len(self.children) else None

    def get_parent(self):
        return self.parent

    def get_index_in_parent(self):
        return self.index

    def get_accessible_id(self):
        return self.data.get('id', '')

    def get_state_set(self):
        return _States(self.data.get('states', []))

    def get_text_iface(self):
        return self if 'text' in self.data else None

    def get_value_iface(self):
        return self if 'value' in self.data else None

    def get_component_iface(self):
        return self

    def get_action_iface(self):
        return self if self.data.get('actions') else None

    def get_selection_iface(self):
        return self if self.data.get('selectable') else None

    def get_editable_text_iface(self):
        return self if self.data.get('editable') else None


class _Enum(str):
    """A name that also has a number, as the bus wants it."""

    def __new__(cls, name, number):
        made = super().__new__(cls, name)
        made.number = number
        return made

    def __int__(self):
        return self.number


class StateType:
    SENSITIVE = _Enum('sensitive', 0)
    FOCUSED = _Enum('focused', 1)
    CHECKABLE = _Enum('checkable', 2)
    CHECKED = _Enum('checked', 3)
    EXPANDABLE = _Enum('expandable', 4)
    EXPANDED = _Enum('expanded', 5)
    SELECTED = _Enum('selected', 6)
    EDITABLE = _Enum('editable', 7)
    ACTIVE = _Enum('active', 8)
    SHOWING = _Enum('showing', 40)


class CoordType:
    SCREEN = _Enum('screen', 0)
    WINDOW = _Enum('window', 1)


class Role:
    INVALID, UNKNOWN, EXTENDED = 0, 67, 75


class Text:
    @staticmethod
    def get_character_count(node):
        return len(node.data['text'])

    @staticmethod
    def get_text(node, start, end):
        return node.data['text'][start:end]


class Value:
    @staticmethod
    def get_current_value(node):
        return node.data['value']

    @staticmethod
    def set_current_value(node, value):
        _log('set_current_value ' + node.get_name() + ' ' + str(value))
        node.data['value'] = value
        return True


class Component:
    @staticmethod
    def get_extents(node, coord):
        # GTK 4 nodes give "window_box" inside their window and (0, 0) on screen.
        if coord == CoordType.WINDOW and 'window_box' in node.data:
            return _Box(node.data['window_box'])
        return _Box(node.data.get('box', [0, 0, 0, 0]))

    @staticmethod
    def grab_focus(node):
        _log('grab_focus ' + node.get_name())
        return True


class Action:
    @staticmethod
    def get_n_actions(node):
        return len(node.data['actions'])

    @staticmethod
    def get_action_name(node, index):
        return node.data['actions'][index]

    @staticmethod
    def do_action(node, index):
        _log('do_action ' + node.get_name() + ' ' + node.data['actions'][index])
        if node.data['actions'][index] == 'toggle':
            states = node.data.setdefault('states', [])
            if 'checked' in states:
                states.remove('checked')
            else:
                states.append('checked')
        return True


class Selection:
    @staticmethod
    def select_child(node, index):
        _log('select_child ' + node.get_name() + ' ' + str(index))
        return True


class EditableText:
    @staticmethod
    def set_text_contents(node, text):
        _log('set_text_contents ' + node.get_name() + ' ' + text)
        node.data['text'] = text
        return True


class _Atspi:
    StateType = StateType
    CoordType = CoordType
    Role = Role
    Text = Text
    Value = Value
    Component = Component
    Action = Action
    Selection = Selection
    EditableText = EditableText

    @staticmethod
    def get_desktop(index):
        with open(os.environ['FAKE_ATSPI_TREE'], encoding='utf-8') as handle:
            apps = json.load(handle)
        return Node({'name': 'desktop', 'children': apps})


Atspi = _Atspi()


class _Reply:
    def __init__(self, value):
        self.value = value

    def unpack(self):
        return (self.value,)


class _Connection:
    """The accessibility bus over the tree: an element's address is its app's process id and the path of places to it."""

    def __init__(self):
        self.desktop = _Atspi.get_desktop(0)

    def call_sync(self, *_args):
        return _Reply('fake:')

    def call(self, name, path, interface, method, args, _type, _flags, _wait, _cancel, done, data):
        done(self, (name, path, interface, method, args), data)

    def call_finish(self, asked):
        return _Reply(self._answer(*asked))

    def _refs(self, node, path):
        return [(':' + str((child if path == '' else _app(child)).get_process_id()), path + '/' + str(i)) for i, child in enumerate(node.children)]

    def _answer(self, name, path, interface, method, args):
        if method == 'GetConnectionUnixProcessID':
            return int(args[0][1:])
        if path == '/org/a11y/atspi/accessible/root':
            return self._refs(self.desktop, '')
        node = self.desktop
        for place in path.split('/')[1:]:
            node = node.children[int(place)]
        if method == 'GetChildren':
            return self._refs(node, path)
        if method == 'GetRole':
            return Role.EXTENDED
        if method == 'GetRoleName':
            return node.get_role_name()
        if method == 'GetState':
            states = node.get_state_set()
            bits = sum(1 << int(s) for s in vars(StateType).values() if isinstance(s, _Enum) and states.contains(s))
            return [bits & 0xFFFFFFFF, bits >> 32]
        if method == 'GetExtents':
            box = Component.get_extents(node, CoordType.SCREEN if args[0] == 0 else CoordType.WINDOW)
            return (box.x, box.y, box.width, box.height)
        if method == 'GetText':
            return node.data['text'][args[0]:args[1]]
        if method == 'Get':
            return {'Name': node.get_name, 'AccessibleId': node.get_accessible_id, 'CharacterCount': lambda: len(node.data['text']),
                    'CurrentValue': lambda: node.data['value']}[args[1]]()
        raise ValueError('unknown method ' + method)


def _app(node):
    while node.parent.parent is not None:
        node = node.parent
    return node


if os.environ.get('FAKE_ATSPI_BUS'):
    class GLib:
        class MainLoop:
            def run(self):
                pass

            def quit(self):
                pass

        @staticmethod
        def Variant(_signature, value):
            return value

    class Gio:
        class BusType:
            SESSION = 2

        class DBusConnectionFlags:
            AUTHENTICATION_CLIENT, MESSAGE_BUS_CONNECTION = 1, 8

        class DBusCallFlags:
            NO_AUTO_START = 1

        class DBusConnection:
            @staticmethod
            def new_for_address_sync(*_args):
                return _Connection()

        @staticmethod
        def bus_get_sync(*_args):
            return _Connection()
