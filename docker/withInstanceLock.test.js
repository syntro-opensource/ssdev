/* eslint-env jest */
const withInstanceLock = require('./withInstanceLock');

test('serializes competing startups and releases the lock on failure', async () => {
  const events = [];
  let releaseFirst;
  let notifyFirst;
  const firstStarted = new Promise((resolve) => { notifyFirst = resolve; });
  const first = withInstanceLock(async () => {
    events.push('first');
    notifyFirst();
    await new Promise((resolve) => { releaseFirst = resolve; });
    throw new Error('startup failed');
  });
  await firstStarted;
  const second = withInstanceLock(async () => { events.push('second'); });
  releaseFirst();
  await expect(first).rejects.toThrow('startup failed');
  await second;
  expect(events).toEqual(['first', 'second']);
});
