import { z } from 'zod'
import { OTHER_CATEGORY_NAME } from '../../../lib/categories'
import { normalizeName } from '../../../lib/normalizeName'

export const BACKGROUND_REVIEW_ITEM_LIMIT = 300

const draftName = z.string().trim().min(1).max(100)

export const backgroundReviewRequestSchema = z.object({
  version: z.string().regex(/^[a-f0-9]{64}$/),
  language: z.enum(['en', 'he']),
  incoming: z.object({ name: draftName, listName: z.string().min(1).max(200).nullable() }).strict().optional()
}).strict()

export const incomingReviewResultSchema = z.object({
  matches: z.array(z.object({
    key: z.string().min(1).max(200),
    kind: z.enum(['duplicate', 'possible_duplicate'])
  }).strict()).max(12),
  correctedName: draftName.nullable(),
  category: draftName.nullable()
}).strict()

export type IncomingReviewResult = z.infer<typeof incomingReviewResultSchema>

export type BackgroundReviewItem = {
  key: string
  item: string
  bought: boolean
  list_name: string | null
  category?: string
}

export const backgroundReviewItems = (entries: readonly (Omit<BackgroundReviewItem, 'list_name'> & { list_name?: string | null })[]): BackgroundReviewItem[] =>
  entries
    .filter(({ key, item }) => typeof key === 'string' && typeof item === 'string' && Boolean(item.trim()))
    .map(({ key, item, bought, list_name, category }) => ({
      key,
      item,
      bought: bought === true,
      list_name: typeof list_name === 'string' && list_name ? list_name : null,
      ...(typeof category === 'string' && category ? { category } : {})
    }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

// Only regular Hebrew inflections with a stem of at least three letters.
const finalLetters: Record<string, string> = { כ: 'ך', מ: 'ם', נ: 'ן', פ: 'ף', צ: 'ץ' }
const reviewWord = (word: string) => word
  .replace(/^([א-ת]{3,})ים$/, (_, stem: string) => stem.replace(/[כמנפצ]$/, letter => finalLetters[letter]))
  .replace(/^([א-ת]{3,})ות$/, '$1ה')
  .replace(/ייה$/, 'יה')

export const groceryReviewName = (name: string) => {
  const normalized = normalizeName(name).normalize('NFC').replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g, '')
  const words = normalized.split(/\s+/).map(reviewWord)
  // Keep numbers and units in their original positions.
  if (words.length === 2 && words.every(word => /^\p{L}+$/u.test(word))) words.sort()
  return words.join(' ')
}

export const BACKGROUND_REVIEW_CATEGORY_LIMIT = 100
export const BACKGROUND_REVIEW_CATEGORY_CORRECTION_LIMIT = BACKGROUND_REVIEW_ITEM_LIMIT

export const isUncategorizedReviewItem = ({ category }: BackgroundReviewItem, categories: ReadonlySet<string>): boolean =>
  !category?.trim() || category.trim() === OTHER_CATEGORY_NAME || category.trim().toLowerCase() === 'other' || !categories.has(category)

export const isReviewCategoryName = (name: string): boolean =>
  Boolean(name.trim()) && name !== OTHER_CATEGORY_NAME && name.toLowerCase() !== 'other' && !/[\u0000-\u001f\u007f]/.test(name)

const reviewKey = z.string().min(1).max(200).regex(/^[^.#$/\[\]\u0000-\u001f\u007f]+$/)

export const applyBackgroundReviewSchema = z.object({
  actorUid: z.string().min(1).max(128),
  operationId: z.string().uuid(),
  version: backgroundReviewRequestSchema.shape.version,
  removals: z.array(reviewKey).max(120),
  renames: z.array(z.object({ key: reviewKey, name: z.string().trim().min(1).max(200) }).strict()).max(15),
  categoryChanges: z.array(z.object({ key: reviewKey, category: z.string().trim().min(1).max(100), createCategory: z.boolean().optional() }).strict()).max(BACKGROUND_REVIEW_CATEGORY_CORRECTION_LIMIT).default([])
}).strict().refine(({ removals, renames, categoryChanges }) => {
  const nameKeys = [...removals, ...renames.map(({ key }) => key)]
  const categoryKeys = [...removals, ...categoryChanges.map(({ key }) => key)]
  return nameKeys.length + categoryChanges.length > 0 &&
    new Set(nameKeys).size === nameKeys.length && new Set(categoryKeys).size === categoryKeys.length
}, 'Select distinct items')
