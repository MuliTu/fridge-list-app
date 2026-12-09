/** @jest-environment node */
jest.mock('@tanstack/react-start/server-only', () => ({}), { virtual: true })
import { z } from 'zod'
import { runReadOnlyAgent } from './agentRunner.server'

const options = { apiKey: 'test', model: 'test-model', name: 'test', instructions: 'Return JSON', input: 'Test' }
const response = (content: string, finish_reason = 'stop') => Response.json({
  id: 'test', choices: [{ finish_reason, message: { role: 'assistant', content } }]
})

it('uses the real SDK, structured output and no hidden retries or persistence', async () => {
  const send = jest.fn(async () => response('{"ok":true}'))
  await expect(runReadOnlyAgent({ ...options, fetch: send, outputType: z.object({ ok: z.boolean() }) })).resolves.toEqual({ ok: true })
  expect(send).toHaveBeenCalledTimes(1)
  const body = JSON.parse(String((send.mock.calls[0] as unknown as [unknown, RequestInit])[1].body))
  expect(body.store).toBe(false)
  expect(body.response_format.json_schema.strict).toBe(true)
})
it.each(['length', 'content_filter', 'tool_calls'])('rejects a %s response even if JSON is valid', async (reason) => {
  await expect(runReadOnlyAgent({ ...options, fetch: async () => response('{"ok":true}', reason) })).rejects.toThrow()
})
it('does not dispatch an already cancelled request', async () => {
  const send = jest.fn()
  await expect(runReadOnlyAgent({ ...options, fetch: send, signal: AbortSignal.abort() })).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
})
it('propagates cancellation into the SDK transport', async () => {
  const controller = new AbortController()
  let transportSignal: AbortSignal | null | undefined
  const send: typeof fetch = async (_url, init) => {
    transportSignal = init?.signal
    controller.abort()
    throw new DOMException('Aborted', 'AbortError')
  }
  await expect(runReadOnlyAgent({ ...options, fetch: send, signal: controller.signal })).rejects.toThrow()
  expect(transportSignal?.aborted).toBe(true)
})

it('always sends the selected model and key to OpenAI, even with a legacy base URL in the environment', async () => {
  const previous = process.env.OPENAI_BASE_URL
  process.env.OPENAI_BASE_URL = 'https://legacy-provider.example/v1'
  const send = jest.fn(async () => response('done'))
  try {
    await runReadOnlyAgent({ ...options, model: 'gpt-5.4-mini', fetch: send })
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.openai.com/v1/chat/completions')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test')
    expect(JSON.parse(String(init.body)).model).toBe('gpt-5.4-mini')
  } finally {
    if (previous === undefined) delete process.env.OPENAI_BASE_URL
    else process.env.OPENAI_BASE_URL = previous
  }
})
