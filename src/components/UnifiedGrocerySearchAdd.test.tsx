import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { requestIncomingReview } from '../client/api/backgroundAiReview'
import { enrichItemsWithAi } from '../client/api/aiItemEnrichment'
import { OTHER_CATEGORY_NAME } from '../lib/categories'
import type { Category, GroceryItem } from '../types'
import { UnifiedGrocerySearchAdd } from './UnifiedGrocerySearchAdd'

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' }
  })
}))

jest.mock('../client/api/backgroundAiReview', () => ({ requestIncomingReview: jest.fn() }))

jest.mock('../client/api/aiItemEnrichment', () => ({
  enrichItemsWithAi: jest.fn()
}))

const categories: Category[] = [
  { key: 'other', name: 'Other', color: '#fff', icon: '📌', protected: true, order: 1 }
]

const milk: GroceryItem = {
  key: 'milk',
  item: 'Milk',
  category: 'Other',
  bought: false,
  added_at: '2026-01-01T00:00:00.000Z'
}

const purchasedMilk: GroceryItem = { ...milk, key: 'purchased-milk', bought: true }

const deferred = <Value,>() => {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((done) => { resolve = done })
  return { promise, resolve }
}

const semanticResult = (
  classification: 'exact' | 'similar' | 'related' | 'distinct',
  status: 'ok' | 'provider_unavailable' | 'stale_request' | 'candidate_limit_exceeded' = 'ok'
) => ({
  status,
  evaluatedName: 'bread',
  snapshotId: 'a'.repeat(64),
  classification,
  matches: classification === 'distinct' ? [] : [{
    id: milk.key,
    name: milk.item,
    category: milk.category,
    bought: milk.bought,
    hidden: false,
    collapsed: false,
    matchType: classification === 'exact'
      ? 'exact' as const
      : classification === 'related'
        ? 'related' as const
        : 'similar' as const
  }],
  candidateCount: 1
})

const renderControl = (overrides: Partial<Parameters<typeof UnifiedGrocerySearchAdd>[0]> = {}) => {
  const props: Parameters<typeof UnifiedGrocerySearchAdd>[0] = {
    listId: 'list-1',
    entries: [],
    canEdit: true,
    addContext: { categories, onAdd: jest.fn() },
    onQueryChange: jest.fn(),
    onSemanticMatchesChange: jest.fn(),
    onMatch: jest.fn().mockResolvedValue({
      status: 'ok',
      evaluatedName: 'bread',
      snapshotId: 'a'.repeat(64),
      classification: 'distinct',
      matches: [],
      candidateCount: 0
    }),
    ...overrides
  }
  if (props.review) props.entries = props.review.entries
  return { ...render(<UnifiedGrocerySearchAdd {...props} />), props }
}

