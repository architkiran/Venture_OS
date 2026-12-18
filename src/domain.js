export const TASK_TRANSITIONS = {
  created: ['planned', 'cancelled'],
  planned: ['awaiting_approval', 'queued', 'cancelled'],
  awaiting_approval: ['queued', 'planned', 'cancelled'],
  queued: ['running', 'cancelled'],
  running: ['completed', 'failed', 'cancelled'],
  failed: ['queued', 'cancelled'],
  completed: [],
  cancelled: [],
};
export const OPEN_STATUSES = ['created', 'planned', 'awaiting_approval', 'queued', 'running'];

export const AUTONOMY = {
  0: 'Observe: read and analyse only',
  1: 'Prepare: drafts and proposals; execution needs approval',
  2: 'Bounded execution: approved low-risk internal workflows',
  3: 'Policy-based operation: level 2, plus the narrow recurring actions an active policy covers',
  4: 'High-impact decisions: always human approval',
};

// impact classes. read < draft < internal_write < external < high
export const IMPACT = ['read', 'draft', 'internal_write', 'external', 'high'];

/**
 * The base rule for an agent at `level` running a tool with `impact`. Never elevates.
 * Level 3 adds nothing here. It is handled in route() by matching an explicit policy against a
 * verdict of 'approve', so an agent with no policy in force behaves exactly as level 2.
 */
export function decide(level, impact) {
  switch (impact) {
    case 'read': return 'allow';
    case 'draft': return level >= 1 ? 'allow' : 'deny';
    case 'internal_write': return level >= 2 ? 'allow' : level === 1 ? 'approve' : 'deny';
    case 'external':
    case 'high': return level >= 1 ? 'approve' : 'deny';
    default: return 'deny';
  }
}

export const MAX_DELEGATION_DEPTH = 3;
export const MAX_CHILDREN_PER_TASK = 5;

export const PORTFOLIO_AGENT_ROLES = {
  chief_of_staff: { name: 'Portfolio Chief of Staff', objective: 'Monitor all ventures, prepare founder briefings, recommend where attention should go.', tools: ['portfolio.briefing', 'task.create', 'document.draft', 'risk.register'], level: 1 },
  portfolio_analyst: { name: 'Portfolio Analyst', objective: 'Aggregate verified venture metrics and flag anomalies and missing data.', tools: ['venture.read_summary', 'finance.summarize', 'checks.run', 'report.weekly_generate'], level: 2 },
  growth_director: { name: 'Growth Director', objective: 'Compare acquisition channels and cost per customer across ventures, and find marketing experiments worth reusing.', tools: ['portfolio.growth_review', 'portfolio.briefing', 'document.draft', 'task.create'], level: 1 },
  finance_controller: { name: 'Finance Controller', objective: 'Consolidate revenue and expenses; separate actual from estimated.', tools: ['finance.summarize', 'risk.register'], level: 0 },
  risk_analyst: { name: 'Risk and Compliance Analyst', objective: 'Maintain the risk register and escalate legal or regulatory uncertainty for qualified human review.', tools: ['risk.register', 'document.draft'], level: 1 },
};
export const VENTURE_AGENT_ROLES = {
  general_manager: { name: 'Venture General Manager', objective: 'Own the operating plan, priorities and weekly execution summary.', tools: ['venture.read_summary', 'report.weekly_generate', 'task.create', 'venture.strategy_change'], level: 2 },
  market_research: { name: 'Market Research Agent', objective: 'Record evidence with source, date and confidence; separate evidence from assumptions.', tools: ['research.add_evidence', 'research.add_source', 'document.draft'], level: 1 },
  product_manager: { name: 'Product Manager', objective: 'Maintain requirements and roadmap; send approved build briefs to the AI Company.', tools: ['document.draft', 'aicompany.submit_brief', 'aicompany.poll'], level: 2 },
  engineering: { name: 'Engineering Agent', objective: 'Track builds, deployments and incidents produced through the AI Company.', tools: ['aicompany.poll', 'engineering.open_incident', 'risk.register'], level: 2 },
  marketing: { name: 'Marketing Agent', objective: 'Draft positioning and campaigns. Publishing needs approval.', tools: ['document.draft', 'marketing.draft_campaign', 'outreach.send_email'], level: 1 },
  sales: { name: 'Sales Agent', objective: 'Maintain pipeline and draft outreach. External outreach needs approval.', tools: ['document.draft', 'outreach.send_email'], level: 1 },
  customer_success: { name: 'Customer Success Agent', objective: 'Categorise support requests and draft replies.', tools: ['document.draft', 'risk.register'], level: 1 },
  finance: { name: 'Finance Agent', objective: 'Track venture revenue and expenses and flag discrepancies.', tools: ['finance.summarize', 'checks.run', 'risk.register'], level: 0 },
  operations: { name: 'Operations Agent', objective: 'Maintain recurring workflows and coordinate tasks.', tools: ['task.create', 'venture.read_summary'], level: 2 },
};

export const STAGES = ['intake', 'research', 'assessment', 'validation', 'specification', 'build_handoff', 'launch_readiness', 'operating'];
export const STATUSES = ['research', 'validation', 'building', 'launch', 'operating', 'paused', 'archived'];
export const EXPENSE_CATEGORIES = ['hosting', 'ai_models', 'marketing', 'software', 'contractors', 'payment_fees', 'other'];

export const INTAKE_FIELDS = ['problem', 'customer', 'industry', 'geography', 'constraints', 'budget', 'business_model', 'existing_research', 'legal_constraints'];
