// Shared between the gateway middleware (moejs, inside magpie's gateway
// process) and the provider plugin (the Bun host): the local provider id,
// its one model, the full model id the middleware routes summaries to,
// and the line it answers with.
export const PROVIDER_ID = "magpie-skip"
export const MODEL_ID = "skip"
export const SKIP_MODEL = `${PROVIDER_ID}/${MODEL_ID}`
export const SKIP_TEXT = "Magpie skips AgentSummary to save tokens"