describe('UnifiedGrocerySearchAdd', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(requestIncomingReview).mockReset()
  })

  it('publishes an exact active item for in-place filtering and does not render a result dropdown', async () => {
    const onSemanticMatchesChange = jest.fn()
    const onAdd = jest.fn()
    const user = userEvent.setup()
    renderControl({
      entries: [milk],
      localOnly: true,
      onSemanticMatchesChange,
      addContext: { categories, onAdd }
    })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), ' milk ')

    await waitFor(() => expect(onSemanticMatchesChange).toHaveBeenLastCalledWith({
      listId: 'list-1',
      query: 'milk',
      matchIds: ['milk']
    }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(document.querySelector('.unified-grocery-results')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'shoppingList:unifiedAdd.showExisting' })).toBeDisabled()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('enables immediate creation without calling the semantic provider', async () => {
    const onMatch = jest.fn().mockRejectedValue(new Error('provider down'))
    const user = userEvent.setup()
    renderControl({ onMatch })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'bread')
    expect(screen.getByRole('button', { name: 'shoppingList:quickAdd.button' })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent('shoppingList:unifiedAdd.notFound')
    expect(onMatch).not.toHaveBeenCalled()
  })

  it('adds immediately when the selected list has more than 100 candidates', async () => {
    const onMatch = jest.fn()
    const onAdd = jest.fn().mockResolvedValue(undefined)
    const entries = Array.from({ length: 101 }, (_, index) => ({
      ...milk, key: `item-${index}`, item: `item ${index}`
    }))
    const user = userEvent.setup()
    renderControl({ entries, onMatch, addContext: { categories, onAdd } })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'new product{Enter}')
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('new product', OTHER_CATEGORY_NAME))
    expect(onMatch).not.toHaveBeenCalled()
  })

  it('adds the original item to Other without enrichment by default', async () => {
    const onAdd = jest.fn().mockResolvedValue(undefined)
    const onAddCategory = jest.fn()
    const user = userEvent.setup()
    renderControl({ addContext: { categories, onAdd, onAddCategory } })

    const input = screen.getByLabelText('shoppingList:unifiedAdd.label')
    await user.type(input, 'לבבות דקל{enter}')

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('לבבות דקל', 'אחר'))
    expect(enrichItemsWithAi).not.toHaveBeenCalled()
    expect(onAddCategory).not.toHaveBeenCalled()
  })

  it('keeps only failed and unconfirmed batch entries after an add failure', async () => {
    ;(enrichItemsWithAi as jest.Mock).mockResolvedValue({
      items: [
        { id: 'unified-add-0', correctedName: 'Milk', category: 'Other' },
        { id: 'unified-add-1', correctedName: 'Bread', category: 'Other' },
        { id: 'unified-add-2', correctedName: 'Eggs', category: 'Other' }
      ]
    })
    const onAdd = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    renderControl({ addContext: { categories, onAdd } })
    const input = screen.getByLabelText('shoppingList:unifiedAdd.label')

    await user.type(input, 'milk, bread, eggs{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    expect(input).toHaveValue('bread, eggs')
    expect(onAdd.mock.calls).toEqual([
      ['Milk', 'Other'],
      ['Bread', 'Other']
    ])
  })

  it('publishes a purchased exact item for the canonical list without allowing a duplicate add', async () => {
    const onSemanticMatchesChange = jest.fn()
    const onAdd = jest.fn()
    const user = userEvent.setup()
    renderControl({
      entries: [purchasedMilk],
      localOnly: true,
      onSemanticMatchesChange,
      addContext: { categories, onAdd }
    })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'milk')

    await waitFor(() => expect(onSemanticMatchesChange).toHaveBeenLastCalledWith({
      listId: 'list-1',
      query: 'milk',
      matchIds: ['purchased-milk']
    }))
    expect(screen.getByRole('button', { name: 'shoppingList:unifiedAdd.showExisting' })).toBeDisabled()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it.each(['provider_unavailable', 'candidate_limit_exceeded'] as const)(
    'adds without consulting a semantic provider returning %s',
    async (status) => {
      const onAdd = jest.fn().mockResolvedValue(undefined)
      const onMatch = jest.fn().mockResolvedValue(semanticResult('distinct', status))
      const user = userEvent.setup()
      renderControl({ onMatch, addContext: { categories, onAdd } })

      await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'bread{Enter}')
      await waitFor(() => expect(onAdd).toHaveBeenCalledWith('bread', OTHER_CATEGORY_NAME))
      expect(onMatch).not.toHaveBeenCalled()
    }
  )

  it('does not write after a submitted batch becomes stale because the list changed', async () => {
    const enrichment = deferred<{ items: Array<{ id: string; correctedName: string; category: string }> }>()
    ;(enrichItemsWithAi as jest.Mock).mockReturnValue(enrichment.promise)
    const onAdd = jest.fn()
    const user = userEvent.setup()
    const rendered = renderControl({ addContext: { categories, onAdd } })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'milk, bread{Enter}')
    rendered.rerender(<UnifiedGrocerySearchAdd {...rendered.props} listId="list-2" />)
    await act(async () => enrichment.resolve({ items: [
      { id: 'unified-add-0', correctedName: 'Milk', category: 'Other' },
      { id: 'unified-add-1', correctedName: 'Bread', category: 'Other' }
    ] }))

    expect(onAdd).not.toHaveBeenCalled()
  })

  it('does not write after unmounting a submitted batch', async () => {
    const enrichment = deferred<{ items: Array<{ id: string; correctedName: string; category: string }> }>()
    ;(enrichItemsWithAi as jest.Mock).mockReturnValue(enrichment.promise)
    const onAdd = jest.fn()
    const user = userEvent.setup()
    const rendered = renderControl({ addContext: { categories, onAdd } })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'milk, bread{Enter}')
    rendered.unmount()
    await act(async () => enrichment.resolve({ items: [
      { id: 'unified-add-0', correctedName: 'Milk', category: 'Other' },
      { id: 'unified-add-1', correctedName: 'Bread', category: 'Other' }
    ] }))

    expect(onAdd).not.toHaveBeenCalled()
  })

  it('does not write when the query changes while batch enrichment is pending', async () => {
    const enrichment = deferred<{ items: Array<{ id: string; correctedName: string; category: string }> }>()
    ;(enrichItemsWithAi as jest.Mock).mockReturnValue(enrichment.promise)
    const onAdd = jest.fn()
    const user = userEvent.setup()
    renderControl({ addContext: { categories, onAdd } })
    const input = screen.getByLabelText('shoppingList:unifiedAdd.label')

    await user.type(input, 'milk, bread{Enter}')
    await waitFor(() => expect(enrichItemsWithAi).toHaveBeenCalledTimes(1))
    await user.clear(input)
    await user.type(input, 'eggs')
    await act(async () => enrichment.resolve({
      items: [
        { id: 'unified-add-0', correctedName: 'Milk', category: 'Other' },
        { id: 'unified-add-1', correctedName: 'Bread', category: 'Other' }
      ]
    }))

    expect(onAdd).not.toHaveBeenCalled()
  })

  it('does not start another write after a submitted batch becomes stale mid-write', async () => {
    ;(enrichItemsWithAi as jest.Mock).mockResolvedValue({
      items: [
        { id: 'unified-add-0', correctedName: 'Milk', category: 'Other' },
        { id: 'unified-add-1', correctedName: 'Bread', category: 'Other' }
      ]
    })
    const firstWrite = deferred<void>()
    const onAdd = jest.fn().mockReturnValueOnce(firstWrite.promise)
    const user = userEvent.setup()
    renderControl({ addContext: { categories, onAdd } })
    const input = screen.getByLabelText('shoppingList:unifiedAdd.label')

    await user.type(input, 'milk, bread{Enter}')
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1))
    await user.clear(input)
    await user.type(input, 'eggs')
    await act(async () => firstWrite.resolve())

    expect(onAdd).toHaveBeenCalledTimes(1)
  })

  it('uses deterministic local matching and addition without server or AI calls', async () => {
    const onMatch = jest.fn()
    const onAdd = jest.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderControl({ localOnly: true, onMatch, addContext: { categories, onAdd } })

    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'bread')
    await user.click(await screen.findByRole('button', { name: 'shoppingList:quickAdd.button' }))

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('bread', OTHER_CATEGORY_NAME))
    expect(onMatch).not.toHaveBeenCalled()
    expect(enrichItemsWithAi).not.toHaveBeenCalled()
  })

  it('clears published semantic IDs when the query is cleared', async () => {
    const onSemanticMatchesChange = jest.fn()
    const user = userEvent.setup()
    renderControl({ entries: [milk], localOnly: true, onSemanticMatchesChange })
    await user.type(screen.getByLabelText('shoppingList:unifiedAdd.label'), 'mil')
    await waitFor(() => expect(onSemanticMatchesChange).toHaveBeenLastCalledWith({
      listId: 'list-1',
      query: 'mil',
      matchIds: ['milk']
    }))
    await user.clear(screen.getByLabelText('shoppingList:unifiedAdd.label'))

    await waitFor(() => expect(onSemanticMatchesChange).toHaveBeenLastCalledWith({
      listId: 'list-1',
      query: '',
      matchIds: []
    }))
  })
})

