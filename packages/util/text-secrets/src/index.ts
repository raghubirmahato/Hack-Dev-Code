/**
 * Recognizes credentials in text by their published formats. Uses only JavaScript built-ins, so it
 * runs in a browser and in Node; scanning state lives in the `CredentialScanner` a caller creates.
 * @see [Use this package](../README.md#use-this-package)
 * @module @hackdevcode/dsh-util-text-secrets
 */
export { CredentialScanner, type CredentialKind } from './credential-scanner.ts'
