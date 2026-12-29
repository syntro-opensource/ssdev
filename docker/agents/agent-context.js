#!/usr/bin/env node
/* eslint-disable no-restricted-syntax, no-continue */
const fs = require('fs');
const crypto = require('crypto');

const HEADINGS = {
  project: Buffer.from('# ssdev project environment\n'),
  module: Buffer.from('# ssdev module environment\n'),
};
const FIXED_MARKER = '<!-- ssdev:generated-context-end -->';
const LEGACY_MARKER = "no guarantee is made about the model's actual input or behaviour.";
const NEWLINE_PAIR = Buffer.from('\n\n');

/**
 * Hash a buffer.
 * @param {Buffer} value bytes to hash
 * @return {string} hexadecimal SHA-256 digest
 */
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Test for a generated heading at a byte offset.
 * @param {Buffer} data native file bytes
 * @param {number} offset candidate offset
 * @param {string} mode project or module
 * @return {boolean} whether the heading matches
 */
function headingAt(data, offset, mode) {
  const heading = HEADINGS[mode];
  return data.subarray(offset, offset + heading.length).equals(heading);
}

/**
 * Find the next project or module heading.
 * @param {Buffer} data native file bytes
 * @param {number} from first byte to inspect
 * @return {{offset: number, mode: string}|null} nearest heading
 */
function nextHeading(data, from) {
  let best = null;
  for (const [mode, heading] of Object.entries(HEADINGS)) {
    const offset = data.indexOf(heading, from);
    if (offset >= 0 && (!best || offset < best.offset)) best = { offset, mode };
  }
  return best;
}

/**
 * Read the delimiter following a generated block.
 * @param {Buffer} data native file bytes
 * @param {number} end first byte after the block
 * @return {{delimiter: boolean, personalStart: number}} delimiter details
 */
function delimiterAt(data, end) {
  if (end === data.length) return { delimiter: false, personalStart: end };
  if (data.subarray(end, end + 2).equals(NEWLINE_PAIR)) {
    return { delimiter: true, personalStart: end + 2 };
  }
  return { delimiter: false, personalStart: end };
}

/**
 * Validate an exact known generated block.
 * @param {Buffer} data native file bytes
 * @param {number} start block start
 * @param {number} end block end
 * @param {string} mode project or module
 * @param {Object} manifest known generated blocks
 * @return {boolean} whether the complete block is known
 */
function exactBlock(data, start, end, mode, manifest) {
  const block = data.subarray(start, end);
  const hash = sha256(block);
  return manifest.exact.some((entry) => (
    entry.mode === mode && entry.size === block.length && entry.sha256 === hash
  ));
}

/**
 * Validate a hashed body against known generated content.
 * @param {Buffer} body generated block body
 * @param {string} mode project or module
 * @param {Object} manifest known generated blocks
 * @return {boolean} whether the complete body is known
 */
function knownHashedBlock(body, mode, manifest) {
  const hash = sha256(body);
  return manifest.hashed.some((entry) => (
    entry.mode === mode && entry.size === body.length && entry.sha256 === hash
  ));
}

/**
 * Find a validated generated block beginning at a heading.
 * @param {Buffer} data native file bytes
 * @param {number} start heading offset
 * @param {string} mode project or module
 * @param {Object} manifest known generated blocks
 * @return {{end: number, delimiter: boolean, personalStart: number}|null} block details
 */
function parseBlockAt(data, start, mode, manifest) {
  const text = data.toString('latin1');
  const candidates = [];
  const add = (end) => {
    if (end <= start) return;
    const delimiter = delimiterAt(data, end);
    if (delimiter && delimiter.personalStart > start) {
      candidates.push({ end, ...delimiter });
    }
  };

  const hashPattern = /<!-- ssdev:generated-context-end sha256:([0-9a-f]{64}) -->/g;
  for (const match of text.matchAll(hashPattern)) {
    if (match.index < start) continue;
    const markerEnd = match.index + match[0].length;
    if (text[markerEnd] !== '\n'
      || (match.index > start && text[match.index - 1] !== '\n')) continue;
    const body = data.subarray(start, match.index);
    if (sha256(body) !== match[1] || !knownHashedBlock(body, mode, manifest)) continue;
    add(markerEnd + 1);
  }

  let fixedAt = text.indexOf(FIXED_MARKER, start);
  while (fixedAt >= 0) {
    const markerEnd = fixedAt + FIXED_MARKER.length;
    if (text[markerEnd] === '\n'
      && exactBlock(data, start, markerEnd + 1, mode, manifest)) {
      add(markerEnd + 1);
    }
    fixedAt = text.indexOf(FIXED_MARKER, fixedAt + 1);
  }

  let legacyAt = text.indexOf(LEGACY_MARKER, start);
  while (legacyAt >= 0) {
    const markerEnd = legacyAt + LEGACY_MARKER.length;
    if (text[markerEnd] === '\n') {
      const end = markerEnd + 1;
      if (exactBlock(data, start, end, mode, manifest)) add(end);
    }
    legacyAt = text.indexOf(LEGACY_MARKER, legacyAt + 1);
  }

  if (candidates.length === 0) return null;
  candidates.sort((left, right) => right.end - left.end);
  return candidates[0];
}

