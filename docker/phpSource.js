const fs = require('fs');

function inlinePhpSource(files) {
  return files
    .map((file) => fs.readFileSync(file, 'utf8').replace(/^<\?php\s*/, ''))
    .join('\n');
}

module.exports = inlinePhpSource;
