/** Localized labels of the Slot inspector and its DOM tools. */

export const NS = 'slotInspector' as const
/** English labels checked against the Chinese dictionary. */
export const en: Record<keyof typeof en, string> = {
  'tab.title': 'Slots',
  'tree.label': 'Slot tree',
  'tree.empty': 'No slots',
  'tree.expand': 'Expand',
  'tree.collapse': 'Collapse',
  'tree.factory': 'Factory',
  'tree.resize': 'Resize the tree and properties panes',
  'tree.registeredShort': 'reg',
  'tree.instancesShort': 'inst',
  'tree.registeredTitle': 'Registered entries: {count}',
  'tree.instancesTitle': 'Instances: {count}',
  'action.pick': 'Select a slot in the page',
  'action.boxes': 'Show all slot bounds',
  'action.reveal': 'Scroll to and highlight this DOM occurrence',
  'picker.instructions': 'Move over the page and click a slot; Esc cancels.',
  'status.notMounted': 'This slot renders no DOM occurrence.',
  'details.title': 'Properties',
  'details.empty': 'Select a slot or factory in the tree or the page to inspect it.',
  'details.declaration': 'Declaration',
  'details.dom': 'DOM',
  'details.kind': 'Kind',
  'details.scope': 'Scope',
  'details.declaredBy': 'Declared by',
  'details.registrant': 'Registrant',
  'details.children': 'Child slots',
  'details.occupants': 'Occupants',
  'details.noOccupants': 'No registrations',
  'details.notRendered': 'No rendered DOM occurrence',
  'details.active': 'Active',
  'details.shadowed': 'Shadowed',
  'details.order': 'order',
  'details.priority': 'priority',
  'details.slot': 'Slot',
  'details.factory': 'Factory',
  'details.id': 'ID',
  'details.key': 'Key',
  'details.plugin': 'Plugin',
  'details.ownerModule': 'Render owner',
  'details.module': 'Module',
  'details.renderProps': 'Render props',
  'details.entry': 'Entry',
  'details.noEntry': 'No rendered registration',
  'details.runtimeUnavailable': 'Runtime data is unavailable for this DOM occurrence',
}
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Copy owned by the Slot inspector tab. */
    slotInspector: keyof typeof en
  }
}
