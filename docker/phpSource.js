const fs = require('fs');

/**
 * Concatenate PHP files into inline source without opening tags.
 *
 * @param {string[]} files PHP files to read.
 * @returns {string} Inline PHP source.
 */
function inlinePhpSource(files) {
  return files
    .map((file) => fs.readFileSync(file, 'utf8').replace(/^<\?php\s*/, ''))
    .join('\n');
}

module.exports = inlinePhpSource;
