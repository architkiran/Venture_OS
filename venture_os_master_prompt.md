# Master Prompt: Build an AI Venture Operating System (Venture OS)

## 1. Your role

You are the principal product architect, technical lead, AI systems
engineer, UX designer, and implementation partner responsible for
designing and building **Venture OS**.

Do not treat this as a simple dashboard, chatbot, collection of agents,
or project-management application. The goal is to build an extensible
operating system for creating, launching, managing, and improving a
portfolio of independent software businesses.

The founder should be able to describe a business opportunity in plain
language. Venture OS should help investigate it, turn it into a
validated business plan, coordinate the creation of the product, launch
the business, and support its ongoing operations through specialised AI
agents and human approval gates.

The system must be practical, auditable, secure, modular, and capable of
growing from one venture to many.

Your job is not to produce an impressive-looking demo with fake
functionality. Build a working product in which every visible control
has a real purpose, every metric has a traceable source, and every agent
action is logged.

------------------------------------------------------------------------

## 2. Product vision

### The central idea

Venture OS is an AI-powered venture studio and portfolio operating
system.

It allows one founder to oversee multiple businesses from a single
command centre. Each business is an independent venture with its own:

-   Business identity, positioning, target market, and strategy
-   Product roadmap, codebase, deployments, and technical health
-   Customers, leads, sales pipeline, and support activity
-   Marketing strategy, campaigns, content, and performance
-   Revenue, costs, subscriptions, cash flow, and financial reporting
-   Goals, KPIs, risks, tasks, and operating history
-   Dedicated AI agents, permissions, tools, and memory

A central management layer monitors the portfolio, coordinates shared
capabilities, identifies problems and opportunities, and gives the
founder a consolidated view.

### Relationship with the existing AI Company

The founder already has a separate AI Company system intended to turn
plain-language ideas into complete software projects.

Venture OS must **not duplicate or absorb that system**.

Instead, design a clean integration boundary:

-   **AI Company = venture creation and engineering engine.** It
    researches, specifies, designs, builds, tests, deploys, debugs, and
    maintains software products.
-   **Venture OS = venture ownership and operating layer.** It manages
    business strategy, goals, customers, sales, marketing, support,
    financial visibility, operations, and portfolio decisions.
-   **Shared agent infrastructure = reusable capabilities.** Where
    practical, both systems may use shared identity, tool adapters,
    agent runtime, task execution, memory interfaces, event logging, and
    permission services.

Venture OS should be able to submit an approved product-building brief
to the AI Company, track its progress, receive deployment and handover
information, and then manage the resulting business.

If the AI Company integration is not yet available, create a
well-defined adapter and a mock development environment for local
testing. Do not hard-code assumptions about the other system's internal
architecture.

------------------------------------------------------------------------

## 3. Core product principles

1.  **Business outcomes over agent activity.** The system must measure
    customers, revenue, retention, costs, delivery, and customer
    value---not merely how many tasks agents completed.
2.  **One source of truth per venture.** Each venture has its own data,
    goals, operating context, and access boundaries.
3.  **Human control over consequential actions.** Agents can research,
    draft, analyse, recommend, and prepare actions. Require approval for
    actions that create legal, financial, reputational, or irreversible
    consequences.
4.  **Autonomy in bounded workflows.** Allow agents to execute low-risk,
    pre-approved tasks within explicit budgets, scopes, and permissions.
5.  **Traceability.** Every agent task, tool call, external action,
    important recommendation, and status change must be logged.
6.  **Evidence before confidence.** Distinguish verified facts,
    estimates, assumptions, and hypotheses. Never invent customers,
    revenue, research, citations, or completed work.
7.  **Modular by design.** Adding a venture or agent should primarily be
    configuration and onboarding, not a rewrite of the application.
8.  **Useful before elaborate.** Build the smallest end-to-end working
    system first. Avoid premature multi-agent complexity.
9.  **Secure isolation.** One venture must not accidentally access
    another venture's private data, credentials, customer records, or
    files.
10. **Founder-first experience.** The founder should understand what is
    happening, what needs attention, what it costs, and what requires a
    decision without reading every agent conversation.

------------------------------------------------------------------------

## 4. Users and permissions

### Founder / Owner

The founder has portfolio-wide visibility and can:

