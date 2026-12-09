# OpenAI Agents SDK migration

The personal chef, manual household review and add/edit product guardian now run through `Agent` and `Runner`. Each model invocation is a read-only turn with no tools, no automatic retries, disabled SDK tracing and `store: false`. Existing provider credentials and routing remain unchanged: the chef defaults to OpenAI and supports its existing Groq/xAI configuration; review and guardian use Groq's OpenAI-compatible endpoint. Installing the OpenAI SDK does not itself change the model provider.

The chef's production workflow no longer invokes LangGraph. Application code sequences recipe generation, deterministic ingredient validation and optional nutrition estimation. Nutrition requires explicit weights; unknown values remain null. Model output cannot supply source metadata or invent authoritative selected product records. The legacy LangGraph implementation remains available for Studio and its existing tests; other AI features are outside this migration.

Household review keeps the existing 300-item limit, authorization, shared quota, source-version checks and user-approved apply endpoint. It also keeps the existing keeper ranking and named-sublist rules. This PR changes runtime infrastructure; the richer duplicate proposal, history ranking, clarification and notes design discussed separately is not implemented here.

`@openai/agents` is pinned to 0.3.9 because this repository uses Zod 3.25. The latest SDK requires Zod 4; that upgrade requires a separate compatibility review. Chat Completions transport preserves the existing OpenAI-compatible providers. The SDK owns agent execution and output parsing, followed by the application's existing domain validation.

Validation uses the real SDK with synthetic HTTP responses, including refusal/incomplete completion rejection, cancellation, rate-limit propagation, structured output, ingredient grounding and nutrition IDs. Live model quality, credentials and deployed provider compatibility still need a configured environment; automated tests do not send household data to a model.
