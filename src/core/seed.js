// Labelled demo seed with RELATIVE dates (T = load day) so drift fires
// whenever the app is tested, including during January judging.
// The customers and contract figures are fictional, badged DEMO in the UI and
// one-click purgeable. The linked work is real Jira issues, created on the
// site that loads the demo (see DEMO_WORK), so a judge can edit them.
// The engine runs identically on seed, imported, and judge-created data.

const day = (now, offset) => {
  const d = new Date(now.getTime() + offset * 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};


// The Jira issues the demo commitments link to. slug is stable across loads:
// each issue carries the label wordbound-demo-<slug>, which is how a repeat
// load finds it instead of creating a second one. dueOffset: days from load
// day. done: transitioned to a Done status when the workflow allows it.
export const DEMO_WORK = [
  { slug: 'sso', summary: 'Northwind: ship SAML single sign-on', dueOffset: 3 },
  { slug: 'renewal-northwind', summary: 'Northwind: renewal decision brief', dueOffset: 40 },
  { slug: 'audit-log', summary: 'Umbrella Health: audit-log export', dueOffset: 40 },
  { slug: 'domain', summary: 'Globex: custom domain rollout', dueOffset: -21, done: true },
  { slug: 'support', summary: 'Initech: named support engineer', dueOffset: 55 },
  { slug: 'qbr', summary: 'Initech: quarterly business review and roadmap', dueOffset: 5 },
  { slug: 'renewal-globex', summary: 'Globex: renewal decision brief', dueOffset: 60 },
];
export const demoLabel = (slug) => `wordbound-demo-${slug}`;
export const demoDueDate = (now, slug) => day(now, DEMO_WORK.find((w) => w.slug === slug).dueOffset);

/**
 * keys: slug -> real Jira issue key (from DEMO_WORK). ownerAccountId: the
 * person loading the demo, who then owns the seeded promises.
 */
export function buildSeed(now = new Date(), keys, ownerAccountId = null) {
  const accounts = [
    { id: 'northwind', name: 'Northwind Traders (demo)', tier: 'enterprise' },
    { id: 'globex', name: 'Globex (demo)', tier: 'growth' },
    { id: 'initech', name: 'Initech (demo)', tier: 'enterprise' },
    { id: 'umbrella', name: 'Umbrella Health (demo)', tier: 'enterprise' },
  ];
  const work = (slug) => {
    if (!keys?.[slug]) throw new Error(`no Jira issue for demo work "${slug}"`);
    return [keys[slug]];
  };
  // Demo figures are fictional and labelled with the rest of the seed (isDemo).
  const base = { status: 'active', isDemo: true, ownerActive: true, riskWindowDays: 14, visibilityGroupIds: [],
    currency: 'USD', contractValue: null, slaCreditPerBreach: null, ownerAccountId };
  const commitments = [
    { ...base, id: 'demo-1', accountId: 'northwind', accountName: accounts[0].name,
      title: 'SSO (SAML) live for Northwind', kind: 'deliverable', dueDate: day(now, 3),
      contractValue: 480000, linkedWorkKeys: work('sso'),
      source: { type: 'sow', ref: 'SOW-2026-114 §3.2 (demo)', excerpt: 'Vendor shall deliver SAML SSO by the date in Exhibit A. (demo excerpt)', url: null } },
    { ...base, id: 'demo-3', accountId: 'initech', accountName: accounts[2].name,
      title: 'Quarterly business review + roadmap commitment', kind: 'deliverable', dueDate: day(now, -7),
      contractValue: 310000, ownerAccountId: null, ownerActive: false, linkedWorkKeys: work('qbr'),
      source: { type: 'contract', ref: 'MSA Initech §5.4 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-4', accountId: 'northwind', accountName: accounts[0].name,
      title: 'Renewal notice decision: Northwind', kind: 'renewal', dueDate: day(now, 46), contractValue: 640000,
      noticeByDate: day(now, 16), noticeWindowDays: 30, linkedWorkKeys: work('renewal-northwind'),
      source: { type: 'contract', ref: 'MSA Northwind §11.2 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-5', accountId: 'umbrella', accountName: accounts[3].name,
      title: 'Audit-log export for Umbrella Health', kind: 'deliverable', dueDate: day(now, 45),
      contractValue: 150000, linkedWorkKeys: work('audit-log'),
      source: { type: 'sow', ref: 'SOW-UH-88 §2.1 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-6', accountId: 'globex', accountName: accounts[1].name,
      title: 'Custom domain rollout: Globex', kind: 'deliverable', dueDate: day(now, -20),
      status: 'fulfilled', fulfilledAt: day(now, -21), contractValue: 90000, linkedWorkKeys: work('domain'),
      source: { type: 'order_form', ref: 'OF-GLX-12 (demo)', excerpt: null, url: null } },
    { ...base, id: 'demo-7', accountId: 'initech', accountName: accounts[2].name,
      title: 'Named support engineer: Initech', kind: 'staffing', dueDate: day(now, 60),
      linkedWorkKeys: work('support'),
      source: { type: 'manual', ref: null, excerpt: null, url: null } },
    { ...base, id: 'demo-9', accountId: 'globex', accountName: accounts[1].name,
      title: 'Renewal notice decision: Globex (decided)', kind: 'renewal', dueDate: day(now, 90),
      noticeByDate: day(now, 20), noticeWindowDays: 30, decisionRecordedAt: day(now, -2),
      linkedWorkKeys: work('renewal-globex'),
      source: { type: 'contract', ref: 'MSA Globex §12.1 (demo)', excerpt: null, url: null } },
  ].map((c) => ({ approverRole: 'account-owner', createdBy: 'wordbound-seed',
    createdAt: now.toISOString(), updatedAt: now.toISOString(), version: 1, ...c }));
  return { accounts, commitments };
}
