import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import GroceryItemModal from './GroceryItemModal'
import { BehaviorSettingsContent } from './BehaviorSettingsModal'
import { BehaviorSettingsProvider } from '../hooks/BehaviorSettingsContext'
import { categorizeItem } from '../lib/firebase'
import { requestIncomingReview } from '../client/api/backgroundAiReview'
import type { Category } from '../types'

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}))

jest.mock('../lib/firebase', () => ({
  categorizeItem: jest.fn()
}))

jest.mock('../client/api/backgroundAiReview', () => ({
  requestIncomingReview: jest.fn()
}))

const categories: Category[] = [
  { key: 'dairy', name: 'מוצרי חלב', color: '#fff', icon: '🥛', protected: false, order: 1 },
  { key: 'other', name: 'אחר', color: '#fff', icon: '❓', protected: true, order: 2 }
]

describe('GroceryItemModal quantity/unit', () => {
  beforeEach(() => {
    localStorage.clear()
    ;(categorizeItem as jest.Mock).mockReset()
  })

  it.each([
    ['missing storage', null],
    ['invalid JSON', '{broken'],
    ['invalid preference', '{"showQuantityOnAdd":"true"}'],
    ['saved Off', '{"showQuantityOnAdd":false}']
  ])('hides quantity fields and adds without a quantity with %s', async (_scenario, storedSettings) => {
    if (storedSettings !== null) localStorage.setItem('fridge-behavior-v1:test', storedSettings)
    const user = userEvent.setup()
    const onAdd = jest.fn(() => Promise.resolve())
    render(
      <BehaviorSettingsProvider scope="test">
        <GroceryItemModal listName={null} onClose={jest.fn()} onAdd={onAdd} />
      </BehaviorSettingsProvider>
    )

    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('common:groceryItem.namePlaceholder'), 'חלב')
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))

    expect(onAdd).toHaveBeenCalledWith({ name: 'חלב', category: 'אחר', quantity: null, unit: null })
  })

  it('adds the item with a quantity and no unit', async () => {
    localStorage.setItem('fridge-behavior-v1:test', '{"showQuantityOnAdd":true}')
    const user = userEvent.setup()
    const onAdd = jest.fn(() => Promise.resolve())
    render(
      <BehaviorSettingsProvider scope="test">
        <GroceryItemModal listName={null} onClose={jest.fn()} onAdd={onAdd} />
      </BehaviorSettingsProvider>
    )

    await user.type(screen.getByPlaceholderText('common:groceryItem.namePlaceholder'), 'תפוחים')
    await user.type(screen.getByRole('spinbutton'), '5')
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))

    expect(onAdd).toHaveBeenCalledWith({ name: 'תפוחים', category: 'אחר', quantity: 5, unit: null })
  })

  it('shows a validation error and does not add when quantity is non-numeric', async () => {
    localStorage.setItem('fridge-behavior-v1:test', '{"showQuantityOnAdd":true}')
    const user = userEvent.setup()
    const onAdd = jest.fn()
    render(
      <BehaviorSettingsProvider scope="test">
        <GroceryItemModal listName={null} onClose={jest.fn()} onAdd={onAdd} />
      </BehaviorSettingsProvider>
    )

    await user.type(screen.getByPlaceholderText('common:groceryItem.namePlaceholder'), 'לחם')
    await user.type(screen.getByRole('spinbutton'), '-1')
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))

    expect(screen.getByText('common:quantityUnit.invalidQuantity')).toBeInTheDocument()
    expect(onAdd).not.toHaveBeenCalled()
    expect(categorizeItem).not.toHaveBeenCalled()
  })

  it('applies the saved Settings preference when reopening the add dialog', async () => {
    localStorage.setItem('fridge-behavior-v1:test', '{"purchaseGesture":"hold"}')
    const user = userEvent.setup()
    const onAdd = jest.fn()
    const view = (showDialog: boolean) => (
      <BehaviorSettingsProvider scope="test">
        <BehaviorSettingsContent />
        {showDialog && <GroceryItemModal listName={null} onClose={jest.fn()} onAdd={onAdd} />}
      </BehaviorSettingsProvider>
    )
    const { rerender, unmount } = render(view(false))
    const toggle = () => screen.getByRole('checkbox', { name: 'shoppingList:behavior.quantityOnAdd' })

    expect(toggle()).not.toBeChecked()
    await user.click(toggle())
    rerender(view(true))
    expect(screen.getByRole('spinbutton')).toBeInTheDocument()
    expect(screen.getByRole('combobox')).toBeInTheDocument()

    rerender(view(false))
    await user.click(toggle())
    rerender(view(true))
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()

    unmount()
    render(view(false))
    expect(toggle()).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'shoppingList:behavior.hold' })).toBeChecked()
  })
})

