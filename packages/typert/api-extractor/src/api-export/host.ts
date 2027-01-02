/** Public declarations understood by the Host API map. Export names are the scanner's fixed roles. */
export type {
  Context as SERVICE,
  Events as EVENT,
  EventsService as EVENT_SERVICE,
  ComponentRegistry as REGISTRY_SERVICE,
  Service as SERVICE_PROVIDER,
} from '@hackdevcode/cordis'

export type { TypertRemoteService as REMOTE_SERVICE } from '@hackdevcode/dsh-typert-protocol'
