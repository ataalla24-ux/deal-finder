# OpenAI integration decision ledger — 30 November 2026

Application: FreeFinder cloud deal processing. Direct OpenAI fetch wrapper,
Responses transport with a Chat-shaped adapter; no SDK or provider change.
Owner requested implementation, not assessment only.

## Decisions and stages

- Owner requested removal of FreeFinder's monetary limits and proposed older models.
- Official pricing showed equal Sol prices and higher GPT-6 Astra prices. Owner
  explicitly selected **keep Sol 6.2 and Astra 6.2**. No model downgrade.
- Existing GitHub OPENAI_API_KEY presence checked without reading secret bytes;
  this session authorizes continued use of the existing production integration.
- Stage 1 approved: remove internal monetary admission limits, preserve accounting,
  duplicate-call protection, provider errors and existing task scopes.
- Stage 2 approved: nonforce deployment, existing models-only cloud check and
  verification of actual model receipts and preservation of prior ledger rows.
- Existing provider-account limits, source/human approval rules, scheduling, workload
  bounds and image model stay unchanged. No new key or provider plan.

## Capability review

Every heading from the migration guidance was assessed for this narrow change.
Present means retained existing behavior, not newly implemented or live-verified.

| Heading | Applicability / decision | Evidence |
|---|---|---|
| Model selection | Applicable; preserve supported models | Owner chose gpt-6.2-sol / gpt-6.2-astra. |
| Instruction file naming | Not applicable | No instruction-file rename. |
| Chat Completions to Responses | Present | ai-credit-budget.js already translates legacy callers. |
| Streaming | Not applicable | Scheduled consumers require complete validated JSON. |
| WebSocket mode | Not applicable | Independent bounded HTTP jobs, no persistent tool loop. |
| Zero Data Retention | Preserve existing behavior | store:false retained; not a claim of account-level ZDR. |
| Data residency | No change | Existing api.openai.com; regional account settings not newly verified. |
| Processing tiers | Preserve Standard | No Priority/Flex/Batch/Reserved migration authorized or needed. |
| Prompt cache keys | Preserve | No keys or prefix changes. |
| Extended retention for earlier models | Not applicable | Owner declined earlier models. |
| Explicit cache breakpoints | Outside this narrow change | Existing prompts and 30-minute cache settings preserved. |
| Cache diagnostics | No new implementation | Independent callers do not retain reusable comparison response IDs. |
| State management | Applicable; preserve | Durable CAS ledger, no new conversation storage. |
| Instruction persistence | Present | Full original instructions on each independent request. |
| Encrypted reasoning items | Not applicable | No new multi-turn replay/tool use. |
| Reasoning effort | Present; supported; preserve | Existing max / pro. |
| Reasoning preservation | Not applicable to change | No growing conversation history. |
| Reasoning summaries / preambles | Not applicable | Machine-readable results, no new reasoning UI. |
| Verbosity | Preserve | Existing schemas and prompts, no new output preference. |
| Maximum output tokens | Preserve | Existing execution bounds; these are not monetary ceilings. |
| Assistant phases | No replay changes | Completed-response compatibility adapter retained. |
| Context compaction | Not applicable | Bounded single-call inputs. |
| Structured outputs | Applicable; present | Schemas retained; real probe validates JSON and usage. |
| Tool choice | Not applicable | Existing wrapper disallows tool invocation. |
| Tool search / additional tools | Not applicable | No dynamic tool catalogue. |
| Parallel tool calls | Not applicable | No new tool or provider concurrency. |
| Programmatic tool calling | Not applicable | No model-executed programs. |
| Model-aligned interfaces | Not applicable | No tool/harness redesign. |

## Required request paths

| Workload | Preserved route / implementation | Verification |
|---|---|---|
| Instagram and social media review | Shared fetch; selected Sol/Astra profile | Admission tests and models-only cloud check. |
| Deal editing and approval preparation | Shared fetch and existing source rules | Budget, editor and approval-related tests. |
| Live/source review | Shared wrapper plus separate batch preflight | Preflight must treat null as disabled, not zero. |
| Maintenance / source quality | Shared fetch | Maintenance, enrichment, operations tests. |
| Day/week selection | Shared fetch | Featured API selection tests. |
| Blog / community extraction | Shared fetch | Existing covered request contracts retained. |
| Image briefing/review/generation | Same ledger; image identity dedupe | Image suites; no live image-generation call needed. |
| Operations report | Show enforcement and advisory amounts separately | Operations tests; never assert provider balance. |

## Accounting contract

The explicit provider-enforced mode has null period/day/per-call dollar ceilings.
Prior ledger rows remain unchanged. New calls reserve their estimate and settle
from returned usage; unresolved rows are neither deleted nor marked free.
They no longer determine dollar admission. Provider pauses, authentication errors
and actual rate-limit deadlines remain effective. Historical grant timestamps are
accounting metadata in this mode, not provider authorization or a local expiry.
Legacy free-credit-only mode remains enforcing and tested.

## Primary documentation

- https://developers.openai.com/api/docs/models/gpt-6.1-sol
- https://developers.openai.com/api/docs/models/gpt-6-astra
- https://developers.openai.com/api/docs/models/gpt-6.2-sol
- https://developers.openai.com/api/docs/models/gpt-6.2-astra
- https://developers.openai.com/api/docs/guides/background

## Validation and outcome

Stage 1 implemented: explicit provider-enforced monetary mode, preserved usage accounting,
source-review preflight and truthful operations reporting. Independent code review found
no blocker. Sixteen targeted existing suites cover 194 cases: the combined run passed
193, with one sparse-checkout fixture failure; after restoring the exact four existing
coffee asset files, all 3 image-preflight cases passed. No source change was needed for
that fixture. The complete repository test inventory was not run locally; relevant
existing cloud checks and two-model production-key probe remain stage 2.
Offline checks do not establish production recovery or available provider credit.

Stage 2 completed on 30 November 2026: source 9779b9110 integrated nonforce as
1195f85050d520dbcf0f8225043b6239af54459f, preserving concurrent Ströck map work.
Actual models-only run 46402605704 succeeded: Sol 6.2 returned 4,060 tokens and
Astra 6.2 returned 2,878 tokens; each passed all three structured offer cases.
Both new ledger rows settled (0.062038 USD internal estimate combined); all 2,955
prior rows remained byte-equivalent under canonical hashing. This is not a provider
bill or credit balance. Image/recovery/Slack steps were skipped by the diagnostic.
Approval 46402574163, Graph 46402574121, Production 46402574185, Public Guard
46402574209 and Server Quality 46402574211 all succeeded. Generated operations
report 2aba75c316272 confirms provider-enforced mode and no local dollar ceilings.
Pages 46402701194 and publication verification 46402712029 succeeded.
All approved work complete. No claim that every scraper or unrelated existing
model/source failure recovered; this change removes the local monetary blocker.
