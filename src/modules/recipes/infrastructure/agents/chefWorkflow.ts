import { ApplicationError } from '../../../shared'
import { emptyRecipeNutrition, suggestRecipesInputSchema, type RecipeCandidateInput, type RecipeNutritionInput, type SuggestRecipesInput } from '../../domain/recipeSchemas'
import { applyRecipeGuardrails } from '../langchain/recipeGuardrails'
import { createDeterministicNutritionEstimator, type PersonalChefAgentInput, type PersonalChefAgentResult, type PersonalChefGenerator, type PersonalChefNutritionEstimator, type PersonalChefGraphOptions } from '../langchain/personalChefGraph'

type ChefState = { runId: string; request: SuggestRecipesInput; pantryBasics: string[]; candidateRecipes: RecipeCandidateInput[]; finalRecipes: RecipeCandidateInput[]; warnings: string[] }
const requestFromState = (state: ChefState) => suggestRecipesInputSchema.parse(state.request)
const validatedRequestFromState = requestFromState
const deterministicNutritionFor = (_recipe: RecipeCandidateInput): RecipeNutritionInput => ({ ...emptyRecipeNutrition, estimateSource: 'unavailable' })
const recipeWithNutrition = (recipe: RecipeCandidateInput, nutrition: Partial<RecipeNutritionInput>): RecipeCandidateInput => ({ ...recipe, nutrition: { ...emptyRecipeNutrition, ...nutrition } })

export const runChefWorkflow = (generator: PersonalChefGenerator, nutritionEstimator: PersonalChefNutritionEstimator = createDeterministicNutritionEstimator(), options: PersonalChefGraphOptions = {}) => async (input: PersonalChefAgentInput): Promise<PersonalChefAgentResult> => {
  const timeoutMs = options.timeoutMs ?? 30_000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000) throw new TypeError('timeoutMs must be in (0, 30000]')
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])])
  options = { ...options, signal }
  const validateRequest = (state: ChefState) => ({
    request: requestFromState(state),
    pantryBasics: []
  })

  const generateCandidates = async (state: ChefState) => {
    const request = validatedRequestFromState(state)
    options.signal?.throwIfAborted()
    const result = await generator.invoke({
      request,
      pantryBasics: state.pantryBasics,
      runId: state.runId,
      signal: options.signal
    })
    return {
      candidateRecipes: result.recipes,
      warnings: result.warnings
    }
  }

  const normalizeAndGuardrailRecipes = (state: ChefState) => {
    const request = validatedRequestFromState(state)
    try {
      return {
        finalRecipes: applyRecipeGuardrails(
          state.candidateRecipes,
          request.products
        )
      }
    } catch (error) {
      if (error instanceof ApplicationError) throw error
      throw new ApplicationError('invalid_input', 'Chef returned invalid recipes', error)
    }
  }

  const estimateNutrition = async (state: ChefState) => {
    const request = validatedRequestFromState(state)
    const knownWeights = request.products.every((product) =>
      product.quantity != null && product.quantity > 0 &&
      ['g', 'kg', 'גרם', 'ק"ג'].includes(product.unit?.trim().toLowerCase() ?? '')
    )
    if (!knownWeights) return {
      finalRecipes: state.finalRecipes.map((recipe) => recipeWithNutrition(recipe, deterministicNutritionFor(recipe))),
      warnings: [...state.warnings, 'Nutrition is unavailable without explicit ingredient weights.']
    }
    try {
      options.signal?.throwIfAborted()
      const result = await nutritionEstimator.invoke({
        request,
        pantryBasics: state.pantryBasics,
        recipes: state.finalRecipes,
        runId: state.runId,
        signal: options.signal
      })
      const ids = result.estimates.map((estimate) => estimate.recipeId)
      if (new Set(ids).size !== ids.length || ids.some((id) => !state.finalRecipes.some((recipe) => recipe.id === id))) {
        throw new Error('Nutrition response does not match recipe IDs')
      }
      const byRecipeId = new Map(
        result.estimates.map((estimate) => [estimate.recipeId, {
          ...estimate.nutrition,
          estimateSource: Object.values(estimate.nutrition).some((value) => typeof value === 'number') ? 'model' as const : 'unavailable' as const,
          estimateBasis: 'selected-weights-per-serving' as const
        }])
      )
      return {
        finalRecipes: state.finalRecipes.map((recipe) =>
          recipeWithNutrition(
            recipe,
            byRecipeId.get(recipe.id) ?? deterministicNutritionFor(recipe)
          )
        ),
        warnings: [...state.warnings, ...result.warnings]
      }
    } catch (error) {
      if (error instanceof ApplicationError) throw error
      return {
        finalRecipes: state.finalRecipes.map((recipe) =>
          recipeWithNutrition(recipe, deterministicNutritionFor(recipe))
        ),
        warnings: [
          ...state.warnings,
          'Nutrition estimates are unavailable; no values were invented.'
        ]
      }
    }
  }

  const finalize = (state: ChefState) => ({
    runId: state.runId,
    recipes: state.finalRecipes,
    warnings: state.warnings
  })

  let state: ChefState = { runId: input.runId, request: suggestRecipesInputSchema.parse(input), pantryBasics: [], candidateRecipes: [], finalRecipes: [], warnings: [] }
  const execute = async () => {
    signal.throwIfAborted()
    state = { ...state, ...validateRequest(state) }
    state = { ...state, ...await generateCandidates(state) }
    state = { ...state, ...normalizeAndGuardrailRecipes(state) }
    state = { ...state, ...await estimateNutrition(state) }
    signal.throwIfAborted()
    return finalize(state)
  }
  let onAbort: () => void = () => undefined
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new ApplicationError('unavailable', 'Recipe request timed out or was cancelled'))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  try { return await Promise.race([execute(), interrupted]) }
  finally { signal.removeEventListener('abort', onAbort) }
}
