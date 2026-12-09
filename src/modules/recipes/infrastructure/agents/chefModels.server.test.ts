/** @jest-environment node */
jest.mock('@tanstack/react-start/server-only', () => ({}), { virtual: true })
import { createAgentChefGenerator, createAgentNutritionEstimator } from './chefModels.server'
import { runChefWorkflow } from './chefWorkflow'

const request = { listId: 'home', servings: 2, mealType: 'lunch' as const, language: 'en' as const,
  products: [{ groceryKey: 'tomato', name: 'Tomato', category: 'Vegetables' }] }
const response = (value: unknown) => Response.json({ id: 'test', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) } }] })
const recipe = { title: 'Tomato salad', description: 'Fresh tomatoes', estimatedTimeMinutes: 5,
  ingredients: [{ groceryKey: 'tomato', name: 'Tomato', quantity: null }], steps: ['Slice tomatoes.'], chefNotes: null }

it('runs the chef SDK through server grounding and keeps unknown nutrition unavailable', async () => {
  const send = jest.fn(async () => response({ recipes: [recipe], warnings: [] }))
  const generator = createAgentChefGenerator({ apiKey: 'test', model: 'test', fetch: send })
  const result = await runChefWorkflow(generator)({ ...request, runId: 'run-1' })
  expect(result.recipes[0].source.graphRunId).toBe('run-1')
  expect(result.recipes[0].selectedProducts[0].groceryKey).toBe('tomato')
  expect(result.recipes[0].nutrition.calories).toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
})
it('rejects invented ingredients after a structurally valid SDK response', async () => {
  const generator = createAgentChefGenerator({ apiKey: 'test', model: 'test', fetch: async () => response({
    recipes: [{ ...recipe, ingredients: [{ groceryKey: 'oil', name: 'Oil', quantity: null }] }], warnings: []
  }) })
  await expect(runChefWorkflow(generator)({ ...request, runId: 'run-1' })).rejects.toThrow('unselected')
})
it('runs nutrition only with explicit weights and validates returned recipe IDs', async () => {
  const send = jest.fn()
    .mockImplementationOnce(async () => response({ recipes: [recipe], warnings: [] }))
    .mockImplementationOnce(async () => response({ estimates: [{ recipeId: 'invented', nutrition: {
      calories: 10, proteinGrams: null, fatGrams: null, carbsGrams: null, fiberGrams: null, sugarGrams: null, sodiumMg: null
    } }], warnings: [] }))
  const provider = { apiKey: 'test', model: 'test', fetch: send }
  const result = await runChefWorkflow(createAgentChefGenerator(provider), createAgentNutritionEstimator(provider))({
    ...request, products: [{ ...request.products[0], quantity: 100, unit: 'g' }], runId: 'run-1'
  })
  expect(send).toHaveBeenCalledTimes(2)
  expect(result.recipes[0].nutrition.calories).toBeNull()
  expect(result.warnings).toContain('Nutrition estimates are unavailable; no values were invented.')
})

it('normalizes an empty model chef note to null before domain validation', async () => {
  const generator = createAgentChefGenerator({ apiKey: 'test', model: 'test', fetch: async () => response({
    recipes: [{ ...recipe, chefNotes: '   ' }], warnings: []
  }) })
  const result = await runChefWorkflow(generator)({ ...request, runId: 'empty-note' })
  expect(result.recipes[0].chefNotes).toBeNull()
})
