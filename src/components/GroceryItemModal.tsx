import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NO_UNIT, OTHER_UNIT, UNIT_PRESETS, resolveQuantityUnit } from '../lib/units'
import { useGroceryAddReview, type AddReviewContext } from './useGroceryAddReview'
import { useBehaviorSettings } from '../hooks/BehaviorSettingsContext'
import type { Category } from '../types'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

interface GroceryItemModalProps {
  listName: string | null
  review?: AddReviewContext
  // Pre-fills the name field — used when this modal is opened from the shopping
  // list search's "no results, add it?" prompt (SearchSuggestAdd) instead of the
  // usual empty-start FAB. Absent/undefined leaves the field empty as before.
  initialName?: string
  categories?: Category[]
  onClose: () => void
  onAdd: (item: {
    name: string
    category: string
    quantity?: number | null
    unit?: string | null
  }) => Promise<unknown> | PromiseLike<unknown>
  onAddCategory?: (category: {
    name: string
    color: string
    icon?: string
    order?: number
  }) => Promise<unknown> | PromiseLike<unknown>
}

export default function GroceryItemModal({
  listName,
  review,
  initialName,
  categories = [],
  onClose,
  onAdd,
  onAddCategory
}: GroceryItemModalProps) {
  const { t } = useTranslation()
  const { settings: { showQuantityOnAdd } } = useBehaviorSettings()
  const [name, setName] = useState(initialName ?? '')
  const [quantityText, setQuantityText] = useState('')
  const [unit, setUnit] = useState<string>(NO_UNIT)
  const [customUnit, setCustomUnit] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submission = useRef<AbortController | null>(null)
  useEffect(() => () => submission.current?.abort(), [])
  const single = useGroceryAddReview({ review, categories, onAddCategory, saving })

  const resolved = showQuantityOnAdd
    ? resolveQuantityUnit({ quantityText, unit, customUnit })
    : { quantity: null, unit: null, error: null }
  const trimmed = name.trim()

  const handleAdd = async () => {
    if (saving) return
    if (!trimmed) {
      setError(t('common:groceryItem.nameRequired'))
      return
    }

    if (resolved.error) {
      setError(t(`common:quantityUnit.${resolved.error}`))
      return
    }

    setSaving(true)
    setError(null)
    const controller = new AbortController()
    submission.current = controller
    try {
      const added = await single.add(trimmed, (name, category) => onAdd({
        name, category, quantity: resolved.quantity, unit: resolved.unit
      }), controller.signal)
      if (added && !controller.signal.aborted) onClose()
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(t('shoppingList:quickAdd.failed', { message: err instanceof Error ? err.message : String(err) }))
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('common:groceryItem.title', { listName: listName ?? t('shoppingList:listPicker.permanentList') })}</DialogTitle>
        </DialogHeader>

        <Input
          placeholder={t('common:groceryItem.namePlaceholder')}
          value={name}
          maxLength={100}
          disabled={saving}
          onChange={(e) => setName(e.target.value)}
        />

        {showQuantityOnAdd && (
          <>
            <div className="modal-input-row">
              <Label>
                {t('stock:editModal.quantity')}
                <Input
                  disabled={saving}
                  type="number"
                  min="0"
                  step="any"
                  value={quantityText}
                  onChange={(e) => setQuantityText(e.target.value)}
                />
              </Label>
              <Label>
                {t('stock:editModal.unit')}
                <Select disabled={saving} value={unit} onValueChange={setUnit}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_UNIT}>{t('common:quantityUnit.noUnit')}</SelectItem>
                    {UNIT_PRESETS.map((u) => (
                      <SelectItem key={u} value={u}>
                        {u}
                      </SelectItem>
                    ))}
                    <SelectItem value={OTHER_UNIT}>{t('stock:editModal.otherUnit')}</SelectItem>
                  </SelectContent>
                </Select>
              </Label>
            </div>

            {unit === OTHER_UNIT && (
              <Input
                placeholder={t('stock:editModal.customUnitPlaceholder')}
                disabled={saving}
                value={customUnit}
                onChange={(e) => setCustomUnit(e.target.value)}
              />
            )}
          </>
        )}

        {single.checkbox}
        {single.dialog}
        {error && <div role="alert" className="text-sm text-destructive">{error}</div>}

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common:actions.cancel')}
          </Button>
          <Button onClick={handleAdd} disabled={saving}>
            {saving ? t('shoppingList:quickAdd.adding') : t('common:actions.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
