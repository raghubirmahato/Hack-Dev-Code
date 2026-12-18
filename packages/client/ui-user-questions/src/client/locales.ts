/** `question` namespace dictionaries. */

/** The question namespace key union. */
export type QuestionKey = keyof typeof en

/** English dictionary (the key-set source of truth). */
export const en = {
  'error.incomplete': 'Please complete this question first.',
  'error.unanswered': 'Please select an option or enter a custom answer.',
  'error.unavailable': 'Cannot submit right now; try again in a moment.',
  'error.resubmit': 'The answer did not arrive before work continued; submit it again.',
  'status.sent': 'Reply sent; the panel could not close.',
  'wait.takeTime': 'Take time',
  'wait.countdown': 'Continuing in {seconds}s',
  'wait.rejectCountdown': 'Rejecting in {seconds}s',
  'wait.paused': 'Paused · {seconds}s remaining',
  'wait.held': 'Waiting until you answer',
  'wait.continued': 'Work continued — you can still answer',
  'review.status': 'Answered',
  'review.skipped': 'This question was skipped.',
  'reply.label': 'Questions and answers',
  'reply.answerLabel': 'Answer: ',
  'reply.skipped': 'Skipped',
  'nav.prev': 'Previous question',
  'nav.next': 'Next question',
  'nav.minimize': 'Collapse the question card',
  'nav.maximize': 'Expand the question card',
  'nav.cancel': 'Dismiss all questions',
  'nav.close': 'Close the panel — reopen it from the tool call',
  'text.expand': 'Expand',
  'text.collapse': 'Collapse',
  'option.recommended': 'Recommended',
  'custom.placeholder': 'Type your answer',
  'action.skip': 'Skip',
  'action.next': 'Next',
  'plan.header': 'Plan review',
  'plan.approve': 'Approve',
  'plan.runAsTeam': 'Run as team',
  'plan.decline': 'Refuse',
  'plan.discuss': 'Request changes',
} satisfies Record<string, string>
