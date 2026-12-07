import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { expect, it } from 'vitest';
it('produces a reproducible installable ZIP with checksums and exactly the public runtime assets', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  expect(readFileSync('RELEASE.md', 'utf8').split('\n')[0]).toBe(`# Arara Browser ${pkg.version}`);
  expect(lock.version).toBe(pkg.version);
  expect(lock.packages[''].version).toBe(pkg.version);
  const name = `arara-browser-${pkg.version}.zip`;
  execFileSync(process.execPath, ['scripts/build.mjs']);
  const first = readFileSync(`dist/${name}`);
  execFileSync(process.execPath, ['scripts/build.mjs']);
  expect(readFileSync(`dist/${name}`).equals(first)).toBe(true);
  const hash = createHash('sha256').update(first).digest('hex');
  expect(readFileSync('dist/SHA256SUMS', 'utf8')).toBe(`${hash}  ${name}\n${hash}  arara-browser-${pkg.version}.xpi\n`);
  expect(readFileSync(`dist/arara-browser-${pkg.version}.xpi`).equals(first)).toBe(true);
  const files = unzipSync(first);
  expect(Object.keys(files).sort()).toEqual([...readdirSync('extension', { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name !== 'picker.js').map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').replace(/^extension\//, '')), 'LICENSE'].sort());
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
  expect(manifest.version).toBe(pkg.version);
  expect(manifest.manifest_version).toBe(3);
  for (const name of [manifest.background.service_worker, manifest.action.default_popup, ...manifest.content_scripts.flatMap((script: { js: string[] }) => script.js)]) expect(files[name]).toBeDefined();
  expect(files['content.js']).toHaveLength(0);
  expect(files['picker.js']).toBeUndefined();
  expect(manifest.content_scripts.flatMap((script: { js: string[] }) => script.js)).not.toContain('content.js');
  for (const [name, bytes] of Object.entries(files)) {
    if (name === 'content.js') continue;
    expect(Buffer.from(bytes).equals(readFileSync(name === 'LICENSE' ? name : `extension/${name}`))).toBe(true);
    if (name.endsWith('.js')) expect(() => new Script(Buffer.from(bytes).toString(), { filename: name })).not.toThrow();
  }
});