describe('GroceryItemModal initialName', () => {
  beforeEach(() => {
    ;(categorizeItem as jest.Mock).mockReset()
  })

  it('leaves the name field empty when initialName is not provided (unchanged FAB-triggered behavior)', () => {
    render(<GroceryItemModal listName={null} onClose={jest.fn()} onAdd={jest.fn()} />)
    expect(screen.getByPlaceholderText('common:groceryItem.namePlaceholder')).toHaveValue('')
  })

  it('pre-fills the name field with initialName when provided', () => {
    render(<GroceryItemModal listName={null} initialName="banana" onClose={jest.fn()} onAdd={jest.fn()} />)
    expect(screen.getByPlaceholderText('common:groceryItem.namePlaceholder')).toHaveValue('banana')
  })

  it('keeps the pre-filled name and skips remote classification by default', async () => {
    const user = userEvent.setup()
    const onAdd = jest.fn(() => Promise.resolve())
    render(<GroceryItemModal listName={null} initialName="banana" onClose={jest.fn()} onAdd={onAdd} />)

    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))

    expect(categorizeItem).not.toHaveBeenCalled()
    expect(requestIncomingReview).not.toHaveBeenCalled()
    expect(onAdd).toHaveBeenCalledWith({ name: 'banana', category: 'אחר', quantity: null, unit: null })
  })
})

describe('GroceryItemModal AI assistant', () => {
  const review = {
    actorUid: 'uid', listId: 'list', listName: null, reactivate: jest.fn(),
    entries: [{ key: 'a', item: 'לחם', bought: false, category: 'אחר', added_at: '' }]
  }

  beforeEach(() => {
    localStorage.clear()
    jest.mocked(requestIncomingReview).mockReset()
  })

  it('confirms the suggested spelling before saving the original quantity and known category', async () => {
    localStorage.setItem('fridge-behavior-v1:test', '{"showQuantityOnAdd":true}')
    jest.mocked(requestIncomingReview).mockResolvedValue({
      kind: 'completed', result: { matches: [], correctedName: 'חלב', category: 'מוצרי חלב' }
    })
    const user = userEvent.setup()
    const onAdd = jest.fn()
    render(
      <BehaviorSettingsProvider scope="test">
        <GroceryItemModal listName={null} review={review} categories={categories} onClose={jest.fn()} onAdd={onAdd} />
      </BehaviorSettingsProvider>
    )
    await user.type(screen.getByPlaceholderText('common:groceryItem.namePlaceholder'), 'חללב')
    await user.type(screen.getByRole('spinbutton'), '3')
    await user.click(screen.getByRole('checkbox'))
    expect(requestIncomingReview).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))
    expect(onAdd).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'shoppingList:unifiedAdd.correct' }))
    expect(requestIncomingReview).toHaveBeenCalledTimes(1)
    expect(onAdd).toHaveBeenCalledWith({ name: 'חלב', category: 'מוצרי חלב', quantity: 3, unit: null })
  })

  it('offers the original product when a correction collides with an existing name', async () => {
    jest.mocked(requestIncomingReview).mockResolvedValue({
      kind: 'completed', result: { matches: [], correctedName: 'לחם', category: 'מאפים' }
    })
    const user = userEvent.setup()
    const onAdd = jest.fn()
    const onAddCategory = jest.fn()
    const onClose = jest.fn()
    render(<GroceryItemModal listName={null} review={review} initialName="לחממ" onClose={onClose}
      onAdd={onAdd} onAddCategory={onAddCategory} />)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))
    expect(await screen.findByText('לחם')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'shoppingList:unifiedAdd.useExisting' }))
    expect(onAddCategory).not.toHaveBeenCalled()
    expect(onAdd).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('creates a suggested category once before adding the item', async () => {
    jest.mocked(requestIncomingReview).mockResolvedValue({
      kind: 'completed', result: { matches: [], correctedName: null, category: 'אוכל מוכן' }
    })
    const user = userEvent.setup()
    const onAdd = jest.fn(() => Promise.resolve())
    const onAddCategory = jest.fn(() => Promise.resolve())
    render(
      <GroceryItemModal
        listName={null}
        categories={categories}
        review={review}
        onClose={jest.fn()}
        onAdd={onAdd}
        onAddCategory={onAddCategory}
      />
    )

    await user.type(screen.getByPlaceholderText('common:groceryItem.namePlaceholder'), 'סושי')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'common:actions.add' }))

    expect(onAddCategory).toHaveBeenCalledTimes(1)
    expect(onAddCategory).toHaveBeenCalledWith(expect.objectContaining({ name: 'אוכל מוכן' }))
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ name: 'סושי', category: 'אוכל מוכן' }))
    expect(onAddCategory.mock.invocationCallOrder[0]).toBeLessThan(onAdd.mock.invocationCallOrder[0])
  })
})
