import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AiAssistantApiError, analyzeWithAi } from '../client/api/aiAssistant'
import { applyBackgroundAiReview, requestBackgroundAiReview } from '../client/api/backgroundAiReview'
import { sanitizeEmailKey } from '../lib/firebase'
import type { BackgroundReview } from '../hooks/useBackgroundAiReview'
import { buildAiAssistantRequest } from '../client/api/buildAiAssistantRequest'
import { useAuth } from '../hooks/AuthContext'
import { useDialogService } from '../hooks/DialogServiceContext'
import { useActiveList, useListApi } from '../hooks/ListContext'
import { normalizeName } from '../lib/normalizeName'
import { BACKGROUND_REVIEW_ITEM_LIMIT, backgroundReviewItems, type AiAssistantRequest, type AiInsightsResult } from '../modules/ai'
import type { GroceryItem } from '../types'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from './ui/dialog'

type AiAssistantModalProps = {
  onClose: () => void
  reviewItems?: Parameters<typeof backgroundReviewItems>[0]
  initialReview?: BackgroundReview
  isReviewCurrent?: (review: BackgroundReview) => boolean
}

type AnalysisMode = AiAssistantRequest['mode']
type ReviewApplyResult = {
  removed: number
  renamed: number
  skipped: number
  removedKeys: string[]
  renamedKeys: string[]
  skippedKeys: string[]
  recategorized?: number
  recategorizedKeys?: string[]
}

export const aiErrorExplanationKey = (code: string) => {
  if (code === 'AI_TIMEOUT') return 'ai:errorExplanation.timeout'
  if (code === 'AI_INVALID_RESPONSE') return 'ai:errorExplanation.invalidResponse'
  if (code === 'NOT_CONFIGURED') return 'ai:errorExplanation.notConfigured'
  return 'ai:errorExplanation.unavailable'
}

export const uniqueSuggestedListName = (baseName: string, existingNames: string[]): string => {
  const existing = new Set(existingNames.map(normalizeName))
  if (!existing.has(normalizeName(baseName))) return baseName
  let suffix = 2
  while (existing.has(normalizeName(`${baseName} (${suffix})`))) suffix += 1
  return `${baseName} (${suffix})`
}

