/** @jest-environment node */

jest.mock('@tanstack/react-start/server-only', () => ({}), { virtual: true })
jest.mock('./feedback/server', () => ({
  N8nFeedbackProvider: jest.fn(),
  createFirebaseFeedbackRepository: jest.fn(() => ({
    createAndClaim: jest.fn(),
    markTicketCreated: jest.fn(),
    markError: jest.fn()
  }))
}))

import * as identityServer from './identity/server'
import * as groceryServer from './groceries/server'
import * as recipeServer from './recipes/server'

import { ServerComposition, type ServerEnvironment } from './composition.server'

const serviceAccount = JSON.stringify({
  client_email: 'firebase-admin@example.test',
  private_key: '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----'
})

const completeEnvironment: ServerEnvironment = {
  FIREBASE_DATABASE_URL: 'https://example-default-rtdb.europe-west1.firebasedatabase.app',
  FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccount,
  GITHUB_RELEASES_TOKEN: 'github-token',
  N8N_ALLOWED_LIST_ID: 'household-list',
  N8N_WRITE_SECRET: 'a-long-test-secret'
}

describe('ServerComposition', () => {
  it('constructs and caches the n8n grocery capability in one root', () => {
    const composition = new ServerComposition({ environment: completeEnvironment })

    const first = composition.getN8nGroceryWriteDependencies()
    const second = composition.getN8nGroceryWriteDependencies()

    expect(second).toBe(first)
    expect(second.service).toBe(first.service)
  })

  it('wires grocery commands through the shared Admin app and write authorization', async () => {
    const app = {} as any
    const insertActiveUnique = jest.fn().mockResolvedValue('key')
    const assertAccessible = jest.fn()
    const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue(app)
    const repoSpy = jest.spyOn(groceryServer, 'createFirebaseSdkGroceryRepository').mockReturnValue({ insertActiveUnique } as any)
    const authSpy = jest.spyOn(recipeServer, 'createFirebaseAdminListAuthorizationRepository').mockReturnValue({ assertAccessible } as any)
    try {
      const composition = new ServerComposition({ environment: completeEnvironment })
      const principal = { kind: 'user' as const, uid: 'user-1', email: null, emailVerified: true }
      await expect(composition.getGroceryCommandService().add({ principal, requestId: 'r', now: new Date() }, 'list-1', {
        name: 'Milk', category: 'Dairy'
      })).resolves.toEqual({ key: 'key' })
      expect(assertAccessible).toHaveBeenCalledWith(principal, 'list-1', 'write')
      expect(insertActiveUnique).toHaveBeenCalledWith('list-1', 'milk', null, expect.objectContaining({ item: 'Milk' }))
      expect(repoSpy).toHaveBeenCalledWith(app, completeEnvironment.FIREBASE_DATABASE_URL)
    } finally {
      appSpy.mockRestore(); repoSpy.mockRestore(); authSpy.mockRestore()
    }
  })

  it.each(['read-only', 'revoked', 'cross-list'])('denies %s grocery writes before persistence', async () => {
    const insertActiveUnique = jest.fn()
    const assertAccessible = jest.fn().mockRejectedValue({ code: 'forbidden' })
    const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue({} as any)
    const repoSpy = jest.spyOn(groceryServer, 'createFirebaseSdkGroceryRepository').mockReturnValue({ insertActiveUnique } as any)
    const authSpy = jest.spyOn(recipeServer, 'createFirebaseAdminListAuthorizationRepository').mockReturnValue({ assertAccessible } as any)
    try {
      const composition = new ServerComposition({ environment: completeEnvironment })
      const principal = { kind: 'user' as const, uid: 'denied-user', email: null, emailVerified: true }
      await expect(composition.getGroceryCommandService().add(
        { principal, requestId: 'denied', now: new Date() },
        'another-list',
        { name: 'Milk', category: 'Dairy' }
      )).rejects.toMatchObject({ code: 'forbidden' })
      expect(assertAccessible).toHaveBeenCalledWith(principal, 'another-list', 'write')
      expect(insertActiveUnique).not.toHaveBeenCalled()
    } finally {
      appSpy.mockRestore(); repoSpy.mockRestore(); authSpy.mockRestore()
    }
  })

  it('constructs and caches releases and observability services', () => {
    const composition = new ServerComposition({ environment: completeEnvironment })

    expect(composition.getReleasesService()).toBe(
      composition.getReleasesService()
    )
    expect(composition.getRecordClientEventService()).toBe(
      composition.getRecordClientEventService()
    )
  })

  it('constructs and caches categorization and feedback services', () => {
    const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue({} as any)
    try {
      const composition = new ServerComposition({ environment: completeEnvironment })

      expect(composition.getCategorizeItemService()).toBe(
        composition.getCategorizeItemService()
      )
      expect(composition.getSubmitFeedbackService()).toBe(
        composition.getSubmitFeedbackService()
      )
    } finally {
      appSpy.mockRestore()
    }
  })

  it.each([
    ['legacy string', 'approved'],
    ['object record', { ownerEmail: 'owner_name@example.com', status: 'approved' }]
  ])('wires member summary and self-leave through released %s grant pairs', async (_label, membership) => {
    const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue({} as any)
    const assertAccessible = jest.fn().mockRejectedValue(new Error('generic released-grant denial'))
    const assertOwner = jest.fn()
    const authSpy = jest.spyOn(recipeServer, 'createFirebaseAdminListAuthorizationRepository')
      .mockReturnValue({ assertAccessible, assertOwner } as any)
    try {
      const composition = new ServerComposition({ environment: completeEnvironment })
      const service = composition.getMemberCommandService() as any
      const repository = service.repository
      jest.spyOn(repository, 'getList').mockResolvedValue({
        name: 'Shared list',
        ownerUid: 'owner-uid',
        normalizedOwnerEmail: 'owner_name@example.com',
        invites: {
          'member_name@example_com': {
            email: 'member_name@example.com',
            status: 'approved'
          }
        }
      })
      jest.spyOn(repository, 'getMembership').mockResolvedValue(membership)
      jest.spyOn(repository, 'remove').mockResolvedValue(undefined)
      const context = {
        principal: {
          kind: 'user' as const,
          uid: 'member-uid',
          email: 'member_name@example.com',
          emailVerified: true
        },
        requestId: 'member-request',
        now: new Date('2026-11-07T00:00:00.000Z')
      }

      await expect(service.getSummary(context, 'owner_name@example_com')).resolves.toMatchObject({
        ownerEmail: 'owner_name@example.com',
        isOwner: false,
        members: []
      })
      await expect(service.leave(context, 'owner_name@example_com')).resolves.toBeUndefined()
      expect(repository.remove).toHaveBeenCalledWith(
        'owner_name@example_com',
        'member_name@example_com'
      )
      expect(assertAccessible).not.toHaveBeenCalled()
    } finally {
      authSpy.mockRestore()
      appSpy.mockRestore()
    }
  })

  it('fails closed for missing lists and sanitized-email owner collisions in production composition', async () => {
    const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue({} as any)
    const authSpy = jest.spyOn(recipeServer, 'createFirebaseAdminListAuthorizationRepository')
      .mockReturnValue({ assertAccessible: jest.fn(), assertOwner: jest.fn() } as any)
    try {
      const composition = new ServerComposition({ environment: completeEnvironment })
      const service = composition.getMemberCommandService() as any
      const repository = service.repository
      const context = {
        principal: {
          kind: 'user' as const,
          uid: 'colliding-user',
          email: 'first.last@example.com',
          emailVerified: true
        },
        requestId: 'collision-request',
        now: new Date('2026-11-07T00:00:00.000Z')
      }

      jest.spyOn(repository, 'getList').mockResolvedValueOnce(null).mockResolvedValueOnce({
        name: 'Another owner',
        normalizedOwnerEmail: 'first_last@example.com',
        invites: {}
      })
      jest.spyOn(repository, 'getMembership').mockResolvedValue(null)

      await expect(service.getSummary(context, 'first_last@example_com'))
        .rejects.toMatchObject({ code: 'forbidden' })
      await expect(service.getSummary(context, 'first_last@example_com'))
        .rejects.toMatchObject({ code: 'forbidden' })
    } finally {
      authSpy.mockRestore()
      appSpy.mockRestore()
    }
  })

  it('defers optional releases configuration failure until service execution', async () => {
    const composition = new ServerComposition({
      environment: { ...completeEnvironment, GITHUB_RELEASES_TOKEN: undefined }
    })
    const context = {
      principal: {
        kind: 'user' as const,
        uid: 'user-1',
        email: null,
        emailVerified: false
      },
      requestId: 'request-1',
      now: new Date('2026-08-02T12:00:00.000Z')
    }

    await expect(
      composition.getReleasesService().execute(context)
    ).rejects.toEqual(expect.objectContaining({ code: 'unavailable' }))
  })

  it('injects request IDs and clocks into machine request contexts', () => {
    const now = new Date('2026-08-02T12:00:00.000Z')
    const composition = new ServerComposition({
      environment: completeEnvironment,
      generateRequestId: () => 'composition-request-id',
      now: () => now
    })
    const headers = new Headers({ 'x-n8n-secret': 'a-long-test-secret' })

    const context = composition
      .getN8nGroceryWriteDependencies()
      .authenticateRequest(headers)

    expect(context.requestId).toBe('composition-request-id')
    expect(context.now).toBe(now)
    expect(context.principal.allowedListIds).toEqual(new Set(['household-list']))
  })

  it.each([
    'N8N_WRITE_SECRET',
    'N8N_ALLOWED_LIST_ID',
    'FIREBASE_DATABASE_URL',
    'FIREBASE_SERVICE_ACCOUNT_JSON'
  ] as const)('fails closed when %s is missing', (missingKey) => {
    const environment = { ...completeEnvironment, [missingKey]: undefined }
    const composition = new ServerComposition({ environment })

    expect(() => composition.getN8nGroceryWriteDependencies()).toThrow(
      expect.objectContaining({ code: 'not_configured' })
    )
  })

  it('rejects malformed provider configuration without exposing its value', () => {
    const secretValue = 'not-json-super-secret'
    const composition = new ServerComposition({
      environment: {
        ...completeEnvironment,
        FIREBASE_SERVICE_ACCOUNT_JSON: secretValue
      }
    })

    let thrown: unknown
    try {
      composition.getN8nGroceryWriteDependencies()
    } catch (error) {
      thrown = error
    }

    expect(thrown).toEqual(
      expect.objectContaining({ code: 'not_configured' })
    )
    expect(String(thrown)).not.toContain(secretValue)
  })

  it.each([
    'http://example.test',
    'https://user:password@example.test',
    'https://example.test/not-the-root',
    'https://example.test/?secret=query'
  ])('rejects an unsafe Firebase database URL: %s', (databaseUrl) => {
    const composition = new ServerComposition({
      environment: { ...completeEnvironment, FIREBASE_DATABASE_URL: databaseUrl }
    })

    expect(() => composition.getN8nGroceryWriteDependencies()).toThrow(
      expect.objectContaining({ code: 'not_configured' })
    )
  })
})

