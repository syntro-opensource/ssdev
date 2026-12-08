/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const agentProjectName = require('./agentProjectName');

test('agent project names are stable and distinct for worktrees with the same basename', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-'));
  try {
    // Same-named directories in different parents must not share a Compose project.
    const first = path.join(root, 'first', 'website');
    const second = path.join(root, 'second', 'website');
    fs.mkdirSync(first, { recursive: true });
    fs.mkdirSync(second, { recursive: true });
    expect(agentProjectName(first)).toBe(agentProjectName(first));
    expect(agentProjectName(first)).not.toBe(agentProjectName(second));
    expect(agentProjectName(first)).toMatch(/^ssdev-agent-[a-f0-9]{20}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