export default function AiAssistantModal({ onClose, initialReview, isReviewCurrent, reviewItems }: AiAssistantModalProps) {
  const { t, i18n } = useTranslation(['ai', 'common'])
  const { user } = useAuth()
  const { activeList } = useActiveList()
  const listApi = useListApi()
  const { confirm } = useDialogService()
  const [manualReview, setManualReview] = useState<BackgroundReview | null>(null)
  const activeReview = initialReview ?? manualReview
  const [mode, setMode] = useState<AnalysisMode | null>(initialReview ? 'list_review' : null)
  const [result, setResult] = useState<AiInsightsResult | null>(null)
  const [contextItems, setContextItems] = useState<Pick<GroceryItem, 'list_name'>[]>([])
  const [selectedDuplicateGroups, setSelectedDuplicateGroups] = useState<Set<number>>(new Set())
  const [selectedRenameKeys, setSelectedRenameKeys] = useState<Set<string>>(new Set())
  const [selectedCategoryKeys, setSelectedCategoryKeys] = useState<Set<string>>(new Set())
  const [ignoredCorrections, setIgnoredCorrections] = useState(0)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<AiAssistantApiError | Error | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [reviewApplyResult, setReviewApplyResult] = useState<ReviewApplyResult | null>(null)

  const actorUid = user && 'uid' in user && typeof user.uid === 'string' ? user.uid : null
  const listId = activeList ? sanitizeEmailKey(activeList.id) : null
  const scope = actorUid && listId ? JSON.stringify([actorUid, listId]) : null
  const currentScope = useRef(scope)
  currentScope.current = scope
  const submission = useRef<AbortController | null>(null)
  const operation = useRef<{ payload: string; id: string; selection: string } | null>(null)
  const selection = JSON.stringify([scope, activeReview?.snapshot, [...selectedDuplicateGroups].sort(), [...selectedRenameKeys].sort(), [...selectedCategoryKeys].sort()])
  const canReplay = operation.current?.selection === selection
  const staleBackgroundReview = activeReview && !isReviewCurrent?.(activeReview) && !canReplay
  useEffect(() => () => { submission.current?.abort() }, [scope])

  const runAnalysis = async (nextMode: AnalysisMode) => {
    setMode(nextMode)
    setResult(null)
    setError(null)
    setStatus(null)
    setReviewApplyResult(null)
    setLoading(true)
    try {
      const language = i18n.language === 'en' ? 'en' : 'he'
      if (nextMode === 'list_review') {
        if (!scope || !actorUid || !listId || !reviewItems) throw new Error(t('ai:review.unavailable'))
        const items = backgroundReviewItems(reviewItems)
        if (items.length > BACKGROUND_REVIEW_ITEM_LIMIT) throw new Error(t('common:duplicateReview.background.blocked'))
        const snapshot = JSON.stringify(items)
        const controller = new AbortController()
        submission.current = controller
        const response = await requestBackgroundAiReview(listId, snapshot, language, actorUid, controller.signal)
          .catch(() => ({ kind: 'failed' as const }))
        if (controller.signal.aborted || currentScope.current !== scope) return
        if (response.kind === 'stale') throw new Error(t('ai:review.stale'))
        if (response.kind === 'ineligible') throw new Error(t('common:duplicateReview.background.blocked'))
        if (response.kind === 'rate_limited') throw new Error(t('ai:review.wait', { seconds: response.seconds }))
        if (response.kind !== 'completed') throw new Error(t('ai:review.unavailable'))
        setManualReview({ scope, snapshot, items, result: response.result })
        return
      }
      const context = await listApi.getAiRetrievalContext()
      setContextItems(context.items)
      const response = await analyzeWithAi(buildAiAssistantRequest({
        mode: nextMode,
        language,
        householdName: activeList?.name || t('ai:title'),
        context
      }))
      if (response.result.mode !== 'insights') throw new AiAssistantApiError(502, 'AI_INVALID_RESPONSE', t('ai:loadError'))
      setResult(response.result)
      setIgnoredCorrections(response.ignoredCorrectionCount)
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error('Unknown AI request failure'))
    } finally {
      setLoading(false)
    }
  }

  const createProposedList = async () => {
    if (!result || result.mode !== 'insights' || !result.proposedList) return
    const listName = uniqueSuggestedListName(
      result.proposedList.name,
      contextItems.flatMap((item) => (item.list_name ? [item.list_name] : []))
    )
    if (!(await confirm(t('ai:createConfirm', { listName, count: result.proposedList.items.length })))) return
    setApplying(true)
    setStatus(null)
    try {
      const created = await listApi.createSuggestedList(listName, result.proposedList.items, user)
      setStatus(t('ai:createSuccess', { listName, count: created.created }))
    } catch {
      setStatus(t('ai:applyError'))
    } finally {
      setApplying(false)
    }
  }

  const applyReview = async () => {
    if (!activeReview || !listId || !actorUid || activeReview.scope !== scope || applying) return
    const { result } = activeReview
    const removals = result.duplicates
      .filter((_, index) => selectedDuplicateGroups.has(index))
      .flatMap((group) => group.removeKeys)
    const renames = result.renames
      .filter((rename) => selectedRenameKeys.has(rename.key))
      .map((rename) => ({ key: rename.key, name: rename.suggestedName }))
    const categoryChanges = (result.categoryChanges ?? []).filter(({ key }) => selectedCategoryKeys.has(key))
      .map(({ key, category, createCategory }) => ({ key, category, ...(createCategory ? { createCategory } : {}) }))
    if (removals.length + renames.length + categoryChanges.length === 0) return
    const controller = new AbortController()
    submission.current?.abort()
    submission.current = controller
    if (staleBackgroundReview || !(await confirm(t(categoryChanges.length ? 'ai:reviewConfirmWithCategories' : 'ai:reviewConfirm', {
      removeCount: removals.length,
      renameCount: renames.length,
      categoryCount: categoryChanges.length
    })))) return
    if (controller.signal.aborted || currentScope.current !== scope || (!isReviewCurrent?.(activeReview) && !canReplay)) {
      setStatus(t('ai:review.stale'))
      return
    }

    setApplying(true)
    setStatus(null)
    try {
      const payload = JSON.stringify([scope, activeReview.snapshot, removals, renames, categoryChanges])
      if (operation.current?.payload !== payload) operation.current = { payload, id: crypto.randomUUID(), selection }
      const applied = await applyBackgroundAiReview(listId, activeReview.snapshot, removals, renames, {
        actorUid, operationId: operation.current.id, signal: controller.signal,
        ...(categoryChanges.length ? { categoryChanges } : {})
      })
      if (controller.signal.aborted || currentScope.current !== scope) return
      if (!applied) {
        operation.current = null
        setStatus(t('ai:review.stale'))
        return
      }
      setReviewApplyResult(applied)
      setStatus(t(applied.recategorized ? 'ai:reviewSuccessWithCategories' : 'ai:reviewSuccess', {
        removed: applied.removed, renamed: applied.renamed, skipped: applied.skipped,
        recategorized: applied.recategorized ?? 0
      }))
    } catch {
      setStatus(t('ai:applyError'))
    } finally {
      setApplying(false)
    }
  }

  const itemLabel = (key: string) => {
    const item = activeReview?.items.find((candidate) => candidate.key === key)
    if (!item) return t('ai:review.stale')
    return t('ai:review.itemWithList', {
      name: item.item,
      list: item.list_name || t('common:duplicateReview.background.mainList')
    })
  }
  const review = activeReview?.result
  const selectedRemovalCount = review?.duplicates
    .filter((_, index) => selectedDuplicateGroups.has(index))
    .reduce((count, group) => count + group.removeKeys.length, 0) ?? 0
  const resultForKeys = (keys: string[]) => {
    if (!reviewApplyResult) return null
    const applied = keys.filter((key) =>
      reviewApplyResult.removedKeys.includes(key) || reviewApplyResult.renamedKeys.includes(key) ||
      reviewApplyResult.recategorizedKeys?.includes(key)
    ).length
    const skipped = keys.length - applied
    return `${skipped > 0 ? '⚠' : '✓'} ${t('ai:review.itemResult', { applied, skipped })}`
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && onClose()}>
      <DialogContent
        closeLabel={t('common:actions.close')}
        className="max-h-[90vh] overflow-y-auto sm:max-w-[620px]"
      >
        <DialogHeader>
          <DialogTitle>{t(mode === 'list_review' ? 'ai:review.title' : 'ai:title')}</DialogTitle>
          <DialogDescription>{t(mode === 'list_review' ? 'ai:review.reviewBeforeApply' : 'ai:description')}</DialogDescription>
        </DialogHeader>

        {!mode && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Button className="h-auto min-h-24 flex-col whitespace-normal px-4 py-4" onClick={() => runAnalysis('insights')}>
              <span className="text-base">✨ {t('ai:insights.title')}</span>
              <span className="text-xs font-normal opacity-80">{t('ai:insights.description')}</span>
            </Button>
            <Button variant="secondary" className="h-auto min-h-24 flex-col whitespace-normal px-4 py-4" disabled={!reviewItems?.length} onClick={() => runAnalysis('list_review')}>
              <span className="text-base">🔎 {t('ai:review.title')}</span>
              <span className="text-xs font-normal opacity-80">{t('ai:review.description')}</span>
            </Button>
          </div>
        )}

        {loading && <p role="status" className="py-8 text-center text-sm text-muted-foreground">{t('ai:analyzing')}</p>}
        {error && (
          <div role="alert" className="rounded-xl border border-destructive/40 p-4 text-sm">
            <p className="m-0">{mode === 'list_review' ? error.message : t('ai:loadError')}</p>
            {mode === 'insights' && <>
              <p className="mb-0 mt-2 break-words font-mono text-xs text-muted-foreground">
                {error instanceof AiAssistantApiError
                  ? t('ai:errorDetails', { code: error.code, status: error.status, message: error.message })
                  : t('ai:errorDetails', { code: 'CLIENT_ERROR', status: '—', message: error.message })}
              </p>
              <p className="mb-0 mt-2 text-xs text-muted-foreground">
                {t(aiErrorExplanationKey(error instanceof AiAssistantApiError ? error.code : 'CLIENT_ERROR'))}
              </p>
            </>}
            <Button className="mt-3" size="sm" onClick={() => mode && runAnalysis(mode)}>{t('ai:retry')}</Button>
          </div>
        )}

        {result?.mode === 'insights' && (
          <div className="grid gap-4">
            <p className="m-0 text-xs text-muted-foreground">{t('ai:historyCoverage')}</p>
            {ignoredCorrections > 0 && <p className="m-0 text-xs text-muted-foreground">{t('ai:ignoredCorrections', { count: ignoredCorrections })}</p>}
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('ai:insights.summary')}</h3>
              {result.summary.length ? <ul className="m-0 list-disc ps-5">{result.summary.map((line) => <li key={line}>{line}</li>)}</ul> : <p className="m-0 text-sm text-muted-foreground">{t('ai:noSuggestions')}</p>}
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('ai:insights.nextSteps')}</h3>
              <ul className="m-0 list-disc ps-5">{result.nextSteps.map((line) => <li key={line}>{line}</li>)}</ul>
            </section>
            {result.proposedList && (
              <section className="rounded-xl border border-border p-4">
                <h3 className="m-0 text-sm font-semibold">{t('ai:insights.proposedList', { listName: result.proposedList.name })}</h3>
                <ul className="mb-0 mt-2 list-disc ps-5 text-sm">
                  {result.proposedList.items.map((item) => <li key={item.name}><span className="font-medium">{item.name}</span> · {item.reason}</li>)}
                </ul>
                <Button className="mt-3" size="sm" onClick={createProposedList} disabled={applying || result.proposedList.items.length === 0}>
                  {applying ? t('common:actions.adding') : t('ai:createList')}
                </Button>
              </section>
            )}
          </div>
        )}

        {review && (
          <div className="grid gap-4">
            <p className="m-0 text-xs text-muted-foreground">{t('ai:review.suggestionLimits')}</p>
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('ai:review.duplicates')}</h3>
              {review.duplicates.length === 0 ? <p className="m-0 text-sm text-muted-foreground">{t('ai:noSuggestions')}</p> : review.duplicates.map((group, index) => (
                <label key={`${group.keepKey}-${index}`} className="mb-2 flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm">
                  <Checkbox checked={selectedDuplicateGroups.has(index)} onCheckedChange={() => setSelectedDuplicateGroups((current) => { const next = new Set(current); next.has(index) ? next.delete(index) : next.add(index); return next })} disabled={applying || Boolean(reviewApplyResult)} />
                  <span><span className="font-medium">{t('ai:review.keep', { name: itemLabel(group.keepKey) })}</span><br />{t('ai:review.remove', { names: group.removeKeys.map(itemLabel).join(', ') })}<br /><span className="text-xs text-muted-foreground">{group.reason}</span>{reviewApplyResult && selectedDuplicateGroups.has(index) && <><br /><span className="text-xs font-medium text-primary">{resultForKeys(group.removeKeys)}</span></>}</span>
                </label>
              ))}
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('ai:review.renames')}</h3>
              {review.renames.length === 0 ? <p className="m-0 text-sm text-muted-foreground">{t('ai:noSuggestions')}</p> : review.renames.map((rename) => (
                <label key={rename.key} className="mb-2 flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm">
                  <Checkbox checked={selectedRenameKeys.has(rename.key)} onCheckedChange={() => setSelectedRenameKeys((current) => { const next = new Set(current); next.has(rename.key) ? next.delete(rename.key) : next.add(rename.key); return next })} disabled={applying || Boolean(reviewApplyResult)} />
                  <span><span className="font-medium">{itemLabel(rename.key)} → {rename.suggestedName}</span><br /><span className="text-xs text-muted-foreground">{rename.reason}</span>{reviewApplyResult && selectedRenameKeys.has(rename.key) && <><br /><span className="text-xs font-medium text-primary">{resultForKeys([rename.key])}</span></>}</span>
                </label>
              ))}
            </section>
            {Boolean(review.categoryChanges?.length) && (
              <section>
                <h3 className="mb-2 text-sm font-semibold">{t('ai:review.categories')}</h3>
                {review.categoryChanges?.map(({ key, category, reason, createCategory }) => (
                  <label key={key} className="mb-2 flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm">
                    <Checkbox
                      checked={selectedCategoryKeys.has(key)}
                      onCheckedChange={(checked) => setSelectedCategoryKeys((current) => {
                        const next = new Set(current)
                        if (checked) next.add(key)
                        else next.delete(key)
                        return next
                      })}
                      disabled={applying || Boolean(reviewApplyResult)}
                    />
                    <span>
                      {t(createCategory ? 'ai:review.createAndMoveCategory' : 'ai:review.moveCategory', { name: itemLabel(key), category })}<br />
                      <span className="text-xs text-muted-foreground">{reason}</span>
                      {reviewApplyResult && selectedCategoryKeys.has(key) &&
                        <><br /><span className="text-xs font-medium text-primary">{resultForKeys([key])}</span></>}
                    </span>
                  </label>
                ))}
              </section>
            )}
            {staleBackgroundReview && !reviewApplyResult && !applying && !status &&
              <p role="status">{t('ai:review.stale')}</p>}
            <Button onClick={applyReview} disabled={applying || Boolean(staleBackgroundReview) || Boolean(reviewApplyResult) || selectedRemovalCount + selectedRenameKeys.size + selectedCategoryKeys.size === 0}>
              {applying ? t('ai:applying') : t('ai:applySelected', { count: selectedRemovalCount + selectedRenameKeys.size + selectedCategoryKeys.size })}
            </Button>
          </div>
        )}

        {status && <p role="status" className="m-0 rounded-xl border border-border p-3 text-sm">{status}</p>}
        {mode && !loading && !activeReview && (
          <DialogFooter>
            <Button variant="secondary" onClick={() => { setMode(null); setResult(null); setError(null); setStatus(null); setReviewApplyResult(null) }} disabled={applying}>{t('ai:back')}</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
