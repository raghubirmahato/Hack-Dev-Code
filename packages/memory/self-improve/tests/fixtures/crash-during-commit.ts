/**
 * Child-process fixture for crash simulation: run a real data file proposal whose
 * post-apply verification hard-exits the process while the live commit journal is open.
 */

import { SelfImproveRunner } from '../../src/index.ts'

const [repoRoot, candidateContent, worktreeBaseDir] = process.argv.slice(2)
if (repoRoot === undefined || candidateContent === undefined || worktreeBaseDir === undefined) {
  process.exit(2)
}

const runner = new SelfImproveRunner({
  repoRoot,
  worktreeBaseDir,
  postApplyVerify: () => {
    // Hard-exit without unwinding finally blocks, matching an abrupt process crash.
    process.exit(17)
  },
})

await runner.run(
  {
    id: 'crash-during-commit',
    title: 'Crash after live apply before verification settles',
    edits: [{ path: 'playbooks/site.json', content: candidateContent }],
  },
  () => Promise.resolve({
    passed: true,
    baselineScore: 1,
    candidateScore: 1,
    regressions: [],
  }),
)
