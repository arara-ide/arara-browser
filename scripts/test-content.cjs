const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { unzipSync } = require('fflate');

const { version } = require('../package.json');
const assets = unzipSync(readFileSync(`dist/arara-browser-${version}.zip`));
const manifest = JSON.parse(Buffer.from(assets['manifest.json']).toString('utf8'));
const scripts = manifest.content_scripts.flatMap(entry => entry.js);
assert.equal(manifest.version, version);
assert.ok(scripts.includes('agent.js'));
assert.ok(scripts.includes('page-hooks.js'));
assert.ok(manifest.content_scripts.every(entry => entry.matches.length === 1 && entry.matches[0] === '<all_urls>'));
for (const file of scripts) assert.ok(assets[file]?.length, file);
for (const file of ['content.js', 'picker.js']) assert.equal(assets[file], undefined, file);
console.log('Content scripts packaged for every site: PASS');
