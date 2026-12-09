import '@tanstack/react-start/server-only'

import { createAgentChefGenerator, createAgentNutritionEstimator } from '../agents/chefModels.server'
import {
  createCompiledPersonalChefGraph,
  createDeterministicChefGenerator,
  createDeterministicNutritionEstimator
} from './personalChefGraph'

const apiKey = process.env.OPENAI_API_KEY?.trim()
const model = process.env.PERSONAL_CHEF_MODEL?.trim() || 'gpt-5.4-mini'
const provider = apiKey ? { apiKey, model } : null
const generator = provider ? createAgentChefGenerator(provider) : createDeterministicChefGenerator()
const nutritionEstimator = provider && process.env.PERSONAL_CHEF_NUTRITION_ENABLED === 'true'
  ? createAgentNutritionEstimator(provider)
  : createDeterministicNutritionEstimator()

/**
 * LangGraph Studio entry point.
 *
 * Invoke with the initial graph state:
 * {
 *   "runId": "local-chef-test-1",
 *   "request": {
 *     "listId": "local-list",
 *     "servings": 2,
 *     "mealType": "quick_dinner",
 *     "preferences": "no oven",
 *     "language": "en",
 *     "products": [
 *       { "groceryKey": "-eggs", "name": "eggs", "category": "Dairy", "quantity": 6, "unit": "pcs" },
 *       { "groceryKey": "-tomato", "name": "tomatoes", "category": "Vegetables", "quantity": 4, "unit": "pcs" }
 *     ]
 *   }
 * }
 */
export const graph = createCompiledPersonalChefGraph(generator, nutritionEstimator)
