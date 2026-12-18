/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @hackdevcode/dsh-tool-skill
 */

import type {} from '@hackdevcode/dsh-working-directory'
import type {} from '@hackdevcode/dsh-exec-host-policy'
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import type { Agent, PreStepDecision } from '@hackdevcode/dsh-agent'
import { defineTool, loadedGroupsLine, ToolArgsError, type PostToolDecision } from '@hackdevcode/dsh-tools'
import { createUserMessage } from '@hackdevcode/dsh-llm'
import { SessionSeq, type UserMessage } from '@hackdevcode/dsh-session'
import {
  escapeText,
  isModelInvocable,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  SkillError,
  type SkillInvocationSource,
  type SkillResourceBase,
  type SkillSummary,
  type SkillViewOptions,
} from '@hackdevcode/dsh-skill'
import { matchesSkillGlobs } from './glob.ts'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'workingDirectory']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Some discovery failed; entries contain only skills found in this observation. Absence means complete. */
  readonly incomplete?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly SkillCatalogEntry[]
}

/** One published catalog line: the skill's name, its description and, when the skill declares one, its routing hint. */
export interface SkillCatalogEntry {
  readonly name: string
  readonly description: string
  /** The skill's `whenToUse` guidance, normalized and truncated like the description. */
  readonly whenToUse?: string
}

/**
 * Durable source for a glob-triggered skill activation notice attached to a
 * matching file tool result.
 */
export interface SkillActivationSource {
  readonly kind: 'skill-activation'
  readonly form: 'notice'
  /** Matched model-invocable skill names activated by this file tool call. */
  readonly names: readonly string[]
  /** Workspace-relative POSIX path of the matched file. */
  readonly path: string
  /** Compact summary for transcript consumers. */
  readonly summary: string
}

declare module '@hackdevcode/dsh-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
    'skill-activation': SkillActivationSource
  }
}

/**
 * One lookup's options, with the host-switch decision its filter and rendering both use.
 * @property switchable - whether the agent's model can run tool calls on more than one machine.
 */
