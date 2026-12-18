/**
 * The curated skill directory: open-licensed skills from public repositories, installed with one choice into the
 * user skill folder (`$DSH_HOME/skills`), which the skill loader watches, so a new skill is available without a
 * restart. Installation fetches only the skill's folder with a shallow, sparse Git checkout, and records the commit it
 * installed in `skills-lock.json` beside the skills, so what was installed can be checked and installed again.
 * @module @hackdevcode/dsh-mcp-directory/skills
 */

import { execFile } from 'node:child_process'
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@hackdevcode/dsh-atomic-write'
import { McpDirectoryError } from './errors.ts'

/** One skill the directory offers. */
export interface DirectorySkill {
  /** Folder name the skill installs as. */
  id: string
  title: string
  description: string
  /** Git repository holding the skill. */
  repository: string
  /** The skill's folder inside the repository. */
  path: string
  /** Verified 40-hex commit SHA pinning the skill entry. */
  commit: string
  license: string
}

/** The skill directory, in display order. */
export const SKILLS: readonly DirectorySkill[] = [
  {
    id: 'mcp-builder',
    title: 'MCP server builder',
    description: 'Design and build high-quality MCP servers in TypeScript or Python.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/mcp-builder',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'webapp-testing',
    title: 'Web app testing',
    description: 'Test local web apps with Playwright: start the server, drive the page, capture screenshots and logs.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/webapp-testing',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'frontend-design',
    title: 'Frontend design',
    description: 'Build distinctive, production-grade web interfaces instead of generic templates.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/frontend-design',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'skill-creator',
    title: 'Skill creator',
    description: 'Write, test and improve new skills.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/skill-creator',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'docx',
    title: 'Word documents',
    description: 'Create, read and edit .docx files, including tracked changes and comments.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/docx',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'xlsx',
    title: 'Spreadsheets',
    description: 'Create and edit .xlsx spreadsheets with formulas, formatting and charts.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/xlsx',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'pptx',
    title: 'Presentations',
    description: 'Create and edit .pptx slide decks.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/pptx',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'pdf',
    title: 'PDF files',
    description: 'Read, fill, merge, split and create PDF files.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/pdf',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'doc-coauthoring',
    title: 'Document co-authoring',
    description: 'Write documents with the person in structured drafting and review rounds.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/doc-coauthoring',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'web-artifacts-builder',
    title: 'Web artifact builder',
    description: 'Build self-contained HTML apps with React, Tailwind and shadcn/ui.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/web-artifacts-builder',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'canvas-design',
    title: 'Canvas design',
    description: 'Create posters and visual designs as PNG and PDF.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/canvas-design',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'theme-factory',
    title: 'Theme factory',
    description: 'Apply consistent colour and font themes to documents, slides and pages.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/theme-factory',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'algorithmic-art',
    title: 'Algorithmic art',
    description: 'Create generative art with p5.js: seeded randomness, flow fields and particle systems.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/algorithmic-art',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'brand-guidelines',
    title: 'Brand guidelines',
    description: 'Apply a brand\'s colours and typography consistently to documents and designs.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/brand-guidelines',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'internal-comms',
    title: 'Internal communications',
    description: 'Write status reports, leadership updates, newsletters, FAQs and incident reports.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/internal-comms',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'slack-gif-creator',
    title: 'Animated GIF creator',
    description: 'Make animated GIFs sized and optimised for chat apps.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/slack-gif-creator',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'claude-api',
    title: 'Claude API',
    description: 'Build applications on the Claude API and Agent SDK: models, tools, streaming and caching.',
    repository: 'https://github.com/anthropics/skills.git',
    path: 'skills/claude-api',
    commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0',
    license: 'Apache-2.0',
  },
  {
    id: 'gh-fix-ci',
    title: 'Fix failing CI',
    description: 'Inspect failing GitHub Actions checks with the gh CLI, find the cause and fix it.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/gh-fix-ci',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'gh-address-comments',
    title: 'Address review comments',
    description: 'Work through the review and issue comments on the open pull request of the current branch.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/gh-address-comments',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'security-best-practices',
    title: 'Security best practices',
    description: 'Review code against language and framework specific security best practices.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/security-best-practices',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'security-threat-model',
    title: 'Threat modelling',
    description: 'Build a repository-grounded threat model: trust boundaries, assets, abuse paths and mitigations.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/security-threat-model',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'security-ownership-map',
    title: 'Security ownership map',
    description: 'Map who owns which code from Git history and find sensitive code with a low bus factor.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/security-ownership-map',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'playwright',
    title: 'Playwright CLI',
    description: 'Automate a real browser from the terminal: navigation, forms, snapshots, screenshots and data extraction.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/playwright',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'jupyter-notebook',
    title: 'Jupyter notebooks',
    description: 'Create and edit Jupyter notebooks for experiments, explorations and tutorials.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/jupyter-notebook',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'aspnet-core',
    title: 'ASP.NET Core',
    description: 'Build, review and refactor ASP.NET Core web applications following current official guidance.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/aspnet-core',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'winui-app',
    title: 'WinUI apps',
    description: 'Bootstrap and develop WinUI 3 desktop applications with C# and the Windows App SDK.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/winui-app',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'vercel-deploy',
    title: 'Deploy to Vercel',
    description: 'Deploy applications and websites to Vercel and return the link.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/vercel-deploy',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'MIT',
  },
  {
    id: 'netlify-deploy',
    title: 'Deploy to Netlify',
    description: 'Deploy web projects to Netlify with the Netlify CLI.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/netlify-deploy',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare-deploy',
    title: 'Deploy to Cloudflare',
    description: 'Deploy applications to Cloudflare Workers, Pages and related services.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/cloudflare-deploy',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'render-deploy',
    title: 'Deploy to Render',
    description: 'Deploy applications to Render by generating a render.yaml Blueprint.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/render-deploy',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'sentry',
    title: 'Sentry triage',
    description: 'Inspect Sentry issues and events and summarise recent production errors with the Sentry CLI.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/sentry',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'linear',
    title: 'Linear workflows',
    description: 'Read, create and update Linear issues, projects and team workflows.',
    repository: 'https://github.com/openai/skills.git',
    path: 'skills/.curated/linear',
    commit: '49f948faa9258a0c61caceaf225e179651397431',
    license: 'Apache-2.0',
  },
  {
    id: 'cf-cli',
    title: 'Cf Cli',
    description: 'Cloudflare\'s official cf CLI (1.0, generally available) the recommended default CLI for all new and existing.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cf-cli',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'agents-sdk',
    title: 'Agents Sdk',
    description: 'Build, debug, or review Cloudflare Agents SDK applications using the agents package.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/agents-sdk',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare-app-bootstrap',
    title: 'Cloudflare App Bootstrap',
    description: 'Get a Cloudflare Workers app to a working local request by connecting its bindings, secrets, and initial data, then.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cloudflare-app-bootstrap',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'basin',
    title: 'Basin',
    description: 'Build and troubleshoot Cloudflare Basin analytics workflows with Basin Pipelines, Basin Catalog, and Basin SQL. Use.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/basin',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare-email-service',
    title: 'Cloudflare Email Service',
    description: 'Implement or troubleshoot Cloudflare Email Sending and Email Routing integrations and their delivery configuration.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cloudflare-email-service',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'gateway-workers',
    title: 'Gateway Workers',
    description: 'Build, debug, or review Cloudflare Workers invoked by the Forward action in Gateway HTTP policies, including the.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/gateway-workers',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare',
    title: 'Cloudflare',
    description: 'Discover and choose Cloudflare products for apps, APIs, AI agents, storage, networking, and security. Use for.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cloudflare',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'artifacts',
    title: 'Artifacts',
    description: 'Build, debug, or review code that uses Cloudflare Artifacts, Git-compatible versioned storage, from Workers, the.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/artifacts',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'flagship',
    title: 'Flagship',
    description: 'Build, debug, or review code that uses Cloudflare Flagship feature flags from Workers, OpenFeature SDKs, the.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/flagship',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare-one-migrations',
    title: 'Cloudflare One Migrations',
    description: 'Assess and plan migrations from existing VPN, SWG, or SASE platforms to Cloudflare One, including policy mapping.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cloudflare-one-migrations',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'nextjs-on-cloudflare',
    title: 'Nextjs On Cloudflare',
    description: 'Build, migrate, and deploy Next.js apps on Cloudflare Workers with vinext. Use when starting a Next.js project on.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/nextjs-on-cloudflare',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'k2',
    title: 'K2',
    description: 'Build and troubleshoot Cloudflare K2 or K2 Streams durable logs. Use for stream setup, producing from Workers or.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/k2',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'programmable-flow-protection',
    title: 'Programmable Flow Protection',
    description: 'Write, verify, test, debug, review, or deploy Cloudflare Programmable Flow Protection (PFP) programs, C compiled to.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/programmable-flow-protection',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'durable-objects',
    title: 'Durable Objects',
    description: 'Build, debug, or review Cloudflare Durable Objects code for persistent state and coordination.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/durable-objects',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'frameworks-on-cloudflare',
    title: 'Frameworks On Cloudflare',
    description: 'Build, migrate, and deploy web-framework applications on Cloudflare Workers. Use when a framework project such as.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/frameworks-on-cloudflare',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'cloudflare-one',
    title: 'Cloudflare One',
    description: 'Design, configure, troubleshoot, or review Cloudflare One Zero Trust and SASE deployments. Use.',
    repository: 'https://github.com/cloudflare/skills.git',
    path: 'skills/cloudflare-one',
    commit: '26a7b484ceb2a820a38febe110d190e8cefc7913',
    license: 'Apache-2.0',
  },
  {
    id: 'diagnosing-superpowers',
    title: 'Diagnosing Superpowers',
    description: 'Use when a superpowers session went wrong and your human partner wants to know why repeated work, ignored plans.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/diagnosing-superpowers',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'dispatching-parallel-agents',
    title: 'Dispatching Parallel Agents',
    description: 'Use when facing 2+ independent tasks that can be worked on without shared state or sequential dependencies.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/dispatching-parallel-agents',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'supabase-postgres-best-practices',
    title: 'Supabase Postgres Best Practices',
    description: 'Postgres best practices maintained by Supabase, for Postgres running anywhere. Load this skill BEFORE writing or.',
    repository: 'https://github.com/supabase/agent-skills.git',
    path: 'skills/supabase-postgres-best-practices',
    commit: 'c9be0e931b7930f7d02126d04774d904c381e7d7',
    license: 'MIT',
  },
  {
    id: 'requesting-code-review',
    title: 'Requesting Code Review',
    description: 'Use when completing tasks, implementing major features, or before merging to verify work meets requirements.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/requesting-code-review',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'finishing-a-development-branch',
    title: 'Finishing A Development Branch',
    description: 'Use when implementation is complete, all tests pass, and you need to decide how to integrate the work.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/finishing-a-development-branch',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'receiving-code-review',
    title: 'Receiving Code Review',
    description: 'Use when receiving code review feedback, before implementing suggestions, especially if feedback seems unclear or.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/receiving-code-review',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'brainstorming',
    title: 'Brainstorming',
    description: 'You MUST use this before any creative work - creating features, building components, adding functionality, modifying.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/brainstorming',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'superpowers-debugging',
    title: 'Superpowers Systematic Debugging',
    description: 'Use when encountering any bug, test failure, or unexpected behavior, before proposing fixes.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/systematic-debugging',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'supabase',
    title: 'Supabase',
    description: 'Use when doing ANY task involving Supabase. Triggers: Supabase products (Database, Auth, Edge Functions, Realtime.',
    repository: 'https://github.com/supabase/agent-skills.git',
    path: 'skills/supabase',
    commit: 'c9be0e931b7930f7d02126d04774d904c381e7d7',
    license: 'MIT',
  },
  {
    id: 'executing-plans',
    title: 'Executing Plans',
    description: 'Use when executing an implementation plan in the current session as the implementer yourself your human partner.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/executing-plans',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'using-git-worktrees',
    title: 'Using Git Worktrees',
    description: 'Use when starting feature work that needs isolation from current workspace or before executing implementation plans.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/using-git-worktrees',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'using-superpowers',
    title: 'Using Superpowers',
    description: 'Use when starting any conversation - establishes how to find and use skills, requiring skill invocation before ANY.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/using-superpowers',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'test-driven-development',
    title: 'Test Driven Development',
    description: 'Use when implementing any feature or bugfix, before writing implementation code.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/test-driven-development',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'verification-before-completion',
    title: 'Verification Before Completion',
    description: 'Use when about to claim work is complete, fixed, or passing, before committing or creating PRs - requires running.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/verification-before-completion',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'subagent-driven-development',
    title: 'Subagent Driven Development',
    description: 'Use when executing implementation plans with independent tasks in the current session.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/subagent-driven-development',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'writing-plans',
    title: 'Writing Plans',
    description: 'Use when you have a spec or requirements for a multi-step task, before touching code.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/writing-plans',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'writing-skills',
    title: 'Writing Skills',
    description: 'Use when creating new skills, editing existing skills, or verifying skills work before deployment.',
    repository: 'https://github.com/obra/superpowers.git',
    path: 'skills/writing-skills',
    commit: '522986dabe61efd8bee711a6ffe30df679cf6195',
    license: 'MIT',
  },
  {
    id: 'expo-mascot',
    title: 'Expo Mascot',
    description: 'Create a customizable 2D mascot for an Expo app. Use for a numbered mascot concept sheet, a transparent base image.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo-experiments/skills/expo-mascot',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'expo-migrate-module',
    title: 'Expo Migrate Module',
    description: 'Migrate an existing Apple/Swift Expo native module from the Expo Modules API 1.0 definition DSL to the 2.0 macro API.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo-experiments/skills/expo-migrate-module',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-hosting',
    title: 'Eas Hosting',
    description: 'Deploy Expo websites and Expo Router API routes to EAS Hosting - export the web bundle, deploy to production or PR.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-hosting',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-observe',
    title: 'Eas Observe',
    description: 'Use for anything related to EAS Observe - adding `expo-observe` to an Expo project (ObserveRoot/AppMetricsRoot.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-observe',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-app-stores',
    title: 'Eas App Stores',
    description: 'Build and submit iOS and Android apps with EAS to TestFlight, the App Store, or Google Play. Supports Expo and other.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-app-stores',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-simulator',
    title: 'Eas Simulator',
    description: 'Run, control, and inspect apps on remote iOS simulators or Android emulators with Expo Simulators (EAS Simulator).',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-simulator',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'expo-brownfield',
    title: 'Expo Brownfield',
    description: 'Integrate Expo and React Native into an existing native iOS or Android app. Use for brownfield, embedding a React.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/expo-brownfield',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-update-insights',
    title: 'Eas Update Insights',
    description: 'Check the health of published EAS Update: crash rates, install/launch counts, unique users, payload size, and the.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-update-insights',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-workflows',
    title: 'Eas Workflows',
    description: 'Helps understand and write EAS workflow YAML files for Expo projects. Use this skill when the user asks about CI/CD.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-workflows',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'expo-animation',
    title: 'Expo Animation',
    description: 'Build animations in React Native and Expo, making the decisions in the order that determines whether they feel right.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/expo-animation',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'eas-update',
    title: 'Eas Update',
    description: 'Configure and use EAS Update for over-the-air JavaScript and asset updates with expo-updates and EAS CLI. Use when.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/eas-update',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'expo-app-clip',
    title: 'Expo App Clip',
    description: 'Add an iOS App Clip target to an Expo app. Use when the user mentions App Clip, AASA, apple-app-site-association.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/expo-app-clip',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'agents-md',
    title: 'Agents Md',
    description: 'Creates and maintains concise AGENTS.md and CLAUDE.md project instruction files. Use when asked to create AGENTS.md.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/agents-md',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'expo-design-system',
    title: 'Expo Design System',
    description: 'Create or extend an Expo app\'s theme, design tokens, and reusable component conventions. Use for inconsistent.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/expo-design-system',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'expo-data-fetching',
    title: 'Expo Data Fetching',
    description: 'Implement or debug data fetching in Expo apps. Use for fetch API calls, React Query, SWR, authenticated requests.',
    repository: 'https://github.com/expo/skills.git',
    path: 'plugins/expo/skills/expo-data-fetching',
    commit: '6ec5639dbb9c75b2e5ee89ff7f0b2c1c0bae9f1f',
    license: 'MIT',
  },
  {
    id: 'blog-writing-guide',
    title: 'Blog Writing Guide',
    description: 'Write, review, and improve blog posts for the Sentry engineering blog following Sentry\'s specific writing standards.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/blog-writing-guide',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'claude-settings-audit',
    title: 'Claude Settings Audit',
    description: 'Analyze a repository to generate recommended Claude Code settings.json permissions. Use when setting up a new.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/claude-settings-audit',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'getsentry-brand-guidelines',
    title: 'Brand Guidelines',
    description: 'Write copy following Sentry brand guidelines. Use when writing UI text, error messages, empty states, onboarding.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/brand-guidelines',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'code-simplifier',
    title: 'Code Simplifier',
    description: 'Simplifies and refines code for clarity, consistency, and maintainability while preserving all functionality. Use.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/code-simplifier',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'create-branch',
    title: 'Create Branch',
    description: 'Create a git branch following Sentry naming conventions. Use when asked to "create a branch", "new branch", "start a.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/create-branch',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'browse-local-sentry',
    title: 'Browse Local Sentry',
    description: 'Connects an agent\'s browser to a local Sentry dev server (dev-ui on *.dev.getsentry.net or the full devserver).',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/browse-local-sentry',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'find-bugs',
    title: 'Find Bugs',
    description: 'Find bugs, security vulnerabilities, and code quality issues in local branch changes. Use when asked to review.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/find-bugs',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'sentry-code-review',
    title: 'Sentry Code Review',
    description: 'Perform code reviews following Sentry engineering practices. Use when reviewing pull requests, examining code.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/code-review',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'django-access-review',
    title: 'Django Access Review',
    description: 'Django access control and IDOR security review. Use when reviewing Django views, DRF viewsets, ORM queries, or any.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/django-access-review',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'document-api-endpoint',
    title: 'Document Api Endpoint',
    description: 'Document and type a Sentry API endpoint. Write or fix @extend_schema decorators, specify response TypedDicts, type.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/document-api-endpoint',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'getsentry-doc-coauthoring',
    title: 'Doc Coauthoring',
    description: 'Guide users through a structured workflow for co-authoring documentation. Use when user wants to write.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/doc-coauthoring',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'django-perf-review',
    title: 'Django Perf Review',
    description: 'Django performance code review. Use when asked to "review Django performance", "find N+1 queries", "optimize.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/django-perf-review',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'commit',
    title: 'Commit',
    description: 'Use for every request to commit changes or draft a commit message. Creates Sentry-style conventional commits with.',
    repository: 'https://github.com/getsentry/skills.git',
    path: 'skills/commit',
    commit: 'c6bfe453920f579a497019f3b03e8adbf182c32d',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-space-static',
    title: 'Hf Space Static',
    description: 'Publish or update a static HTML/CSS/JS website, report, or browser artifact on Hugging Face Spaces. Use only when.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/legacy/hf-space-static',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-share-trace',
    title: 'Hf Share Trace',
    description: 'Share or publish agent session traces to Hugging Face Hub (natively renders Claude Code, Codex, Pi, OpenClaw.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/ptc/hf-share-trace',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'huggingface-hf-share-trace',
    title: 'Hf Share Trace',
    description: 'Share or publish agent session traces to Hugging Face Hub (natively renders Claude Code, Codex, Pi, OpenClaw.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/legacy/hf-share-trace',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'huggingface-hf-space-static',
    title: 'Hf Space Static',
    description: 'Publish or update a static HTML/CSS/JS website, report, or browser artifact on Hugging Face Spaces. Use only when.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/ptc/hf-space-static',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-jobs',
    title: 'Hf Jobs',
    description: 'Run batch Python (uv scripts) or Docker workloads on Hugging Face Jobs cloud CPUs and GPUs with the hf_jobs tool.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/legacy/hf-jobs',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'huggingface-hf-jobs',
    title: 'Hf Jobs',
    description: 'Run batch Python (uv scripts) or Docker workloads on Hugging Face Jobs cloud CPUs and GPUs with hf_job_run and.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/ptc/hf-jobs',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-space-artifact',
    title: 'Hf Space Artifact',
    description: 'Create and publish a Hugging Face Space as a live, shareable artifact: dashboards, charts, interactive reports.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/legacy/hf-space-artifact',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-cli',
    title: 'Hf Cli',
    description: 'Requires a terminal. Hugging Face Hub CLI (`hf`): download, upload and manage models, datasets, Spaces, buckets.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'skills/hf-cli',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-cloud-aws-context-discovery',
    title: 'Hf Cloud Aws Context Discovery',
    description: 'Discover the user\'s local AWS context (active profile, region, account ID, caller identity) at the start of any AWS.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'skills/hf-cloud-aws-context-discovery',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-sandbox',
    title: 'Hf Sandbox',
    description: 'Provision and drive stateful, interactive Linux cloud sandboxes (CPU or GPU) on Hugging Face infrastructure with.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/legacy/hf-sandbox',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'huggingface-hf-sandbox',
    title: 'Hf Sandbox',
    description: 'Provision and drive stateful, interactive Linux cloud sandboxes (CPU or GPU) on Hugging Face infrastructure with.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/ptc/hf-sandbox',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'huggingface-hf-space-artifact',
    title: 'Hf Space Artifact',
    description: 'Create and publish a Hugging Face Space as a live, shareable artifact: dashboards, charts, interactive reports.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'mcp-skills/review/ptc/hf-space-artifact',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'stripe-apps',
    title: 'Stripe Apps',
    description: 'Build, test and publish UI extensions and backend integrations for Stripe Apps.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-apps',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'hf-cloud-sagemaker-deployment-pl',
    title: 'Hf Cloud Sagemaker Deployment Planner',
    description: 'Plan and coordinate the deployment of a model to Amazon SageMaker AI. Use this skill whenever the user wants to.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'skills/hf-cloud-sagemaker-deployment-planner',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'hf-cloud-python-env-setup',
    title: 'Hf Cloud Python Env Setup',
    description: 'Set up an isolated Python environment for SageMaker / AWS work, with the right Python version and current boto3. Use.',
    repository: 'https://github.com/huggingface/skills.git',
    path: 'skills/hf-cloud-python-env-setup',
    commit: 'b6c2970abe68217cdca8236c92c1cb82cbb1b0c7',
    license: 'Apache-2.0',
  },
  {
    id: 'connect-required-verification-in',
    title: 'Stripe Connect Verification',
    description: 'Determine required verification fields and onboarding steps for Stripe Connect accounts.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/connect-required-verification-information',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'connect-recommend',
    title: 'Stripe Connect Advisor',
    description: 'Select the right Stripe Connect architecture, charge type and onboarding flow.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/connect-recommend',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'metronome',
    title: 'Metronome Billing',
    description: 'Integrate usage-based billing, billable metrics and rate cards with Metronome.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/metronome',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'stripe-best-practices',
    title: 'Stripe Best Practices',
    description: 'Follow official Stripe best practices for payments, webhooks, idempotency and security.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-best-practices',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'stripe-directory',
    title: 'Stripe Directory',
    description: 'Navigate Stripe APIs, SDKs and integration patterns from the official skill directory.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-directory',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'stripe-bfcm-dashboard',
    title: 'Stripe Peak Readiness',
    description: 'Prepare payment integrations for high-volume Black Friday and peak traffic events.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-bfcm-dashboard',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'dev',
    title: 'Dev',
    description: 'Development workflows for the playwright-cli repository. Use when the user asks about rolling dependencies.',
    repository: 'https://github.com/microsoft/playwright-cli.git',
    path: '.claude/skills/dev',
    commit: '08f3db174ac08d6145de6de675a1837315724b27',
    license: 'Apache-2.0',
  },
  {
    id: 'stripe-docs',
    title: 'Stripe Docs',
    description: 'Search and reference official Stripe API documentation and integration guides.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-docs',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'stripe-pay',
    title: 'Stripe Pay',
    description: 'Implement Stripe Checkout, Payment Element and payment method integrations.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-pay',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'stripe-implementation-planner',
    title: 'Stripe Implementation Planner',
    description: 'Plan end-to-end Stripe payment, billing and webhook implementations step by step.',
    repository: 'https://github.com/stripe/ai.git',
    path: 'providers/agent-plugins/plugin/skills/stripe-implementation-planner',
    commit: 'ddbb32594e7eddc992b49cd610ba1d63b6ce8dd0',
    license: 'MIT',
  },
  {
    id: 'dogfood',
    title: 'Dogfood',
    description: 'Systematically explore and test a mobile app on iOS/Android with agent-device to find bugs, UX issues, and other.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'plugins/vendored/.agents/skills/dogfood',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'validate-skills',
    title: 'Validate Skills',
    description: 'Validates skills in this repo against agentskills.io spec and Claude Code best practices. Use via /validate-skills.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: '.claude/skills/validate-skills',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'github-actions',
    title: 'Github Actions',
    description: 'GitHub Actions workflow patterns for React Native iOS simulator and Android emulator cloud builds with downloadable.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'skills/github-actions',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'agent-device',
    title: 'Agent Device',
    description: 'Automates interactions for Apple-platform apps (iOS, tvOS, macOS) and Android devices. Use when navigating apps.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'plugins/vendored/.agents/skills/agent-device',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'react-native-testing',
    title: 'React Native Testing',
    description: 'Write tests using React Native Testing Library (RNTL) v13 and v14 (`@testing-library/react-native`).',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'plugins/vendored/.agents/skills/react-native-testing',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'assess-react-native-migration',
    title: 'Assess React Native Migration',
    description: 'Assesses whether and how an existing mobile product should migrate to React Native. Use when auditing one or more.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'skills/assess-react-native-migration',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'prisma-cli',
    title: 'Prisma Cli',
    description: 'Prisma ORM 7 CLI reference for existing Prisma 7 applications or explicitly selected Prisma 7 workflows. Covers.',
    repository: 'https://github.com/prisma/skills.git',
    path: 'prisma-cli',
    commit: '4d24bca610f6abe794a3f973c906d1fa0526a366',
    license: 'MIT',
  },
  {
    id: 'create-react-native-library',
    title: 'Create React Native Library',
    description: 'Scaffolds React Native libraries with create-react-native-library for standalone libraries or local native modules.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'skills/create-react-native-library',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'react-native-best-practices',
    title: 'React Native Best Practices',
    description: 'Provides React Native performance optimization guidelines for FPS, TTI, bundle size, memory leaks, re-renders, and.',
    repository: 'https://github.com/callstackincubator/agent-skills.git',
    path: 'skills/react-native-best-practices',
    commit: '59e9d17446a248b21d86f078fcd0bd2d36db1ca4',
    license: 'MIT',
  },
  {
    id: 'prisma-client-api',
    title: 'Prisma Client Api',
    description: 'Prisma Client API reference covering model queries, filters, operators, and client methods. Use when writing.',
    repository: 'https://github.com/prisma/skills.git',
    path: 'prisma-client-api',
    commit: '4d24bca610f6abe794a3f973c906d1fa0526a366',
    license: 'MIT',
  },
]

