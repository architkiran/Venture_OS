# AI Company integration

Venture OS owns the business. The AI Company owns building software. Venture OS assumes nothing about the AI Company's internals. It needs two calls.

## Flow

1. The Product Manager agent prepares a brief (`aicompany.submit_brief`, impact `external`).
2. The task goes to the Approvals inbox with the exact brief. Nothing is sent until the founder approves.
3. On approval the runtime calls the adapter. The venture moves to stage `build_handoff`, status `building`. A row in `ai_company_jobs` records the external id, the adapter and the approval id.
4. `aicompany.poll` asks the adapter for status. On `deployed` the venture moves to stage `launch_readiness`, status `launch`, the handover is stored, and one release plus one deployment are written in Product and engineering.

The release names the job and the adapter. If the adapter returned a URL, the deployment is marked live at that URL. If it did not, the deployment stays pending and says the adapter reported deployed without a URL. Repeated polls never create a second release for the same job.

## Brief schema

Defined in `src/aicompany.js` (`BriefSchema`): `product_purpose`, `user_roles`, `functional_requirements`, `user_journeys`, `data_model_expectations`, `integrations`, `security_privacy_requirements`, `design_direction`, `acceptance_criteria`, `testing_requirements`, `deployment_expectations`.

## HTTP contract

Set the connection in Integrations and settings. `credential_ref` is the name of an environment variable holding a bearer token. Use https, or http on localhost.

```
POST /v1/build-requests        body: { "venture_ref": "<venture id>", "brief": { ... } }
                               returns: { "id": "<external id>" }
GET  /v1/build-requests/:id    returns: { "status": "accepted|building|testing|deployed|failed",
                                          "detail": "optional text",
                                          "handover": { ... } | null }
```

Requests time out after 10 seconds. A non-2xx response fails the task and is retried within its limit.

## Mock adapter

Mode `mock` simulates `accepted, building, testing, deployed` over successive polls and returns a handover marked `mocked: true` with no repository or URL. It builds nothing, and the UI says so.

## Not yet done

Webhooks for progress, deployment artifacts (repository, URLs, release notes) mapped into Release and Deployment records, and bug or incident hand-back to the AI Company.
