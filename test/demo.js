// Test stand-in for the Jira issues "Load demo dataset" creates: one fixed key per
// demo slug, with the status and due date the loader gives each (see DEMO_WORK).
import { DEMO_WORK, buildSeed, demoDueDate } from '../src/core/seed.js';

export const demoKeys = Object.fromEntries(DEMO_WORK.map((w, i) => [w.slug, `PLAT-${101 + i}`]));
export const demoWork = (now) => new Map(DEMO_WORK.map((w) => [demoKeys[w.slug], {
  key: demoKeys[w.slug], statusCategory: w.done ? 'done' : 'not-started', statusName: w.done ? 'Done' : 'To Do',
  summary: w.summary, assigneeAccountId: null, dueDate: demoDueDate(now, w.slug), slaRemainingMinutes: null,
}]));
export const loadDemo = (svc, viewer, now = new Date()) =>
  svc.loadSeed(viewer, buildSeed(now, demoKeys, viewer.accountId), demoWork(now));
