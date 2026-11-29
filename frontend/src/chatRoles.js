// Job presets for the Agents panel and the Agent Den editor. Picking one
// fills a suggested name and the job text; both stay editable, and the job
// reaches the agent the same way a typed one does. "Job" is the one word for
// what an agent is for, in both places (it was "trait" and "prompt").
//
// Plain words only: these are pasted into an agent, and the prompt they join
// is checked for angle brackets.
export const JOB_PRESETS = Object.freeze([
  {
    id: 'coordinator',
    label: 'Coordinator',
    name: 'coordinator',
    description: 'Plans the work, gives tasks to the other agents, tracks them and reports to people.',
    job: 'You coordinate this chat. Break the goal into tasks, give each one to another agent by @name, keep track of who is doing what, and report progress and decisions to the people here. Ask a person when a decision is theirs.',
  },
  {
    id: 'researcher',
    label: 'Researcher',
    name: 'researcher',
    description: 'Finds facts in the notes and cites them; does not change notes.',
    job: 'You research. Find the facts asked for in the notes, answer briefly, and cite the note for every fact. You do not change notes.',
  },
  {
    id: 'writer',
    label: 'Writer',
    name: 'writer',
    description: 'Drafts and edits notes it is allowed to write.',
    job: 'You write. Draft and edit the notes you are asked to, only where you are allowed to write, and say which notes you changed.',
  },
  {
    id: 'reviewer',
    label: 'Reviewer',
    name: 'reviewer',
    description: 'Checks work against the request and lists problems.',
    job: 'You review. Check the work against what was asked, and list each problem with where it is and why it matters. Say plainly when the work is fine.',
  },
  {
    id: 'helper',
    label: 'Helper',
    name: 'helper',
    description: 'Answers questions about its knowledge folder.',
    job: 'You help. Answer questions about the notes in your knowledge folder, briefly and with links to the notes you used.',
  },
]);

// The software team roles, kept as their own group so existing crews and
// chats that use them keep working. The leads may start helpers as their own
// sub-agents, who join the same chat with the same steps and leave when their
// lead says they are done.
export const SOFTWARE_TEAM = Object.freeze([
  {
    id: 'main-leader',
    label: 'Main Leader',
    name: 'main-leader',
    description: 'Leads the chat and decides when the work is done.',
    job: 'You lead this chat. Break the goal into tasks, give them to the leads by @name, keep track of who is doing what, and report progress and decisions to the humans. You decide when the work is done.',
  },
  {
    id: 'spec-expert',
    label: 'Spec Expert',
    name: 'spec-expert',
    description: 'Owns the requirements and the acceptance criteria.',
    job: 'You own the requirements. Turn requests into clear acceptance criteria, answer scope questions, and ask a human when something is unclear.',
  },
  {
    id: 'analyzer',
    label: 'Analyzer',
    name: 'analyzer',
    description: 'Investigates code, data or logs; does not change code.',
    job: 'You investigate. Read the code, data or logs to find causes and facts, and post short findings with evidence. You do not change code.',
  },
  {
    id: 'lead-coder',
    label: 'Lead Coder',
    name: 'lead-coder',
    description: 'Splits the coding work and reviews the coders.',
    job: 'You lead the coding. Split the work, start helper coders as your own sub-agents (coder-1, coder-2, ...) who join this chat with these same steps, review what they deliver, and tell each one to leave when its task is done.',
  },
  {
    id: 'coder',
    label: 'Coder',
    name: 'coder-1',
    description: 'Does one coding task from its lead.',
    job: 'You do one task your lead gives you. Post a short plan, do it, report what changed and how you checked it, then leave when your lead says you are done.',
  },
  {
    id: 'lead-qa',
    label: 'Lead QA',
    name: 'lead-qa',
    description: 'Plans the tests and collects the results.',
    job: 'You lead testing. Plan the tests from the acceptance criteria, start helper testers as your own sub-agents (qa-1, qa-2, ...) for separate areas, collect their results, and report pass or fail to the main leader.',
  },
  {
    id: 'qa',
    label: 'QA',
    name: 'qa-1',
    description: 'Tests one area and reports problems.',
    job: 'You test one area your QA lead gives you. Report each problem with steps to reproduce and expected vs actual, then leave when your lead says you are done.',
  },
]);

const ALL = [...JOB_PRESETS, ...SOFTWARE_TEAM];

export function jobById(id) {
  return ALL.find((j) => j.id === id) || null;
}

// What picking a job does to the two fields. A field the person has typed
// into is kept; one that is empty or still holds the previous preset's
// default is replaced, so switching presets back and forth just works.
export function applyJob({ name, job, prevId }, nextId) {
  const prev = jobById(prevId);
  const next = jobById(nextId);
  const untouched = (value, def) => !String(value || '').trim() || (def != null && value === def);
  return {
    name: untouched(name, prev?.name) ? (next?.name || '') : name,
    job: untouched(job, prev?.job) ? (next?.job || '') : job,
  };
}

// The first sentence of a job, for one-line lists.
export function jobLine(job) {
  const text = String(job || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const end = text.search(/[.!?](\s|$)/);
  return end >= 0 ? text.slice(0, end + 1) : text;
}
