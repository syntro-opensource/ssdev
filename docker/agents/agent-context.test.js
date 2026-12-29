/* eslint-env jest */
const fs = require('fs');
const path = require('path');
const { mergeContext } = require('./agent-context');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'context-manifest.json'), 'utf8'));
const currentProject = fs.readFileSync(path.join(__dirname, 'pi/project.md'));
const currentModule = fs.readFileSync(path.join(__dirname, 'pi/module.md'));
const newlinePair = Buffer.from('\n\n');
const personal = Buffer.from('personal tail');

function body(context) {
  const marker = context.toString('latin1').indexOf('<!-- ssdev:generated-context-end sha256:');
  return context.subarray(0, marker);
}

function fixedBlock(context) {
  return Buffer.concat([body(context), Buffer.from('<!-- ssdev:generated-context-end -->\n')]);
}

function merge(current, native, hasNative = true) {
  return mergeContext(current, native, manifest, hasNative);
}

test('removes repeated known blocks and keeps the personal suffix', () => {
  const native = Buffer.concat([currentModule, newlinePair, currentModule, newlinePair, personal]);
  expect(merge(currentModule, native)).toEqual(
    Buffer.concat([currentModule, newlinePair, personal]),
  );
});

test('upgrades an exact fixed-marker block', () => {
  const native = Buffer.concat([fixedBlock(currentProject), newlinePair, personal]);
  expect(merge(currentProject, native)).toEqual(
    Buffer.concat([currentProject, newlinePair, personal]),
  );
});

test('preserves personal prefix and suffix around an old block', () => {
  const prefix = Buffer.from('## My personal notes\n');
  const native = Buffer.concat([prefix, body(currentProject), newlinePair, personal]);
  expect(merge(currentProject, native)).toEqual(
    Buffer.concat([currentProject, newlinePair, prefix, personal]),
  );
});

test('accepts a modified legacy module dependency paragraph', () => {
  const legacy = Buffer.from(body(currentModule).toString().replace(
    'Composer does not install',
    'OLD Composer does not install',
  ));
  const native = Buffer.concat([legacy, newlinePair, personal]);
  expect(merge(currentModule, native)).toEqual(
    Buffer.concat([currentModule, newlinePair, personal]),
  );
});

test('preserves personal Markdown that resembles a generated block', () => {
  const fake = Buffer.from([
    '# ssdev module environment',
    'arbitrary body',
    '<!-- ssdev:generated-context-end -->',
    '',
    '',
  ].join('\n'));
  const native = Buffer.concat([currentProject, newlinePair, fake, personal]);
  expect(merge(currentProject, native)).toEqual(native);
});

test('preserves an empty personal suffix delimiter', () => {
  const native = Buffer.concat([currentModule, newlinePair]);
  expect(merge(currentModule, native)).toEqual(native);
});
