// Labelled demo seed with RELATIVE dates (T = load day) so drift fires
// whenever the app is tested, including during January judging.
// Everything is fictional, badged DEMO in the UI, and one-click purgeable.
// The engine runs identically on seed, imported, and judge-created data.

const day = (now, offset) => {
  const d = new Date(now.getTime() + offset * 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};

export function buildSeed(now = new Date()) {
  const accounts = [
    { id: 'northwind', name: 'Northwind Traders (demo)', tier: 'enterprise' },
    { id: 'globex', name: 'Globex (demo)', tier: 'growth' },
    { id: 'initech', name: 'Initech (demo)', tier: 'enterprise' },
    { id: 'umbrella', name: 'Umbrella Health (demo)', tier: 'enterprise' },
  ];
  // Demo figures are fictional and labelled with the rest of the seed (isDemo).
const base = { status: 'active', isDemo: true, ownerActive: true, riskWindowDays: 14, visibilityGroupIds: [],
  currency: 'USD', contractValue: null, slaCreditPerBreach: null };
  const commitments = [
    { ...base, id: 'demo-1', accountId: 'northwind', accountName: accounts[0].name,
      title: 'SSO (SAML) live for Northwind', kind: 'deliverable', dueDate: day(now, 3),
      contractValue: 480000,
      ownerAccountId: 'demo-owner-1', linkedWorkKeys: ['DEMO-101'],
      source: { type: 'sow', ref: 'SOW-2026-114 §3.2 (demo)', excerpt: 'Vendor shall deliver SAML SSO by the date in Exhibit A. (demo excerpt)', url: null } },
    { ...base, id: 'demo-2', accountId: 'globex', accountName: accounts[1].name,
      title: 'First-response SLA 4h for Globex', kind: 'sla', dueDate: null,
      sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 },
      slaCreditPerBreach: 7500,
      ownerAccountId: 'demo-owner-2', linkedWorkKeys: ['DEMO-201'],
      source: { type: 'sla_exhibit', ref: 'MSA Globex §7.1 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-3', accountId: 'initech', accountName: accounts[2].name,
      title: 'Quarterly business review + roadmap commitment', kind: 'deliverable', dueDate: day(now, -7),
      contractValue: 310000,
      ownerAccountId: null, ownerActive: false, linkedWorkKeys: [],
      source: { type: 'contract', ref: 'MSA Initech §5.4 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-4', accountId: 'northwind', accountName: accounts[0].name,
      title: 'Renewal notice decision: Northwind', kind: 'renewal', dueDate: day(now, 46), contractValue: 640000,
      noticeByDate: day(now, 16), noticeWindowDays: 30,
      ownerAccountId: 'demo-owner-1', linkedWorkKeys: ['DEMO-102'],
      source: { type: 'contract', ref: 'MSA Northwind §11.2 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-5', accountId: 'umbrella', accountName: accounts[3].name,
      title: 'Audit-log export for Umbrella Health', kind: 'deliverable', dueDate: day(now, 45),
      contractValue: 150000,
      ownerAccountId: 'demo-owner-3', linkedWorkKeys: ['DEMO-301'],
      source: { type: 'sow', ref: 'SOW-UH-88 §2.1 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-6', accountId: 'globex', accountName: accounts[1].name,
      title: 'Custom domain rollout: Globex', kind: 'deliverable', dueDate: day(now, -20),
      status: 'fulfilled', fulfilledAt: day(now, -21), contractValue: 90000,
      ownerAccountId: 'demo-owner-2', linkedWorkKeys: ['DEMO-202'],
      source: { type: 'order_form', ref: 'OF-GLX-12 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-7', accountId: 'initech', accountName: accounts[2].name,
      title: 'Named support engineer: Initech', kind: 'staffing', dueDate: day(now, 60),
      ownerAccountId: 'demo-owner-2', linkedWorkKeys: ['DEMO-103'],
      source: { type: 'manual', ref: null, excerpt: null, url: null } },
    { ...base, id: 'demo-8', accountId: 'umbrella', accountName: accounts[3].name,
      title: 'Data-residency region pinning: Umbrella', kind: 'deliverable', dueDate: day(now, 30),
      contractValue: 275000,
      ownerAccountId: 'demo-owner-3', linkedWorkKeys: ['DEMO-302'],
      source: { type: 'contract', ref: 'MSA Umbrella §9.3 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-9', accountId: 'globex', accountName: accounts[1].name,
      title: 'Renewal notice decision: Globex (decided)', kind: 'renewal', dueDate: day(now, 90),
      noticeByDate: day(now, 20), noticeWindowDays: 30, decisionRecordedAt: day(now, -2),
      ownerAccountId: 'demo-owner-2', linkedWorkKeys: ['DEMO-203'],
      source: { type: 'contract', ref: 'MSA Globex §12.1 (demo)', excerpt: null, url: null } },
  ].map((c) => ({ approverRole: 'account-owner', createdBy: 'wordbound-seed',
    createdAt: now.toISOString(), updatedAt: now.toISOString(), version: 1, ...c }));

  // Demo work facts used only when the linked DEMO-* issues do not exist on
  // the site (they normally won't). Labelled demo; real Jira facts for the
  // same keys, if present, take precedence in the scan merge.
  const demoWork = [
    { key: 'DEMO-101', statusCategory: 'blocked', summary: 'SAML SSO implementation (demo)' },
    { key: 'DEMO-201', statusCategory: 'in-progress', slaRemainingMinutes: 25, summary: 'Globex login outage request (demo)' },
    { key: 'DEMO-102', statusCategory: 'in-progress', summary: 'Northwind renewal prep (demo)' },
    { key: 'DEMO-301', statusCategory: 'in-progress', summary: 'Audit-log export (demo)' },
    { key: 'DEMO-103', statusCategory: 'in-progress', summary: 'Support staffing (demo)' },
    { key: 'DEMO-302', statusCategory: 'cancelled', summary: 'Region pinning (demo, cancelled)' },
    { key: 'DEMO-203', statusCategory: 'in-progress', summary: 'Globex renewal prep (demo)' },
  ];
  return { accounts, commitments, demoWork };
}
