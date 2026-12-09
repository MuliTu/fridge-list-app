/** @jest-environment node */
jest.mock('@tanstack/react-start/server-only', () => ({}), { virtual: true })
import { createGroqGuardianModel } from './groqGuardianModel.server'

afterEach(() => jest.restoreAllMocks())
it('passes the guardian instructions and input through the SDK and returns JSON for domain validation', async () => {
  const send = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ id: 'test', choices: [{
    finish_reason: 'stop', message: { role: 'assistant', content: '{"action":"needs_clarification"}' }
  }] }))
  await expect(createGroqGuardianModel('test').invoke([
    { role: 'system', content: 'Return JSON following product integrity rules.' },
    { role: 'user', content: '{"name":"Milk"}' }
  ])).resolves.toEqual({ action: 'needs_clarification' })
  expect(send).toHaveBeenCalledTimes(1)
  const body = JSON.parse(String(send.mock.calls[0][1]?.body))
  expect(body.messages.some((message: { content: string }) => message.content.includes('product integrity rules'))).toBe(true)
  expect(body.max_completion_tokens).toBe(2000)
  expect(body.max_tokens).toBeUndefined()
})