describe('review on single-item submission', () => {
  const review = { actorUid: 'uid', listId: 'list-1', listName: null, entries: [milk], reactivate: jest.fn() }
  const input = () => screen.getByLabelText('shoppingList:unifiedAdd.label')
  const checkbox = () => screen.getByRole('checkbox', { name: 'shoppingList:unifiedAdd.useAI' })
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(requestIncomingReview).mockReset()
  })

  it('prefers an active row when the same product also has a purchased copy', async () => {
    const user = userEvent.setup()
    const entries = [purchasedMilk, milk].map(entry => ({ ...entry, item: 'מלפפונים חמוצים' }))
    const { props } = renderControl({ review: { ...review, entries } })
    await user.type(input(), 'מלפפון חמוץ{Enter}')
    expect(await screen.findByText('מלפפונים חמוצים')).toBeVisible()
    expect(screen.queryByText('shoppingList:unifiedAdd.restore')).not.toBeInTheDocument()
    await user.click(screen.getByText('shoppingList:unifiedAdd.useExisting'))
    expect(props.addContext.onAdd).not.toHaveBeenCalled()
    expect(requestIncomingReview).not.toHaveBeenCalled()
  })

  it('restores a purchased local match only after confirmation, even with AI checked', async () => {
    const user = userEvent.setup()
    const existing = { ...purchasedMilk, item: 'טבעות זיתים' }
    const { props } = renderControl({ review: { ...review, entries: [existing] } })
    await user.click(checkbox())
    await user.type(input(), 'זיתים טבעות{Enter}')
    expect(await screen.findByText(existing.item)).toBeVisible()
    await user.click(screen.getByText('common:actions.cancel'))
    expect(input()).toHaveValue('זיתים טבעות')
    expect(review.reactivate).not.toHaveBeenCalled()
    await user.type(input(), '{Enter}')
    await user.click(await screen.findByText('shoppingList:unifiedAdd.restore'))
    expect(review.reactivate).toHaveBeenCalledWith(existing)
    expect(props.addContext.onAdd).not.toHaveBeenCalled()
    expect(requestIncomingReview).not.toHaveBeenCalled()
  })

  it('checks only on opt-in submit, shows names, and waits for a decision before saving separately', async () => {
    const user = userEvent.setup()
    const existing = { ...milk, key: 'private-key', item: 'טחינה גולמית' }
    jest.mocked(requestIncomingReview).mockResolvedValue({
      kind: 'completed', result: { matches: [{ key: existing.key, kind: 'possible_duplicate' }], correctedName: null, category: null }
    })
    const { props } = renderControl({ review: { ...review, entries: [existing] } })
    expect(checkbox()).not.toBeChecked()
    await user.click(checkbox())
    await user.type(input(), 'טחינה')
    expect(requestIncomingReview).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(await screen.findByText(existing.item)).toBeVisible()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(existing.key)
    expect(props.addContext.onAdd).not.toHaveBeenCalled()
    expect(requestIncomingReview).toHaveBeenCalledTimes(1)
    expect(requestIncomingReview).toHaveBeenCalledWith('list-1', expect.any(String),
      { name: 'טחינה', listName: null }, 'en', 'uid', expect.any(AbortSignal))
    await user.click(screen.getByText('shoppingList:unifiedAdd.addDistinct'))
    expect(props.addContext.onAdd).toHaveBeenCalledWith('טחינה', OTHER_CATEGORY_NAME)
    expect(enrichItemsWithAi).not.toHaveBeenCalled()
    expect(checkbox()).not.toBeChecked()
  })

  it('keeps the draft when AI fails and lets the user explicitly retry without AI', async () => {
    const user = userEvent.setup()
    jest.mocked(requestIncomingReview).mockRejectedValue(new Error('offline'))
    const { props } = renderControl({ review })
    await user.click(checkbox())
    await user.type(input(), 'Cheese{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('shoppingList:unifiedAdd.unavailable')
    expect(props.addContext.onAdd).not.toHaveBeenCalled()
    await user.click(checkbox())
    await user.type(input(), '{Enter}')
    expect(props.addContext.onAdd).toHaveBeenCalledWith('Cheese', OTHER_CATEGORY_NAME)
    expect(requestIncomingReview).toHaveBeenCalledTimes(1)
  })

  it.each(['query', 'list', 'contents'])('discards an AI response after the %s changes', async (change) => {
    const user = userEvent.setup()
    const pending = deferred<Awaited<ReturnType<typeof requestIncomingReview>>>()
    jest.mocked(requestIncomingReview).mockReturnValue(pending.promise)
    const { props, rerender } = renderControl({ review })
    await user.click(checkbox())
    await user.type(input(), 'Bread{Enter}')
    expect(requestIncomingReview).toHaveBeenCalledTimes(1)
    if (change === 'query') await user.clear(input())
    if (change === 'list') rerender(<UnifiedGrocerySearchAdd {...props} listId="other" />)
    if (change === 'contents') rerender(<UnifiedGrocerySearchAdd {...props} review={{ ...review, entries: [purchasedMilk] }} />)
    await act(async () => pending.resolve({
      kind: 'completed', result: { matches: [], correctedName: null, category: null }
    }))
    expect(props.addContext.onAdd).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