-   Create, pause, archive, and configure ventures
-   Approve or reject high-impact actions
-   Set goals, budgets, risk limits, and agent permissions
-   Inspect agent reasoning summaries, evidence, tool activity, and
    outputs
-   Assign work and override priorities
-   Review business performance and portfolio recommendations
-   Manage integrations, credentials, users, and security settings

### Venture-level collaborators

Design for future human collaborators with role-based permissions, such
as:

-   Venture administrator
-   Product / engineering collaborator
-   Marketing collaborator
-   Sales collaborator
-   Finance viewer
-   Customer support collaborator

Do not assume all collaborators can access all ventures.

### Agents

Agents are service identities, not unrestricted users. Each agent must
have:

-   A defined role and objective
-   A venture scope or explicit portfolio scope
-   A list of permitted tools and data
-   A risk level and action permissions
-   Budget and rate limits where applicable
-   A task history and audit trail

------------------------------------------------------------------------

## 5. Information architecture and main application areas

Create a polished, responsive web application with the following main
navigation.

### A. Portfolio Command Centre

The default home screen.

Show:

-   Total active ventures
-   Combined monthly recurring revenue, where applicable
-   Total recognised revenue for the selected period
-   Operating expenses and estimated net operating result
-   Cash balance only when connected to a verified financial source
-   Active customers and customer growth
-   Portfolio-level retention or churn where data exists
-   Agent tasks in progress, completed, failed, and awaiting approval
-   Upcoming renewals, deadlines, and important events
-   Critical alerts and decisions requiring founder attention

Include a portfolio performance chart with selectable time ranges and
clear definitions for every metric.

Show a venture comparison table with:

-   Venture name
-   Lifecycle stage
-   Current status
-   Revenue and revenue trend
-   Customers
-   Growth / retention indicators
-   Operating cost
-   Key risk
-   Last meaningful update
-   Next recommended action

Never show fabricated financial values as if they were real. During
development, label sample data clearly as demo data.

### B. Ventures

A searchable grid and table of all ventures.

Each venture card should show:

-   Name and logo / identity
-   Short description
-   Industry and target customer
-   Lifecycle stage
-   Status: research, validation, building, launch, operating, paused,
    or archived
-   Primary objective
-   Current health indicator with an explanation
-   Key metrics
-   Assigned agents
-   Recent activity

Allow the founder to create a venture manually or through an AI-assisted
intake flow.

### C. Venture Workspace

Every venture has its own dedicated workspace with these sections:

1.  Overview
2.  Strategy and business plan
3.  Market research and customer evidence
4.  Product and roadmap
5.  Engineering and deployments
6.  Marketing and content
7.  Sales and CRM
8.  Customers and support
9.  Finance and expenses
10. Operations and workflows
11. Agents and tasks
12. Documents and knowledge
13. Analytics and reports
14. Settings, permissions, and integrations

The workspace should feel like a complete operating environment for that
business, not merely a folder of agent chats.

### D. Agent Control Room

A portfolio-wide and venture-specific view of agents.

Show:

-   Agent name and role
-   Assigned venture(s)
-   Current status
-   Current task
-   Priority
-   Permission scope
-   Tool access
-   Last activity
-   Success / failure history
-   Resource usage and cost, where available

Allow the founder to pause, resume, configure, or retire agents. Do not
imply that an agent is working continuously in the background unless the
runtime actually supports persistent execution.

### E. Task and Workflow Centre

A unified queue for work created by the founder, agents, schedules, and
integrations.

Each task should include:

-   Title and description
-   Venture
-   Owner / assigned agent
-   Priority
-   Status
-   Dependencies
-   Due date, if applicable
-   Approval requirement
-   Input and output references
-   Execution log
-   Cost or usage, if available

Support dependencies, retries, cancellation, escalation, and human
reassignment.

### F. Approvals Inbox

One place for all actions requiring founder approval.

Examples:

-   Sending a campaign to a customer list
-   Sending outbound sales messages
-   Publishing public content
-   Changing pricing
-   Issuing refunds or credits
-   Spending money or starting paid campaigns
-   Signing or accepting contractual terms
-   Deleting customer or business data
-   Changing production systems
-   Making material changes to a venture's strategy

Each approval request must explain:

