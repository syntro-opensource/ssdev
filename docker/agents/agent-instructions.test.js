/* eslint-env jest */
const fs = require('fs');
const path = require('path');

const agents = ['pi', 'copilot', 'opencode'];

test.each(agents)('%s copies only its own independent Markdown pair', (agent) => {
  const dockerfile = fs.readFileSync(path.join(__dirname, `${agent}.Dockerfile`), 'utf8');
  const copies = [...dockerfile.matchAll(/^COPY (docker\/agents\/[^ ]+\.md) /gm)]
    .map((match) => match[1]);
  expect(copies).toEqual([
    `docker/agents/${agent}/project.md`,
    `docker/agents/${agent}/module.md`,
  ]);
});