/** Marker file written into each skill this directory installed, so removal never touches skills the person added. */
export const INSTALLED_MARKER = '.hackdev-directory'

/** Lock file in the skill folder: the exact commit of each skill this directory installed. */
export const SKILLS_LOCK = 'skills-lock.json'

/** One installed skill in {@link SKILLS_LOCK}. */
export interface LockedSkill {
  repository: string
  path: string
  /** The full commit id the skill's files came from. */
  commit: string
  /** When it was installed, as an ISO time. */
  installedAt: string
}

/** The content of {@link SKILLS_LOCK}. */
export interface SkillsLock {
  version: 1
  /** Installed skills by folder name. */
  skills: Record<string, LockedSkill>
}

/**
 * Read the lock file of a skill folder.
 * @param skillsDir - the user skill folder.
 * @returns the lock; empty when there is none. A damaged file reads as empty and is replaced by the next change.
 */
export async function readSkillsLock(skillsDir: string): Promise<SkillsLock> {
  let content: string
  try {
    content = await readFile(join(skillsDir, SKILLS_LOCK), 'utf8')
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === 'ENOENT') return { version: 1, skills: {} }
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch (_damaged) {
    return { version: 1, skills: {} }
  }
  const skills = (value as { skills?: unknown } | null)?.skills
  if (typeof skills !== 'object' || skills === null) return { version: 1, skills: {} }
  const kept: Record<string, LockedSkill> = {}
  for (const [id, entry] of Object.entries(skills)) {
    const { repository, path, commit, installedAt } = (entry ?? {}) as Partial<Record<keyof LockedSkill, unknown>>
    if (typeof repository === 'string' && typeof path === 'string' && typeof commit === 'string' && typeof installedAt === 'string') {
      kept[id] = { repository, path, commit, installedAt }
    }
  }
  return { version: 1, skills: kept }
}