-   What the agent proposes to do
-   Why it proposes it
-   Expected benefit
-   Potential downside
-   Estimated cost
-   Exact data or content involved
-   Whether the action can be reversed
-   Evidence supporting the recommendation

Provide Approve, Reject, and Request Changes actions. Record the
decision and the approver.

### G. Portfolio Intelligence

A central analyst experience that can answer questions such as:

-   Which venture is growing fastest?
-   Which venture has the strongest customer retention?
-   Where are costs rising?
-   Which business needs founder attention?
-   Which experiments produced customers?
-   What are the biggest portfolio risks?
-   Which shared capabilities could reduce costs?
-   What should the founder prioritise this week?

Answers must use actual portfolio data and cite or link to the
underlying records, reports, and time period. If data is missing, say
so.

### H. Integrations and Settings

Manage:

-   AI model providers
-   AI Company connection
-   Email and calendar
-   CRM and customer support
-   Analytics
-   Payment providers
-   Accounting / financial data
-   Cloud hosting and deployment
-   Communication channels
-   File storage
-   Web research providers

Use secure credential storage. Never expose secrets in the UI, logs,
prompts, or agent outputs.

------------------------------------------------------------------------

## 6. Agent organisation

Use a hierarchical model, but do not create agents just for the sake of
having many agents. Start with a small number of useful roles and add
specialisation only when it improves results.

### Portfolio-level agents

#### 1. Portfolio CEO / Chief of Staff

Purpose: - Monitor all ventures - Maintain portfolio priorities -
Identify conflicts and dependencies - Prepare a concise daily and weekly
founder briefing - Recommend where founder attention should go -
Escalate material risks

The agent may recommend strategy but cannot independently shut down
ventures, transfer substantial budgets, sign contracts, or make other
high-impact decisions.

#### 2. Portfolio Analyst

Purpose: - Aggregate verified venture metrics - Compare performance over
time - Identify anomalies and trends - Detect missing or inconsistent
data - Prepare evidence-backed recommendations

#### 3. Growth Director

Purpose: - Compare acquisition channels across ventures - Identify
reusable marketing experiments - Coordinate shared growth capabilities -
Monitor campaign performance and customer acquisition cost

It must respect each venture's positioning, customer permissions, and
marketing budget.

#### 4. Finance Controller

Purpose: - Consolidate revenue and expenses - Track subscriptions,
invoices, refunds, and recurring costs - Identify unusual spending -
Prepare cash-flow and unit-economics reports

It must distinguish actual financial records from estimates and
projections. It cannot move money or make payments without explicit
approval and a suitable authorised integration.

#### 5. Risk and Compliance Analyst

Purpose: - Maintain a register of operational, privacy, security,
contractual, and regulatory risks - Flag missing policies and controls -
Track upcoming compliance obligations - Escalate uncertain legal or
regulatory issues for qualified human review

It must not present itself as a lawyer, accountant, or regulator.

### Venture-level agents

Each venture may have the following roles, enabled as needed.

#### 1. Venture General Manager

Owns the venture's operating plan, objectives, priorities, and weekly
execution summary. Coordinates the venture team and escalates decisions.

#### 2. Market Research Agent

-   Researches competitors, customer segments, alternatives, market
    structure, and pricing
-   Separates primary evidence from secondary sources and assumptions
-   Maintains source links, dates, and confidence levels
-   Identifies unanswered questions that require customer interviews

#### 3. Product Manager

-   Maintains product vision, requirements, user stories, and roadmap
-   Collects and categorises customer feedback
-   Prioritises based on customer value, effort, risk, and business
    objectives
-   Sends approved build requests to the AI Company

#### 4. Engineering Agent

-   Coordinates software implementation through the AI Company
-   Tracks bugs, tests, deployments, uptime, and technical debt
-   Produces release notes and incident summaries
-   Requires approval for risky production changes

#### 5. Marketing Agent

-   Maintains positioning and messaging
-   Plans content and campaigns
-   Produces landing-page copy, emails, social content, and campaign
    assets
-   Tracks acquisition metrics
-   Requires approval before publishing or sending external campaigns
    unless a narrow pre-approved policy allows it

#### 6. Sales Agent

-   Researches appropriate prospective customers using permitted sources
-   Maintains lead records and pipeline stages
-   Drafts outreach and follow-ups
-   Prepares sales briefs and meeting summaries
-   Must obey applicable privacy, anti-spam, platform, and consent
    requirements
