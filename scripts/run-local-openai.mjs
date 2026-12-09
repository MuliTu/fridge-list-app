import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'
import { validateDemoConfig } from './check-demo-config.mjs'

// Explicit opt-in: local Firebase data is sent to OpenAI; no production Firebase credentials are loaded.
let configuration, credentials
try {
  configuration = parseEnv(readFileSync('.env.demo', 'utf8'))
  credentials = parseEnv(readFileSync('.env.openai.local', 'utf8'))
} catch {
  console.error('Create .env.demo from the demo template and set OPENAI_API_KEY in .env.openai.local.')
  process.exit(1)
}
if (!credentials.OPENAI_API_KEY?.trim()) {
  console.error('OPENAI_API_KEY is required in .env.openai.local.')
  process.exit(1)
}
const environment = {
  ...process.env, ...configuration,
  NODE_ENV: 'development', FRIDGE_LOCAL_OPENAI: 'true',
  OPENAI_API_KEY: credentials.OPENAI_API_KEY.trim(),
  OPENAI_BACKGROUND_REVIEW_API_KEY: credentials.OPENAI_BACKGROUND_REVIEW_API_KEY?.trim() ?? '',
  PERSONAL_CHEF_MODEL: credentials.PERSONAL_CHEF_MODEL?.trim() || 'gpt-5.4-mini',
  BACKGROUND_AI_REVIEW_ENABLED: 'true',
  BACKGROUND_AI_REVIEW_SYNTHETIC_LIST_ID: 'owner@example_test'
}
const errors = validateDemoConfig(configuration, environment)
if (errors.length) {
  console.error('Local OpenAI startup rejected:\n' + errors.map(error => `- ${error}`).join('\n'))
  process.exit(1)
}
console.log('Local OpenAI mode: Firebase stays on local emulators; chef and opted-in household reviews call OpenAI.')
const child = spawn(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), '--mode', 'demo', '--host', '127.0.0.1', '--strictPort'], {
  stdio: 'inherit', env: environment
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('error', () => { console.error('Local OpenAI server could not start.'); process.exitCode = 1 })
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