interface SkillLookup extends SkillViewOptions {
  readonly switchable: boolean
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map((skill) => {
    const whenToUse = skill.whenToUse === undefined ? '' : catalogDescription(skill.whenToUse, descriptionMaxLength)
    return {
      name: skill.name,
      description: catalogDescription(skill.description, descriptionMaxLength),
      ...whenToUse === '' ? {} : { whenToUse },
    }
  })
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /** Exact skill names omitted from this tool's catalog, named loads and user invocations. */
  excludedSkills?: string[]
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  excludedSkills: z.array(z.string()).default([]),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)

  const excludedSkills = new Set(config.excludedSkills)
  for (const name of excludedSkills) {
    if (!isSkillName(name)) throw new RangeError(`invalid excluded skill name "${name}"`)
  }

  // Per-session set of skills already hinted (or loaded) so glob activation
  // fires at most once per skill per session without module-global state.
  const activatedBySession = new WeakMap<Agent['session'], Set<string>>()
  function activatedSet(session: Agent['session']): Set<string> {
    let set = activatedBySession.get(session)
    if (set === undefined) {
      set = new Set<string>()
      activatedBySession.set(session, set)
    }
    return set
  }

  // Project skills come from the checkout the agent's tool calls target. The agent is its own scope
  // key, so the lookup resolves the layered registry exactly as this agent's composition sees it. The
  // host-switch decision is taken once, so a list recorded while the lookup awaits changes neither the filter
  // nor the rendered directory of its results.
  const lookupFor = async (agent: Agent, signal: AbortSignal): Promise<SkillLookup> => {
    const canSwitch = ctx.get('execHostPolicy')?.canSwitchHosts(agent.session)
    // Without the service nothing reports a switch, so no host is treated as the agent's only machine.
    const switchable = canSwitch === true
    const hostIsOnlyMachine = canSwitch === false
    const host = ctx.workingDirectory.host(agent.session)
    if (host === undefined) return { cwd: await ctx.workingDirectory.ensure(agent, signal), switchable, signal, scope: agent }
    return { cwd: host.cwd, host: host.id, hostIsOnlyMachine, switchable, signal, scope: agent }
  }

  // On an agent's only machine, a skill qualifies when its resources are in a directory on that host or at a URL,
  // or when it has no resource base.
  const usable = (lookup: SkillViewOptions, skill: SkillSummary): boolean => {
    if (lookup.host === undefined || lookup.hostIsOnlyMachine !== true) return true
    const base = skill.resourceBase
    return base === undefined || base.kind === 'url' || (base.kind === 'directory' && base.host === lookup.host)
  }

  // A base directory names its host only while the agent's model can switch hosts; one without a host is on this machine.
  const located = (base: SkillResourceBase | undefined, lookup: SkillLookup): { resourceBase?: SkillResourceBase } => {
    if (base === undefined) return {}
    if (base.kind !== 'directory') return { resourceBase: { ...base } }
    const execHostPolicy = ctx.get('execHostPolicy')
    if (!lookup.switchable || execHostPolicy === undefined) return { resourceBase: { kind: 'directory', path: base.path } }
    return { resourceBase: { kind: 'directory', path: base.path, host: base.host ?? execHostPolicy.localAlias } }
  }

  const skillTool = defineTool({
    name: 'skill',
    host: 'independent',
    description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                  host: { type: 'string' },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
          toolGroups: { type: 'array', items: { type: 'string' } },
        },
      },
      // The loaded-groups line lets a resumed conversation load the skill's tool groups again.
      render: (_args, value) => [{
        type: 'text',
        text: value.toolGroups === undefined || value.toolGroups.length === 0
          ? renderSkillContent(value)
          : `${renderSkillContent(value)}\n\n${loadedGroupsLine(value.toolGroups)}`,
      }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new ToolArgsError([`invalid skill name "${args.name}"`])
      }
      const lookup = exec.agent === undefined ? { signal: exec.signal, switchable: false } : await lookupFor(exec.agent, exec.signal)
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name && usable(lookup, skill))
      if (!summary || excludedSkills.has(args.name)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(summary)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill || !usable(lookup, skill)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(skill)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      if (exec.agent !== undefined) activatedSet(exec.agent.session).add(skill.name)
      // A skill that needs tool groups brings them, from the agent's next step.
      const required = skill.requires?.toolGroups ?? []
      const toolGroups = exec.agent === undefined || required.length === 0 ? [] : ctx.tools.loadGroups(exec.agent, required)
      return {
        name: skill.name,
        provider: skill.provider,
        ...located(skill.resourceBase, lookup),
        content: skill.content,
        ...toolGroups.length === 0 ? {} : { toolGroups },
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)
  ctx.tools.recordsGroupLoads(skillTool.name)

  // User-explicit skill invocation: a claimed user message whose first line
  // starts with `/<name>` naming a user-invocable skill is a deterministic
  // load gesture. The rendered body enters this step as injected
  // instructions context appended after every other injection — background
  // first (workspace rules, runtime policy, the catalog), the material the
  // model must act on last, closest to its answer. Registration order makes
  // that placement deterministic: this listener registers before the catalog
  // listener, so the waterfall hands it the catalog-bearing list to extend.
  // Only `source.kind === 'user'` messages are scanned — external text
  // cannot forge the gesture — and a token naming no user-invocable skill
  // stays ordinary prose (the command registry is a different closed
  // namespace, resolved client-side before a line ever becomes a prompt).
  // This is the only entry point for `disable-model-invocation` skills; the
  // catalog and the `skill` tool below never see them.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const names = invokedSkillNames(messages).filter(name => !excludedSkills.has(name))
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Unknown names and user-disabled skills stay plain prose: the
      // gesture was never a claim this boundary recognizes. The check sits
      // on the loaded definition — the single lookup that produces what is
      // actually injected.
      if (skill === undefined || !isUserInvocable(skill) || !usable(lookup, skill)) continue
      activatedSet(agent.session).add(skill.name)
      if (skill.requires !== undefined) ctx.tools.loadGroups(agent, skill.requires.toolGroups)
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent({ ...skill, ...located(skill.resourceBase, lookup) }) }],
        source,
      }))
    }
    if (injections.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injections] }
  })

  // Register after the tool so reverse teardown removes guidance first. The listener shares the
  // tool's registration scope: every Agent under it receives the catalog, including one whose
  // scope restricts or shadows the tool.
  ctx.on('agent/pre-step', async (
    { agent, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const snapshot = await ctx.skills.snapshot(lookup)
    signal.throwIfAborted()
    const skills = snapshot.skills.filter(skill => isModelInvocable(skill) && !excludedSkills.has(skill.name) && usable(lookup, skill))
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const incomplete = !snapshot.complete
    const digest = digestCatalogEntries(entries, incomplete)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)
    if (history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries, existing.incomplete) === digest) return decision
    if (!history.published && skills.length === 0 && !incomplete) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    const catalog = history.published
      ? renderCatalogUpdate(entries, incomplete)
      : renderCatalogMessage(entries, incomplete)
    return {
      ...decision,
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })

  // Glob-triggered skill activation: when a successful file read/edit/write
  // tool call targets a workspace file matching one or more model-invocable
  // skills' `activation.globs`, attach one additional context notice telling
  // the model to load them via the `skill` tool (at most once per skill per session).
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const downstream = await next()
    if (downstream.kind === 'block' || result.isError || exec.agent === undefined || exec.signal.aborted) {
      return downstream
    }
    if (!FILE_ACTIVATION_TOOLS.has(exec.name.toLowerCase())) return downstream
    const rawPath = extractFilePath(exec.arguments)
    if (rawPath === undefined) return downstream
    const lookup = await lookupFor(exec.agent, exec.signal)
    const relativePath = lookup.cwd === undefined ? undefined : workspaceRelativePosixPath(lookup.cwd, rawPath)
    if (relativePath === undefined) return downstream
    const skills = await ctx.skills.list(lookup)
    const activated = activatedSet(exec.agent.session)
    const matched: SkillSummary[] = []
    for (const skill of skills) {
      if (!isModelInvocable(skill) || excludedSkills.has(skill.name) || !usable(lookup, skill)) continue
      const globs = skill.activation?.globs
      if (globs === undefined || globs.length === 0) continue
      if (activated.has(skill.name)) continue
      if (matchesSkillGlobs(relativePath, globs)) matched.push(skill)
    }
    if (matched.length === 0) return downstream
    for (const skill of matched) activated.add(skill.name)
    const notice = renderActivationNotice(matched, relativePath)
    return {
      ...downstream,
      additionalContexts: [...downstream.additionalContexts ?? [], notice],
    }
  })
}

