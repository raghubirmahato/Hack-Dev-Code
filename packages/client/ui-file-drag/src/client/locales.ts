
/** English file drag failure copy. */
export const en = { failed: 'Drag failed. Try again.' } satisfies Record<keyof typeof en, string>
declare module '@hackdevcode/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** File transfer failure feedback. */
    fileDrag: keyof typeof en
  }
}
