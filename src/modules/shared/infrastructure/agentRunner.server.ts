import '@tanstack/react-start/server-only'

import { Agent, Runner, OpenAIProvider, type AgentInputItem, type AgentOutputType } from '@openai/agents'
import OpenAI from 'openai'

export type AgentProviderOptions = {
  apiKey: string
  model: string
  baseURL?: string
  fetch?: typeof fetch
}

/** One bounded, read-only agent turn. Application code validates and applies proposals. */
export const runReadOnlyAgent = async (options: AgentProviderOptions & {
  name: string
  instructions: string
  input: string | AgentInputItem[]
  outputType?: AgentOutputType
  signal?: AbortSignal
  maxTokens?: number
}): Promise<unknown> => {
  options.signal?.throwIfAborted()
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    maxRetries: 0,
    timeout: 30_000,
    fetch: async (url, init) => {
      const response = await (options.fetch ?? fetch)(url, { ...init, redirect: 'error' })
      if (response.ok) {
        const body = await response.clone().json() as { choices?: { finish_reason?: string }[] }
        if (body.choices?.[0]?.finish_reason !== 'stop') throw new Error('Incomplete model response')
      }
      return response
    }
  })
  const runner = new Runner({
    modelProvider: new OpenAIProvider({ openAIClient: client, useResponses: false }),
    tracingDisabled: true
  })
  const agent = new Agent({
    name: options.name,
    instructions: options.instructions,
    model: options.model,
    outputType: options.outputType,
    modelSettings: {
      store: false,
      // Reasoning-capable Chat Completions models require max_completion_tokens.
      providerData: { max_completion_tokens: options.maxTokens }
    }
  })
  const result = await runner.run(agent, options.input, { maxTurns: 1, signal: options.signal })
  options.signal?.throwIfAborted()
  if (result.finalOutput === undefined) throw new Error('Agent returned no final output')
  return result.finalOutput
}
