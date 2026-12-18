import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const directory = 'dist/public-site';
const origin = 'https://ahmershahdev.github.io/hooklarder';

for (const file of ['index.html', 'docs/index.html', '404.html']) {
  const path = join(directory, file);
  const source = await readFile(path, 'utf8');
  const html = source.replaceAll('href="/"', 'href="/hooklarder/"')
    .replaceAll('href="/docs/"', 'href="/hooklarder/docs/"')
    .replaceAll('href="/app/">Open console', 'href="https://github.com/ahmershahdev/hooklarder/releases/latest">Get the release')
    .replaceAll(' nonce="__HOOKLARDER_NONCE__"', '');
  const hashes = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
    .map((match) => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'");
  const policy = `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; script-src ${hashes.join(' ') || "'none'"}; base-uri 'none'; form-action 'none'`;
  const output = html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`);
  assert.ok(!output.includes('/app/">'));
  if (file !== '404.html') assert.ok(output.includes(`rel="canonical" href="${origin}/`));
  for (const match of output.matchAll(/(?:href|src)="(\/hooklarder\/[^"#]*)"/g)) {
    const resource = match[1].slice('/hooklarder/'.length);
    await readFile(join(directory, resource.endsWith('/') || !resource ? resource + 'index.html' : resource));
  }
  await writeFile(path, output);
}

for (const file of ['robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt']) {
  assert.ok((await readFile(join(directory, file), 'utf8')).length > 0);
}
assert.ok(!(await readdir(directory)).includes('app'));
assert.ok(!(await readdir(join(directory, 'assets'))).some((file) => file.endsWith('.js')));