const FILE_ACTIVATION_TOOLS = new Set([
  'read',
  'read_file',
  'edit',
  'edit_file',
  'write',
  'write_file',
  'multi_edit',
  'multiedit',
  'multi-edit',
  'str_replace_editor',
])

function extractFilePath(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  let raw: string | undefined
  if (typeof record.file_path === 'string') raw = record.file_path
  else if (typeof record.path === 'string') raw = record.path
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function workspaceRelativePosixPath(cwd: string, rawPath: string): string | undefined {
  const resolvedCwd = resolve(cwd)
  const resolvedTarget = resolve(resolvedCwd, rawPath)
  const rel = relative(resolvedCwd, resolvedTarget)
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  return rel.split(sep).join('/')
}

function renderActivationNotice(skills: readonly SkillSummary[], relativePath: string): UserMessage {
  const names = skills.map(skill => skill.name)
  const safePath = escapeText(relativePath)
  const body = skills.length === 1
    ? `Skill \`${names[0]}\` applies to \`${safePath}\`. `
      + `Call the \`skill\` tool with name \`${names[0]}\` to load its full instructions before continuing work on this file.`
    : `The following skills apply to \`${safePath}\`: ${names.map(name => `\`${name}\``).join(', ')}. `
      + 'Call the `skill` tool to load each applicable skill\'s full instructions before continuing work on this file.'
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        body,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-activation',
      form: 'notice',
      names,
      path: relativePath,
      summary: names.join(', '),
    },
  })
}

function renderCatalogMessage(entries: SkillCatalogSource['entries'], incomplete: boolean): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        entries.length === 0
          ? 'No skills could be confirmed in this discovery attempt.'
          : 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        entries.length === 0
          ? 'Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.'
          : "Before acting on a task, check this list. If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions, including loading any tool groups they name. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries'], incomplete: boolean): UserMessage {
  const availability = entries.length === 0
    ? [
      incomplete
        ? 'No skills could be confirmed in this discovery attempt. Do not use names from earlier skill catalogs.'
        : 'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        incomplete
          ? 'Skill discovery is incomplete. This catalog of currently available skills replaces every earlier available-skills list in this session:'
          : 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function incompleteCatalogNotice(): string {
  return 'Some skills could not be checked. Only confirmed skills are listed; a lower-priority definition of the same name may be selected when a preferred source is unavailable. Discovery will be retried on the next request.'
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries']): string[] {
  return entries.map((entry) => {
    const line = `- \`${entry.name}\`: ${escapeText(entry.description)}`
    return entry.whenToUse === undefined ? line : `${line} Use when: ${escapeText(entry.whenToUse)}`
  })
}

/**
 * Catalog identity includes durable entries and completeness so recovery clears
 * a discovery warning even when the entries are unchanged.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries'], incomplete = false): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  // A hint joins the tuple only when present, so catalogs published without hints keep their digest.
  const canonical = entries
    .map(entry => JSON.stringify([entry.name, entry.description, ...entry.whenToUse === undefined ? [] : [entry.whenToUse]]))
    .join('\n')
  return createHash('sha256')
    .update(incomplete ? 'incomplete\n' : '')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.snapshotEvents()` may contain a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: SkillCatalogEntry[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description, whenToUse } = entry as { name?: unknown; description?: unknown; whenToUse?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    if (whenToUse !== undefined && typeof whenToUse !== 'string') return undefined
    readable.push({ name, description, ...whenToUse === undefined ? {} : { whenToUse } })
  }
  return readable
}

function catalogHistory(agent: Agent): { visibleDigest?: string; published: boolean } {
  const visible = new Set(agent.session.surface.nodes)
  let published = false
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) {
      throw new Error(`skill catalog cannot read seq ${String(index)} below the current Session length`)
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    const digest = digestCatalogEntries(entries, event.data.source.incomplete === true)
    published = true
    if (visible.has(event.seq)) return { visibleDigest: digest, published }
  }
  return { published }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries']; incomplete: boolean } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries, incomplete: message.source.incomplete === true }
  }
  return undefined
}

function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
 * in the text — the same word-boundary shape the transcript chip decoration
 * uses, so a gesture reads as one wherever it sits in the sentence. A second
 * `/` or any non-boundary character breaks the match, which keeps file paths
 * (`/usr/bin`) and fractions (`5/8`) out.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
