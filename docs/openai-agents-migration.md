# OpenAI Agents SDK migration

The personal chef, manual household review and add/edit product guardian now run through `Agent` and `Runner`. Each model invocation is a read-only turn with no tools, no automatic retries, disabled SDK tracing and `store: false`. All three flows call OpenAI directly at `https://api.openai.com/v1`, using `gpt-5.4-mini` by default. The chef model can be configured with `PERSONAL_CHEF_MODEL`; it must name an OpenAI model. The endpoint is fixed so old provider/base-URL settings cannot redirect these requests.

The chef's production workflow no longer invokes LangGraph. Application code sequences recipe generation, deterministic ingredient validation and optional nutrition estimation. Nutrition requires explicit weights; unknown values remain null. Model output cannot supply source metadata or invent authoritative selected product records. The legacy LangGraph implementation remains available for Studio and its existing tests; other AI features are outside this migration.

Household review keeps the existing 300-item limit, authorization, shared quota, source-version checks and user-approved apply endpoint. It also keeps the existing keeper ranking and named-sublist rules. This PR changes runtime infrastructure; the richer duplicate proposal, history ranking, clarification and notes design discussed separately is not implemented here.

`@openai/agents` is pinned to 0.3.9 because this repository uses Zod 3.25. The latest SDK requires Zod 4; that upgrade requires a separate compatibility review. Chat Completions transport targets OpenAI directly. The SDK owns agent execution and output parsing, followed by the application's existing domain validation.

Validation uses the real SDK with synthetic HTTP responses, including refusal/incomplete completion rejection, cancellation, rate-limit propagation, structured output, ingredient grounding and nutrition IDs. Live model quality, credentials and deployed provider compatibility still need a configured environment; automated tests do not send household data to a model.

## Configuration migration

- Set server-only `OPENAI_API_KEY` for the chef and product guardian, and as the default for review.
- Optionally set `OPENAI_BACKGROUND_REVIEW_API_KEY` to a dedicated OpenAI project key for review.
- `GROQ_API_KEY`, `GROQ_BACKGROUND_REVIEW_API_KEY`, `XAI_API_KEY`, `PERSONAL_CHEF_PROVIDER` and `PERSONAL_CHEF_BASE_URL` no longer select providers for these flows. If only legacy keys are configured, requests fail as unavailable rather than falling back to Groq.
- Remove legacy chef model overrides such as `qwen/...` or `grok-...`, or replace `PERSONAL_CHEF_MODEL` with an OpenAI model ID. The default is `gpt-5.4-mini`.
- Review now uses `_server/backgroundAiReview/openai` (or `syntheticOpenAI` in an explicitly enabled synthetic run) for its provider quota lease. Legacy lease records are left intact.
- The UI disclosure names OpenAI. Synthetic review credential files must also contain an OpenAI key. Ordinary demo mode remains offline.
- The legacy Studio entry point also uses the new OpenAI agent model adapters. Other unrelated AI features are outside this migration.

No deployed secrets or production settings are changed by this PR. Set the OpenAI keys in the deployment environment before rollout.

## Local live OpenAI testing

Keep `.env.demo` identical to `.env.demo.example` and start the local Firebase emulators with `npm run demo:emulators`. Put `OPENAI_API_KEY` in the ignored `.env.openai.local` file, then use `npm run local:openai`. This command reads only allowlisted OpenAI settings from that file and starts a loopback development server with local Firebase. It does not load household `.env.local` or production Firebase credentials.

This is an explicit opt-in to send local grocery data to OpenAI. The ordinary `demo:dev` path remains offline and rejects credentials. Live mode permits only OpenAI keys, requires matching development flags and the exact emulator configuration, and enables review for `owner@example_test`. The browser still requires review consent; copied real names are allowed only in the explicit live mode. Do not run `demo:seed` or `demo:smoke` after importing personal local data: those commands reset the local fixtures.

A live authenticated API check produced three Hebrew recipes and a household review over 177 local products. It exposed and fixed empty chef notes (normalized to null) and unreliable duplicate results from compact positional rows. Review now sends named product objects, requests low reasoning effort and explicitly distinguishes equivalent products from related products/substitutes. A follow-up review matched the singular/plural pear pair without the earlier false pairs. This is an observed sample, not a guarantee of model accuracy; suggestions still require review and explicit confirmation.
