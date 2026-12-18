/** Built-in task recommendations under the empty task catalog; choosing one prefills a new Session. */
import { useCallback, useId, type ReactNode } from 'react'
import { Button, IconClockOutlineRegular, IconPlusOutlineRegular } from '@hackdevcode/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@hackdevcode/dsh-util-text-search'
import type { TaskManagerKey } from './task-manager-locales.ts'
import {
  BranchGlyph, CalendarCheckGlyph, CloudSunGlyph, DumbbellGlyph, IssueGlyph, NewspaperGlyph, PluginCheckGlyph,
  SunriseGlyph, type TileGlyphProps,
} from './RecommendationArtwork.tsx'
import css from './TaskManagerPage.module.css'

const RECOMMENDATION_IDS = [
  'dailyBrief', 'weeklyReview', 'issueScan', 'pluginCompat', 'topicTracking', 'branchCleanup', 'weather', 'workout',
] as const

/** Built-in recommendation identifier; also its locale key segment. */
export type ScheduleRecommendationId = (typeof RECOMMENDATION_IDS)[number]

const GLYPHS: Record<ScheduleRecommendationId, (props: TileGlyphProps) => ReactNode> = {
  dailyBrief: SunriseGlyph,
  weeklyReview: CalendarCheckGlyph,
  issueScan: IssueGlyph,
  pluginCompat: PluginCheckGlyph,
  topicTracking: NewspaperGlyph,
  branchCleanup: BranchGlyph,
  weather: CloudSunGlyph,
  workout: DumbbellGlyph,
}

/** One built-in recommendation's localized copy, as its tile renders it. */
export interface ScheduleRecommendationCopy {
  readonly id: ScheduleRecommendationId
  readonly title: string
  readonly description: string
  readonly schedule: string
  readonly prompt: string
}

/**
 * Resolve every built-in recommendation's copy in the active language.
 * @param t - task-manager dictionary lookup.
 * @returns the recommendations in display order.
 */
export function recommendationCopies(t: (key: TaskManagerKey) => string): readonly ScheduleRecommendationCopy[] {
  return RECOMMENDATION_IDS.map(id => ({
    id,
    title: t(`recommend.${id}.title`),
    description: t(`recommend.${id}.description`),
    schedule: t(`recommend.${id}.schedule`),
    prompt: t(`recommend.${id}.prompt`),
  }))
}

/**
 * Build the client search index for the recommendations: titles match fuzzy,
 * descriptions and schedule text match as substrings, per the shared rule.
 * @param t - task-manager dictionary lookup.
 * @returns an index over the localized recommendations.
 */
export function createRecommendationIndex(t: (key: TaskManagerKey) => string): TextSearchIndex<ScheduleRecommendationCopy> {
  return new TextSearchIndex(recommendationCopies(t), copy => ({
    fuzzy: [copy.title],
    substring: [copy.description, copy.schedule],
  }))
}

/** Props of the recommendation section. */
export interface ScheduleRecommendationsProps {
  /** Recommendations to list, already filtered by the search query. */
  readonly entries: readonly ScheduleRecommendationCopy[]
  /** Task-manager copy. */
  readonly t: (key: TaskManagerKey) => string
  /**
   * Start a new Session with a recommendation's request prefilled.
   * @param prompt - the recommendation's localized request.
   */
  readonly onUse: (prompt: string) => void
}

/** One recommendation tile, with the action that prefills a new Session from it. */
function RecommendationTile({ entry, baseId, onUse }: {
  readonly entry: ScheduleRecommendationCopy
  readonly baseId: string
  readonly onUse: (prompt: string) => void
}) {
  const { id, title, description, schedule, prompt } = entry
  const Glyph = GLYPHS[id]
  const choose = useCallback((): void => { onUse(prompt) }, [onUse, prompt])
  return (
    <li>
      <Button
        className={css.recommendation}
        aria-label={title}
        aria-describedby={`${baseId}-${id}-description ${baseId}-${id}-schedule`}
        onClick={choose}
      >
        <span className={css.tile}>
          <Glyph className={css.tileGlyph} />
          <IconPlusOutlineRegular className={css.tilePlus} size={18} />
        </span>
        <span className={css.recommendationContent}>
          <span className={css.recommendationTitle}>{title}</span>
          <span className={css.recommendationDetails}>
            <span id={`${baseId}-${id}-description`} className={css.recommendationDescription}>
              {description}
            </span>
            <span id={`${baseId}-${id}-schedule`} className={css.recommendationWhen}>
              <IconClockOutlineRegular className={css.whenGlyph} size={14} />
              {schedule}
            </span>
          </span>
        </span>
      </Button>
    </li>
  )
}

/**
 * Render the built-in recommendations as a two-column grid of tiles, each with
 * its title, description, and default run time.
 * @param props - copy and the prefill action.
 * @returns the section listing every recommendation.
 */
export function ScheduleRecommendations({ entries, onUse, t }: ScheduleRecommendationsProps): ReactNode {
  const baseId = useId()
  return (
    <section className={css.recommendations} aria-labelledby={`${baseId}-heading`} data-testid="schedule-recommendations">
      <h2 id={`${baseId}-heading`} className={css.recommendationsHeading}>{t('recommend.heading')}</h2>
      <ul className={css.recommendationGrid}>
        {entries.map(entry => (
          <RecommendationTile key={entry.id} entry={entry} baseId={baseId} onUse={onUse} />
        ))}
      </ul>
    </section>
  )
}