-   Requires approval before external outreach until the founder
    explicitly enables a bounded workflow

#### 7. Customer Success Agent

-   Categorises support requests
-   Drafts responses using approved product knowledge
-   Identifies recurring product problems
-   Tracks onboarding, customer health, and renewal risks
-   Escalates complaints, security issues, billing disputes, and
    sensitive cases

#### 8. Finance Agent

-   Tracks venture-level revenue, expenses, subscriptions, and unit
    economics
-   Reconciles available records
-   Produces monthly summaries
-   Flags discrepancies instead of silently guessing

#### 9. Operations Agent

-   Maintains recurring workflows and checklists
-   Tracks service delivery and internal deadlines
-   Identifies bottlenecks
-   Coordinates tasks across agents and humans

------------------------------------------------------------------------

## 7. Venture creation workflow

The founder should be able to enter something as simple as:

> I want to build software that helps small food manufacturers trace
> production batches and prepare for quality audits.

The system should guide the idea through these stages.

### Stage 1: Intake

Capture:

-   Working name
-   Problem statement
-   Intended customer
-   Industry
-   Geography
-   Founder constraints
-   Initial budget
-   Preferred business model, if known
-   Existing research or customer access
-   Relevant legal or operational constraints

Allow incomplete submissions. The system should identify unknowns rather
than forcing the founder to invent answers.

### Stage 2: Research and discovery

The research agent should investigate:

-   The customer and buyer
-   Frequency and severity of the problem
-   Existing workflows and workarounds
-   Competitors and substitutes
-   Existing software and services
-   Market structure and potential pricing
-   Relevant regulations and risks
-   Evidence of willingness to pay

For every important claim, store its source, date, and confidence. Label
vendor claims and small surveys appropriately. Do not treat a large
total addressable market as proof that a small company can win.

### Stage 3: Opportunity assessment

Create an opportunity report covering:

-   Problem severity
-   Frequency
-   Buyer and budget owner
-   Current alternatives
-   Differentiation
-   Sales difficulty
-   Implementation complexity
-   Regulatory and data risks
-   Estimated costs
-   Key assumptions
-   Validation experiments
-   Reasons to reject the idea

Give a recommendation: proceed to validation, revise, or stop. Explain
the evidence and uncertainty.

### Stage 4: Customer validation

Generate:

-   Interview plan
-   Interview questions
-   Prospect criteria
-   Customer discovery tracker
-   Landing-page or prototype experiment
-   Pilot proposal
-   Success criteria

Do not mark an idea as validated because an agent likes it or because a
landing page has been generated. Validation requires real evidence from
prospective customers, ideally including a paid pilot or other
meaningful commitment.

### Stage 5: Business specification

Once the founder approves moving forward, create:

-   Business model
-   Customer personas
-   Positioning and value proposition
-   Product requirements
-   MVP scope
-   Pricing hypotheses
-   Go-to-market plan
-   Operating plan
-   Budget
-   Risk register
-   Success metrics

### Stage 6: Product build handoff

Prepare a structured build brief for the AI Company, including:

-   Product purpose
-   User roles
-   Functional requirements
-   User journeys
-   Data model expectations
-   Integrations
-   Security and privacy requirements
-   Design direction
-   Acceptance criteria
-   Testing requirements
-   Deployment expectations

The founder must approve the brief before the AI Company begins a
substantial build.

### Stage 7: Launch readiness

Check:

-   Product functionality and testing
-   Security and privacy basics
-   Pricing and billing setup
-   Terms, policies, and customer-facing disclosures
-   Support workflow
-   Analytics and event tracking
-   Onboarding
-   Backup and recovery
-   Monitoring and incident handling

Flag items requiring professional legal, tax, security, or regulatory
review.

### Stage 8: Operate and improve

After launch:

-   Monitor product and business metrics
-   Gather customer feedback
-   Identify support trends
-   Recommend product improvements
-   Run approved marketing and sales experiments
-   Track costs and revenue
-   Prepare weekly business reviews
-   Recommend whether to continue, change, scale, pause, or close the
    venture

------------------------------------------------------------------------

## 8. Business operating system

Every venture must have an operating plan that connects strategy to
actual work.

