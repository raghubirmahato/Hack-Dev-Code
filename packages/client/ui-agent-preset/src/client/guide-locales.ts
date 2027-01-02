/** Curated help for shipped presets, kept separate from their short picker copy. */
export const guideEn = {
  modeExplanation: 'Mode details',
  howToUse: 'How to use',
  guideSections: 'Guide sections',
  guideExampleTask: 'Example task',
  guideCopy: 'Copy',
  guideCopied: 'Copied',
  guideFootnotes: 'Footnotes',
  guideStandardIntro: 'Use Standard mode for everyday work: code, documents, the browser and your desktop.',
  guideStandardExplanation: [
    '### How it works',
    'The agent calls tools directly to read and edit files, search, and run terminal commands. It includes Skills, planning, goals, subagents, plugin management, read-only runtime inspection, and context compaction.',
  ].join('\n\n'),
  guideStandardUsage: [
    '### Fix a bug',
    '> Find out why submitting the search form twice makes the results disappear. Fix it and run the relevant tests. Explain the cause and what changed.',
    'Expected output: a code change, the relevant test results, and an explanation of the cause.',
    '### Organize project notes',
    '> Read the Markdown notes in this project. Summarize the agreed decisions and open questions, with links to the source files.',
    'Expected output: a summary with references that you can check against the original notes.',
  ].join('\n\n'),
  guideChatIntro: 'Choose Chat mode when starting a new task that is a conversation: ask a question, talk through an idea, or have it look something up on the web.',
  guideChatExplanation: [
    '### What is included',
    'A one-sentence system prompt, web search, and link reading. With each message the model is told the date, weekday, and language. Older history is compacted automatically under context pressure; use /compact while the agent is idle to compact it manually. The built-in preset does not load Skills, planning, file tools, or a terminal.',
    '### When to choose it',
    'Use it for conversation and for answers that need current information from the web. It cannot read or change files in the workspace or run commands. Choose Agent Mode for that work.',
  ].join('\n\n'),
  guideChatUsage: [
    '### Ask about something current',
    '> What changed in the latest stable Node.js release? List the main changes and link to the sources.',
    'Expected output: a short answer with links to the pages it used.',
    '### Talk through an idea',
    '> I am preparing a ten-minute talk on prompt caching for an engineering team. Suggest an outline and one example worth showing.',
    'Expected output: an outline in the conversation. No files are created.',
  ].join('\n\n'),
  guideAgentIntro: 'Write code, prepare reports, or analyze data. Tell the agent your goal and how to check the result.',
  guideAgentExplanation: [
    '### What the agent can do',
    'The agent can write code, run tests, and create DSH plugins or session modes. It can also research a topic, organize files, draft documents, and analyze data.',
    '### Working in apps',
    'With Computer Use enabled, the agent can work in apps you authorize. For example, it can check your calendar for a free afternoon. Each tool call is recorded and follows your permission settings.',
  ].join('\n\n'),
  guideAgentUsage: [
    '### Prepare a weekly report',
    '> Use this week’s meeting notes and sales.csv to draft a one-page report. Compare sales with last week, flag missing figures, and link to the notes.',
    'The report shows what changed and which figures still need checking.',
    '### Find time for a walk',
    '> With Computer Use enabled, check my calendar for a free hour on a weekday afternoon next week. Suggest two options and leave my calendar unchanged.',
    'The agent suggests two times if available and leaves your calendar unchanged.',
    '### Preview project notes',
    '> Create a DSH plugin that lists the Markdown files in this project in the sidebar. Let me preview a note when I select it. Install the plugin and check that the preview works.',
    'You get a sidebar for browsing notes and a summary of what the agent verified.',
  ].join('\n\n'),
}

/** Keys merged into the feature’s ordinary locale seat. */
export type PresetGuideKey = keyof typeof guideEn