/** Change one entry of the lock file under its writer lock. */
async function updateSkillsLock(skillsDir: string, id: string, entry: LockedSkill | undefined): Promise<void> {
  const file = join(skillsDir, SKILLS_LOCK)
  await withFileLock(file, async () => {
    const others = Object.entries((await readSkillsLock(skillsDir)).skills).filter(([name]) => name !== id)
    const entries = entry === undefined ? others : [...others, [id, entry] as const]
    const skills = Object.fromEntries(entries.toSorted(([left], [right]) => left.localeCompare(right)))
    await writeFileAtomic(file, `${JSON.stringify({ version: 1, skills }, null, 2)}\n`, { mode: 0o644 })
  })
}

/**
 * Find a directory skill by id or title, ignoring case and separators.
 * @param query - id or title.
 * @returns the skill, or undefined.
 */
export function findSkill(query: string): DirectorySkill | undefined {
  const key = query.toLowerCase().replace(/[^a-z0-9]/gu, '')
  return SKILLS.find(skill => skill.id.replace(/-/gu, '') === key || skill.title.toLowerCase().replace(/[^a-z0-9]/gu, '') === key)
}

/** Runs git with arguments in a folder and returns its standard output; replaceable in tests. */
export type GitRunner = (args: readonly string[], cwd: string) => Promise<string>