it('selects only OpenAI for chef and guardian despite legacy provider settings', () => {
  const appSpy = jest.spyOn(identityServer, 'getFirebaseAdminApp').mockReturnValue({} as never)
  const recipeRepoSpy = jest.spyOn(recipeServer, 'createFirebaseAdminRecipeRepository').mockReturnValue({} as never)
  const authSpy = jest.spyOn(recipeServer, 'createFirebaseAdminListAuthorizationRepository').mockReturnValue({} as never)
  const semanticRepoSpy = jest.spyOn(groceryServer, 'createFirebaseAdminSemanticGroceryRepository').mockReturnValue({} as never)
  const chefSpy = jest.spyOn(recipeServer, 'createAgentChefGenerator').mockReturnValue({ invoke: jest.fn() })
  const nutritionSpy = jest.spyOn(recipeServer, 'createAgentNutritionEstimator').mockReturnValue({ invoke: jest.fn() })
  const guardianSpy = jest.spyOn(groceryServer, 'createOpenAIGuardianModel').mockReturnValue({ invoke: jest.fn() })
  try {
    const composition = new ServerComposition({ environment: { ...completeEnvironment,
      OPENAI_API_KEY: 'openai-test', GROQ_API_KEY: 'legacy', XAI_API_KEY: 'legacy',
      PERSONAL_CHEF_PROVIDER: 'groq', PERSONAL_CHEF_BASE_URL: 'https://legacy.example/v1',
      PERSONAL_CHEF_NUTRITION_ENABLED: 'true'
    } })
    composition.getSuggestRecipesService()
    composition.getSemanticGroceryMatchService()
    expect(chefSpy).toHaveBeenCalledWith({ apiKey: 'openai-test', model: 'gpt-5.4-mini' })
    expect(nutritionSpy).toHaveBeenCalledWith({ apiKey: 'openai-test', model: 'gpt-5.4-mini' })
    expect(guardianSpy).toHaveBeenCalledWith('openai-test')
  } finally {
    for (const spy of [appSpy, recipeRepoSpy, semanticRepoSpy, authSpy, chefSpy, nutritionSpy, guardianSpy]) spy.mockRestore()
  }
})