/**
 * Remove validated generated blocks and retain personal bytes in original order.
 * @param {Buffer} data native file bytes
 * @param {Object} manifest known generated blocks
 * @return {{personal: Buffer, found: boolean, lastDelimiter: boolean}} merge details
 */
function parseNative(data, manifest) {
  let scan = 0;
  let segmentStart = 0;
  let found = false;
  let lastDelimiter = false;
  const personalParts = [];

  while (scan < data.length) {
    const heading = nextHeading(data, scan);
    if (!heading) break;
    const block = parseBlockAt(data, heading.offset, heading.mode, manifest);
    if (!block || block.personalStart <= heading.offset) {
      scan = heading.offset + 1;
      continue;
    }
    if (heading.offset > segmentStart) {
      personalParts.push(data.subarray(segmentStart, heading.offset));
    }
    found = true;
    lastDelimiter = block.delimiter;
    segmentStart = block.personalStart;
    scan = segmentStart;
  }

  if (!found) return { personal: data, found: false, lastDelimiter: false };
  if (segmentStart < data.length) personalParts.push(data.subarray(segmentStart));
  return { personal: Buffer.concat(personalParts), found: true, lastDelimiter };
}

/**
 * Validate the current static context and its content hash.
 * @param {Buffer} current current static context bytes
 * @param {Object} manifest known generated blocks
 * @return {void}
 */
function validateCurrentContext(current, manifest) {
  const text = current.toString('latin1');
  const match = /<!-- ssdev:generated-context-end sha256:([0-9a-f]{64}) -->\n$/.exec(text);
  if (!match) throw new Error('current context has no hashed end marker');
  let mode = null;
  if (headingAt(current, 0, 'project')) mode = 'project';
  else if (headingAt(current, 0, 'module')) mode = 'module';
  if (!mode) throw new Error('current context has no generated heading');
  const body = current.subarray(0, match.index);
  if (sha256(body) !== match[1]) throw new Error('current context hash mismatch');
  if (!knownHashedBlock(body, mode, manifest)) {
    throw new Error('current context is not known generated content');
  }
}

/**
 * Merge current instructions with native personal content.
 * @param {Buffer} current current static context bytes
 * @param {Buffer|null} native existing native file bytes
 * @param {Object} manifest known generated blocks
 * @param {boolean} hasNative whether the native file exists
 * @return {Buffer} merged instruction bytes
 */
function mergeContext(current, native, manifest, hasNative) {
  validateCurrentContext(current, manifest);
  if (!hasNative) return current;
  const parsed = parseNative(native, manifest);
  const separator = !parsed.found || parsed.personal.length > 0 || parsed.lastDelimiter ? '\n\n' : '';
  return Buffer.concat([current, Buffer.from(separator), parsed.personal]);
}

/**
 * Merge one native instruction file through the command-line interface.
 * @return {void}
 */
function main() {
  const [currentPath, nativePath, outputPath, manifestPath] = process.argv.slice(2);
  if (!currentPath || !nativePath || !outputPath || !manifestPath) {
    throw new Error('usage: agent-context.js CURRENT NATIVE OUTPUT MANIFEST');
  }
  const current = fs.readFileSync(currentPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const hasNative = fs.existsSync(nativePath);
  const native = hasNative ? fs.readFileSync(nativePath) : null;
  fs.writeFileSync(outputPath, mergeContext(current, native, manifest, hasNative));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`ssdev: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { mergeContext, parseNative, validateCurrentContext };
