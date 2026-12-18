import { z } from 'zod';

export const BriefSchema = z.object({
  product_purpose: z.string().min(10),
  user_roles: z.array(z.string()).min(1),
  functional_requirements: z.array(z.string()).min(1),
  user_journeys: z.array(z.string()).default([]),
  data_model_expectations: z.string().default(''),
  integrations: z.array(z.string()).default([]),
  security_privacy_requirements: z.string().min(1),
  design_direction: z.string().default(''),
  acceptance_criteria: z.array(z.string()).min(1),
  testing_requirements: z.string().default(''),
  deployment_expectations: z.string().default(''),
});

export const JOB_STATUSES = ['accepted', 'building', 'testing', 'deployed', 'failed'];

/**
 * Adapter contract. Venture OS never assumes AI Company internals; it only needs these two calls.
 *   submitBrief({ ventureId, brief }) -> { externalId }
 *   getStatus(externalId, pollCount)  -> { status, detail?, handover? }
 */
export class MockAiCompanyAdapter {
  name = 'mock';
  async submitBrief({ ventureId }) {
    return { externalId: `mock-${ventureId.slice(0, 8)}-${Date.now().toString(36)}` };
  }
  async getStatus(externalId, pollCount) {
    const seq = ['accepted', 'building', 'testing', 'deployed'];
    const status = seq[Math.min(pollCount, seq.length - 1)];
    return {
      status,
      detail: 'Simulated by the local mock adapter. No software was built.',
      handover: status === 'deployed'
        ? { mocked: true, repo_url: null, deployment_url: null, notes: 'Mock handover. Connect a real AI Company adapter to receive real artifacts.' }
        : null,
    };
  }
}

export class HttpAiCompanyAdapter {
  name = 'http';
  constructor({ baseUrl, token, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
    this.fetch = fetchImpl;
  }
  async #call(path, init = {}) {
    const res = await this.fetch(this.baseUrl + path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`AI Company responded ${res.status}`);
    return res.json();
  }
  async submitBrief({ ventureId, brief }) {
    const out = await this.#call('/v1/build-requests', { method: 'POST', body: JSON.stringify({ venture_ref: ventureId, brief }) });
    return { externalId: String(out.id) };
  }
  async getStatus(externalId) {
    const out = await this.#call(`/v1/build-requests/${encodeURIComponent(externalId)}`);
    return { status: out.status, detail: out.detail ?? null, handover: out.handover ?? null };
  }
}

/** Build the adapter from the stored integration row. Secrets come from env via credential_ref only. */
export function adapterFor(ctx, row) {
  if (row?.mode === 'http') {
    const cfg = JSON.parse(row.config_json || '{}');
    if (!cfg.base_url) return null;
    const token = row.credential_ref ? ctx.env[row.credential_ref] : undefined;
    return new HttpAiCompanyAdapter({ baseUrl: cfg.base_url, token });
  }
  if (row?.mode === 'mock') return new MockAiCompanyAdapter();
  return null;
}
