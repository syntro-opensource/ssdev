/* eslint-env jest */
const withInstanceLock = require('./withInstanceLock');

test('serializes competing startups and releases the lock on failure', async () => {
  const events = [];
  let releaseFirst;
  let notifyFirst;
  // Hold the first callback open until a competing lock request has been started.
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
  // A failed startup must release the lock so the waiting callback can finish.
  await expect(first).rejects.toThrow('startup failed');
  await second;
  expect(events).toEqual(['first', 'second']);
});
