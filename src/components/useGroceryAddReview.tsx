import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { backgroundReviewItems, groceryReviewName, type IncomingReviewResult } from '../modules/ai'
import { OTHER_CATEGORY_NAME } from '../lib/categories'
import { normalizeName } from '../lib/normalizeName'
import type { Category, GroceryItem } from '../types'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog'
import { Label } from './ui/label'

export type AddReviewContext = {
  listId: string
  listName: string | null
  actorUid: string | null
  entries: GroceryItem[]
  reactivate: (entry: GroceryItem) => Promise<unknown>
}

type Match = { entry: GroceryItem; kind: 'duplicate' | 'possible_duplicate' }
type Decision = 'cancel' | 'separate' | 'correct' | GroceryItem
type Choice = {
  name: string
  matches: Match[]
  correction: string | null
  decide: (decision: Decision) => void
}

type Options = {
  review?: AddReviewContext
  categories: Category[]
  onAddCategory?: (category: { name: string; color: string; icon: string; order: number }) => PromiseLike<unknown>
  saving: boolean
}

const snapshot = (entries: GroceryItem[]) => JSON.stringify(backgroundReviewItems(entries))

export function useGroceryAddReview({ review, categories, onAddCategory, saving }: Options) {
  const { t, i18n } = useTranslation()
  const [enabled, setEnabled] = useState(false)
  const [choice, setChoice] = useState<Choice | null>(null)
  const entries = review?.entries ?? []
  const latest = useRef(entries)
  latest.current = entries

  const add = async (name: string, save: (name: string, category: string) => PromiseLike<unknown>, signal: AbortSignal) => {
    const original = snapshot(entries)
    const assertCurrent = () => {
      signal.throwIfAborted()
      if (snapshot(latest.current) !== original) throw new Error(t('shoppingList:unifiedAdd.changed'))
    }
    const localMatches = (value: string): Match[] => {
      const normalized = groceryReviewName(value)
      return entries.filter(entry => groceryReviewName(entry.item) === normalized)
        .map(entry => ({ entry, kind: 'duplicate' }))
    }

    let matches = localMatches(name)
    let suggestion: IncomingReviewResult | undefined
    if (!matches.length && enabled && review?.actorUid && entries.length) {
      const { requestIncomingReview } = await import('../client/api/backgroundAiReview')
      assertCurrent()
      const response = await requestIncomingReview(review.listId, original, { name, listName: review.listName },
        i18n?.language === 'en' ? 'en' : 'he', review.actorUid, signal).catch(() => null)
      assertCurrent()
      if (!response) throw new Error(t('shoppingList:unifiedAdd.unavailable'))
      if (response.kind === 'rate_limited') throw new Error(t('shoppingList:unifiedAdd.wait', { seconds: response.seconds }))
      suggestion = response.result
      matches = suggestion.matches.map(({ key, kind }) => {
        const entry = entries.find(item => item.key === key)
        if (!entry) throw new Error(t('shoppingList:unifiedAdd.unavailable'))
        return { entry, kind }
      })
      // A spelling correction can itself be an existing product.
      if (suggestion.correctedName) {
        for (const match of localMatches(suggestion.correctedName)) {
          if (!matches.some(({ entry }) => entry.key === match.entry.key)) matches.push(match)
        }
      }
    }

    // Restoring a purchased copy must not create a second active row with the same name.
    matches = matches.map(match => {
      if (!match.entry.bought) return match
      const active = entries.find(entry => !entry.bought && normalizeName(entry.item) === normalizeName(match.entry.item))
      return active ? { ...match, entry: active } : match
    }).filter(({ entry }, index, all) => all.findIndex(match => match.entry.key === entry.key) === index)

    let selectedName = name
    const correction = !matches.length && suggestion?.correctedName && normalizeName(suggestion.correctedName) !== normalizeName(name)
      ? suggestion.correctedName : null
    if (matches.length || correction) {
      const decision = await new Promise<Decision>((resolve) => {
        const cancel = () => decide('cancel')
        const decide = (decision: Decision) => {
          signal.removeEventListener('abort', cancel)
          setChoice(null)
          resolve(decision)
        }
        signal.addEventListener('abort', cancel, { once: true })
        setChoice({ name, matches, correction, decide })
      })
      if (decision === 'cancel') return false
      assertCurrent()
      if (typeof decision === 'object') {
        if (decision.bought && review) await review.reactivate(decision)
        if (!signal.aborted) setEnabled(false)
        return true
      }
      if (decision === 'correct' && correction) selectedName = correction
    }

    const category = suggestion?.category
    const known = categories.find(item => normalizeName(item.name) === normalizeName(category))
    if (category && !known && onAddCategory) {
      const order = categories.reduce((max, item) => Math.max(max, item.order ?? 0), 0) + 1
      await onAddCategory({ name: category, color: '#94a3b8', icon: '📌', order })
      assertCurrent()
    }
    await save(selectedName, known?.name ?? category ?? OTHER_CATEGORY_NAME)
    if (!signal.aborted) setEnabled(false)
    return true
  }

  const checkbox = review?.actorUid && (
    <div className="px-1">
      <Label className="min-h-9 w-fit cursor-pointer flex-row items-center gap-2">
        <Checkbox checked={enabled && entries.length > 0} disabled={saving || !entries.length}
          onCheckedChange={value => setEnabled(value === true)} />
        {t('shoppingList:unifiedAdd.useAI')}
      </Label>
      {enabled && entries.length > 0 && (
        <p className="mb-1 text-xs text-muted-foreground">{t('shoppingList:unifiedAdd.disclosure')}</p>
      )}
    </div>
  )

  const dialog = choice && (
    <Dialog open onOpenChange={open => { if (!open) choice.decide('cancel') }}>
      <DialogContent hideClose>
        <DialogHeader>
          <DialogTitle className="break-words">
            {t(choice.correction ? 'shoppingList:unifiedAdd.correctTitle' : 'shoppingList:unifiedAdd.reviewTitle', { name: choice.name })}
          </DialogTitle>
          <DialogDescription>
            {t(choice.correction ? 'shoppingList:unifiedAdd.correctHelp' : 'shoppingList:unifiedAdd.reviewHelp')}
          </DialogDescription>
        </DialogHeader>
        {choice.matches.map(({ entry, kind }) => (
          <div key={entry.key} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
            <div className="min-w-0 break-words">
              <strong><bdi>{entry.item}</bdi></strong>
              {entry.quantity != null && <span className="text-sm"> · {entry.quantity} {entry.unit}</span>}
              <div className="text-xs text-muted-foreground">
                {t(kind === 'duplicate' ? 'shoppingList:unifiedAdd.exact' : 'shoppingList:unifiedAdd.possible')}
                {entry.bought && ' · ' + t('shoppingList:unifiedAdd.purchased')}
              </div>
            </div>
            <Button className="shrink-0 px-3" onClick={() => choice.decide(entry)}>
              {t(entry.bought ? 'shoppingList:unifiedAdd.restore' : 'shoppingList:unifiedAdd.useExisting')}
            </Button>
          </div>
        ))}
        {choice.correction && <Button className="h-auto whitespace-normal break-words" onClick={() => choice.decide('correct')}>
          {t('shoppingList:unifiedAdd.correct', { name: choice.correction })}
        </Button>}
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" onClick={() => choice.decide('cancel')}>{t('common:actions.cancel')}</Button>
          {!choice.matches.some(({ entry }) => normalizeName(entry.item) === normalizeName(choice.name)) && (
            <Button variant="secondary" onClick={() => choice.decide('separate')}>
              {t(choice.correction ? 'shoppingList:unifiedAdd.keepName' : 'shoppingList:unifiedAdd.addDistinct')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { add, checkbox, dialog }
}
