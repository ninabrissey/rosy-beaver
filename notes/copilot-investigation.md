# GitHub Copilot investigation — planning framework

_Written 2026-08-24. Status: investigation not yet started._

## Why this file exists

Our tech lead suggested we investigate GitHub Copilot since the client uses it. Depending on what the client's Copilot setup actually is, this could be:

- **A massive shortcut** — if their Copilot Enterprise already indexes their Confluence/SharePoint/ADO, we could outsource retrieval to Copilot and drop most of our pipeline
- **A UX layer change** — if they'll accept a Copilot Extension, we swap our CLI for `@rosy-beaver` in Copilot Chat but keep building the connectors ourselves
- **Not applicable** — if they're on Copilot Individual/Business only (no Extensions, no Enterprise knowledge bases), no impact on our roadmap

None of these are decidable from where we sit today. This doc captures the questions to answer and spikes to run before we can plan the pivot.

## Load-bearing questions

Ordered by "answers-first" — each one narrows the direction significantly.

### 1. Which Copilot SKU does the client have?

- Individual, Business, Enterprise, or Enterprise + Extensions add-on?
- **How to find out:** ask the client, or their engineering manager, or the account team.
- **Why it matters:**
  - Individual / Business → no Extensions, no Enterprise knowledge bases, our roadmap unchanged
  - Enterprise → Extensions available, knowledge bases available (with additional licensing), full pivot options open
  - Enterprise + Extensions → all pivot options open, minimum viable investigation

### 2. If Enterprise: do they have connected knowledge bases set up?

- Which sources? (GitHub is native and universal; Confluence/ADO/SharePoint require additional connectors, some via Microsoft Graph, some via Copilot's own connectors)
- What's the retrieval quality like on their real content?
- **How to find out:** their Copilot admin should be able to show us, or we can test with a trial extension
- **Why it matters:**
  - Yes, quality is good → we potentially drop our retrieval pipeline and just wrap Copilot's output in our spec-template layer. Massive scope reduction.
  - Yes but quality is poor → we still need our chunker + expansion + eventual embeddings, but the surface layer might be a Copilot Extension
  - No → they'd need to build connected knowledge bases before we can lean on them. That's their work, not ours.

### 3. What LLM will do the generation?

- Copilot uses OpenAI models (GPT-4 family) natively
- Copilot Extensions can call their own LLM (we'd keep using Claude if we want)
- **Why it matters:**
  - If we use Copilot's LLM, cost/latency handled by Copilot but we lose Claude quality (relevant given how much of our system prompt and template work is tuned for Claude)
  - If we use Claude from within a Copilot Extension, we own the LLM cost + still need Claude API access approvals

### 4. Does the client's security team allow custom Copilot Extensions?

- Some enterprises disable third-party extensions by default
- Custom extensions may require security review + admin consent
- **Why it matters:** same class of approval friction as our current API access question. If they say no, Extensions are dead.

### 5. What are developers actually using Copilot Chat for at this client?

- Just code completion? Chat-in-IDE questions? Documentation search?
- Where would spec-generation naturally fit into their workflow?
- **Why it matters:** if developers don't currently use Copilot Chat for anything, adding our spec tool as an extension doesn't get free adoption — it still needs onboarding.

## Spikes to run

Independent of the questions above. Each is time-boxed at a couple of hours.

### Spike A — Copilot Enterprise trial for our team's tenant

If we can get a Copilot Enterprise trial in our own dev environment (not the client's):

- Connect it to our internal Confluence / GitHub if available
- Test retrieval quality on real content
- Compare against our own retrieval on the same content
- Get a feel for what Copilot's indexing actually does well vs poorly

### Spike B — Build a minimal Copilot Extension

Learning exercise:

- Follow GitHub's Copilot Extension tutorial (probably a couple of hours)
- Get something that responds to `@rosy-beaver ping` in Copilot Chat
- Understand the auth, hosting, and deployment model
- Assess how our existing spec-generation code would fit inside an extension

### Spike C — Test Copilot Extensions with Anthropic LLM inside

Prove the pattern of `Copilot Chat UI → our extension → Claude → response back to Copilot`:

- Extend spike B to call Claude
- Verify the round-trip works
- Note latency + user experience

## Decision framework

Once we have answers to the load-bearing questions, we should be able to pick one:

| If client has... | And connected knowledge bases are... | Recommend |
|---|---|---|
| Copilot Enterprise + Extensions | Good on their sources | Copilot Extension wrapping the spec-template layer; retrieval outsourced to Copilot |
| Copilot Enterprise + Extensions | Poor or missing | Copilot Extension wrapping our full pipeline (connectors + chunker + expansion + template) |
| Copilot Enterprise without Extensions | Any state | No pivot; continue current roadmap. Possibly revisit if they add the Extensions add-on later |
| Copilot Business or Individual | N/A | No pivot; continue current roadmap |

## What we should NOT do

- **Build both paths in parallel.** Wasted effort. Answer the questions first, then commit.
- **Guess the answers.** Don't build against assumed client Copilot state. Verify.
- **Discard current work.** Regardless of pivot direction, connectors + chunker + expansion + templates + fixture all carry forward.
- **Assume the client will approve custom extensions.** Get that answer explicitly before spending time building one.

## Open follow-ups (put in future-me's inbox)

- Get on the calendar with whoever knows the client's Copilot setup
- Investigate whether ThoughtWorks has an internal Copilot Enterprise account we could spike against
- Track Copilot Extension marketplace to see what patterns are working for similar tools