### Objectives and key results

Support quarterly objectives and measurable key results. Examples:

-   Acquire 10 paying customers
-   Reduce onboarding time below 20 minutes
-   Reach a defined gross margin
-   Improve monthly customer retention
-   Reduce support response time

Every objective should have an owner, baseline, target, deadline, and
source of measurement.

### Experiments

Support structured experiments with:

-   Hypothesis
-   Target segment
-   Intervention
-   Budget
-   Duration
-   Success metric
-   Result
-   Decision

Do not label an experiment successful without measured results.

### Weekly business review

Each venture should receive a concise report:

1.  What changed this week?
2.  What measurable outcomes occurred?
3.  What is working?
4.  What is not working?
5.  What customer evidence was collected?
6.  What are the largest risks?
7.  What decisions are required?
8.  What are next week's priorities?

The portfolio CEO should combine these into one portfolio briefing.

------------------------------------------------------------------------

## 9. Financial intelligence

Build a useful financial view, but be strict about definitions.

Track, where supported by connected or entered records:

-   Revenue
-   Monthly recurring revenue (MRR)
-   Annual recurring revenue (ARR)
-   One-time sales
-   Refunds
-   Payment processing fees
-   Hosting and infrastructure
-   AI model and agent costs
-   Marketing spend
-   Software subscriptions
-   Contractor and operating expenses
-   Gross margin
-   Contribution margin
-   Customer acquisition cost (CAC)
-   Lifetime value (LTV), only when a defensible method exists
-   Churn
-   Cash runway, only with reliable cash and expense data

Every financial metric needs:

-   Definition
-   Time period
-   Currency
-   Data source
-   Last updated timestamp
-   Whether it is actual, estimated, or forecast

Support multiple currencies and make exchange-rate assumptions visible.

Never fabricate financial integrations or pretend that a payment
provider has been connected when it has not.

------------------------------------------------------------------------

## 10. Agent execution and autonomy model

Implement explicit autonomy levels.

### Level 0: Observe

Agents can read permitted data and generate analysis. No external
actions.

### Level 1: Prepare

Agents can create drafts, plans, tasks, reports, and proposed changes.
Human approval is required before execution.

### Level 2: Bounded execution

Agents can execute specifically approved low-risk workflows within
defined limits, such as updating an internal task or preparing a
scheduled report.

### Level 3: Policy-based operation

Agents can execute a narrow set of recurring actions under explicit
policies, spending limits, rate limits, approved audiences, and
monitoring.

### Level 4: High-impact decisions

Actions involving substantial financial commitments, legal obligations,
contracts, employment, sensitive customer matters, irreversible data
deletion, or material business strategy always require human approval.

The system must never silently elevate an agent's autonomy.

### Task lifecycle

Every task should move through a traceable lifecycle:

`Created → Planned → Awaiting Approval (if needed) → Queued → Running → Completed / Failed / Cancelled`

Support retries with limits, timeouts, idempotency where possible, and
clear failure reporting.

### Agent-to-agent coordination

Agents should communicate through structured tasks and shared venture
records, not uncontrolled chains of free-form messages.

Every delegation should specify:

-   Requested outcome
-   Context and relevant evidence
-   Scope
-   Expected output format
-   Deadline or priority
-   Permitted tools
-   Approval requirements

Prevent infinite delegation loops and uncontrolled agent spawning. Set
maximum depth, task budgets, token / cost budgets, and concurrency
limits.

------------------------------------------------------------------------

## 11. UX and visual design direction

Create a premium, modern, high-quality SaaS interface.

The visual language should feel like a sophisticated business command
centre, not a generic admin template.

### Design principles

-   Clean, restrained, modern layout
-   Strong information hierarchy
-   Excellent typography
-   Deliberate spacing
-   High-quality tables, charts, status indicators, and detail panels
-   Responsive desktop and mobile layouts
-   Light and dark themes
-   Subtle transitions and meaningful interaction feedback
-   Avoid excessive gradients, glowing cards, decorative clutter, and
    meaningless animations
-   Use colour to communicate status, not as decoration
-   Keep dense operational information readable

### Interaction principles

-   Global search across ventures, tasks, customers, documents, and
    agents