/**
 * Default runner: git without a shell, bounded to two minutes, never prompting for credentials.
 * @param args - git arguments.
 * @param cwd - folder to run in.
 * @returns git's standard output, once it exits successfully.
 */
export const runGit: GitRunner = (args, cwd) => new Promise((resolve, reject) => {
  execFile('git', [...args], { cwd, timeout: 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
    if (error === null) resolve(stdout)
    else {
      reject(new McpDirectoryError(
        `git ${args[0] ?? ''} failed: ${stderr.trim().split(/\r?\n/u).at(-1) ?? error.message}`,
        'MCP_DIRECTORY_SKILL_INSTALL_FAILED',
        { cause: error },
      ))
    }
  })
})

/** Whether a path exists. */
async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Install one skill into a skill folder.
 * @param skill - the directory skill.
 * @param skillsDir - the user skill folder.
 * @param git - git runner.
 * @returns where it was installed.
 */
export async function installSkill(skill: DirectorySkill, skillsDir: string, git: GitRunner = runGit): Promise<string> {
  const target = join(skillsDir, skill.id)
  if (await exists(target)) {
    throw new McpDirectoryError(
      `a skill folder named ${skill.id} already exists in ${skillsDir}; remove it first`,
      'MCP_DIRECTORY_ALREADY_EXISTS',
    )
  }
  const scratch = await mkdtemp(join(tmpdir(), 'hackdev-skill-'))
  try {
    const checkout = join(scratch, 'repo')
    await git(['clone', '--depth', '1', '--filter=blob:none', '--sparse', '--quiet', skill.repository, checkout], scratch)
    await git(['sparse-checkout', 'set', '--no-cone', `/${skill.path}/`], checkout)
    const source = join(checkout, ...skill.path.split('/'))
    if (!await exists(join(source, 'SKILL.md'))) {
      throw new McpDirectoryError(
        `${skill.repository} has no ${skill.path}/SKILL.md; the directory entry is out of date`,
        'MCP_DIRECTORY_NOT_FOUND',
      )
    }
    const commit = (await git(['rev-parse', 'HEAD'], checkout)).trim()
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)) {
      throw new McpDirectoryError(`git did not report the commit of ${skill.repository}`, 'MCP_DIRECTORY_SKILL_INSTALL_FAILED')
    }
    await cp(source, target, { recursive: true, errorOnExist: true, force: false })
    await writeFile(join(target, INSTALLED_MARKER), `${skill.repository} ${skill.path} ${commit}\n`)
    const installedAt = new Date().toISOString()
    await updateSkillsLock(skillsDir, skill.id, { repository: skill.repository, path: skill.path, commit, installedAt })
    return target
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Remove a skill this directory installed.
 * @param skill - the directory skill.
 * @param skillsDir - the user skill folder.
 * @returns false when it was not installed by the directory.
 */
export async function removeSkill(skill: DirectorySkill, skillsDir: string): Promise<boolean> {
  const target = join(skillsDir, skill.id)
  if (!await exists(join(target, INSTALLED_MARKER))) return false
  await rm(target, { recursive: true, force: true })
  await updateSkillsLock(skillsDir, skill.id, undefined)
  return true
}

/**
 * Whether a directory skill is installed, and by whom.
 * @param skill - the directory skill.
 * @param skillsDir - the user skill folder.
 * @returns `directory`, `other` for a folder of the same name the directory did not install, or `no`.
 */
export async function skillState(skill: DirectorySkill, skillsDir: string): Promise<'directory' | 'other' | 'no'> {
  // Built-in skills are never in this list; they need no folder.
  const target = join(skillsDir, skill.id)
  if (!await exists(target)) return 'no'
  return await exists(join(target, INSTALLED_MARKER)) ? 'directory' : 'other'
}