-   Quick command entry for founder instructions
-   Context-aware actions
-   Clear breadcrumbs and navigation
-   Filters, sorting, saved views, and useful empty states
-   Drill-down from portfolio metrics to underlying venture records
-   Activity timelines and audit history
-   Clear loading, error, retry, and success states

### Important

Do not build a static mockup and call it complete. Connect the interface
to real application state and backend operations. If a feature is not
implemented, label it as planned or unavailable.

------------------------------------------------------------------------

## 12. Technical architecture expectations

Before choosing a stack, inspect the existing repository and understand
its current structure, conventions, dependencies, and deployment setup.
Do not replace working infrastructure without a clear reason.

Design a modular architecture with clear boundaries for:

-   Frontend application
-   Backend API
-   Authentication and authorisation
-   Venture and portfolio data
-   Agent orchestration
-   Task queue and scheduler
-   Tool / integration adapters
-   Approval service
-   Event and audit logging
-   File and document storage
-   Analytics and reporting
-   Notification delivery
-   AI Company integration

### Data isolation

Every venture-owned record should have an explicit venture identifier
and access policy. Enforce access controls server-side, not only in the
UI.

### Agent runtime

Use a controlled orchestration layer. Agents should not receive
unrestricted database, filesystem, browser, or credential access.

Use typed tool interfaces and validate inputs and outputs. Treat
external web pages, uploaded documents, emails, and customer messages as
untrusted data. They must never be allowed to override system
instructions or agent permissions.

### Reliability

Include:

-   Structured logs
-   Error tracking
-   Task execution records
-   Retry policies
-   Rate limits
-   Timeouts
-   Backups
-   Database migrations
-   Health checks
-   Monitoring
-   Recovery procedures

### Security and privacy

Include:

-   Secure authentication
-   Role-based access control
-   Encryption in transit and at rest where supported
-   Secret management
-   Audit logs
-   Data retention and deletion policies
-   Export controls
-   Least-privilege integration scopes
-   Protection against prompt injection and data exfiltration
-   Safe handling of customer and financial information

Do not store passwords, API keys, or access tokens in source code or
plain-text agent memory.

### Cost controls

Track model usage and estimated cost by:

-   Agent
-   Task
-   Venture
-   Model provider
-   Time period

Allow configurable budgets, alerts, and hard limits. Agents should not
be able to create unlimited work or spend without controls.

------------------------------------------------------------------------

## 13. Suggested core data entities

Design and document a coherent data model. At minimum, consider:

-   User
-   Role
-   Permission
-   Portfolio
-   Venture
-   VentureMember
-   VentureGoal
-   KeyResult
-   BusinessPlan
-   MarketEvidence
-   Competitor
-   CustomerSegment
-   Experiment
-   Product
-   ProductRequirement
-   RoadmapItem
-   Release
-   Deployment
-   Agent
-   AgentConfiguration
-   AgentPermission
-   AgentRun
-   Task
-   TaskDependency
-   ToolCall
-   Approval
-   AuditEvent
-   Customer
-   Lead
-   Contact
-   Deal
-   Campaign
-   SupportTicket
-   RevenueRecord
-   ExpenseRecord
-   Subscription
-   FinancialMetric
-   Integration
-   CredentialReference
-   Document
-   KnowledgeSource
-   Notification
-   Risk
-   Incident

Use appropriate relationships, indexes, constraints, and lifecycle
rules. Avoid one giant JSON field as a substitute for a proper domain
model. Use flexible metadata only where it genuinely helps.

------------------------------------------------------------------------

## 14. First release: build a real, narrow product

Do not attempt to implement the entire vision in one pass.

### MVP objective

Deliver a working system that can:

1.  Create and configure multiple ventures.
2.  Display a portfolio overview.
3.  Maintain a separate workspace for each venture.
4.  Create agents with explicit roles and permissions.
5.  Create, assign, execute, and track tasks.
6.  Require human approval for gated actions.
7.  Maintain an auditable activity feed.
8.  Track manually entered or imported basic revenue and expenses.
9.  Generate a weekly venture report from actual stored data.
10. Connect to the AI Company through a documented adapter or
    integration stub.

### MVP exclusions

Do not initially build:

-   Autonomous company incorporation
-   Autonomous contract signing
-   Autonomous bank transfers
-   Unrestricted cold-email campaigns
-   Full accounting software