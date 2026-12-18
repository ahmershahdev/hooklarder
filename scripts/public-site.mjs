import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultSiteUrl, publicSiteUrl } from '../services/web/site-url.ts';

const directory = 'dist/public-site';
const { canonical, base } = publicSiteUrl();

for (const file of ['index.html', 'docs/index.html', '404.html']) {
  const path = join(directory, file);
  const source = await readFile(path, 'utf8');
  const html = source.replaceAll(defaultSiteUrl, canonical)
    .replaceAll('href="/"', `href="${base}"`)
    .replaceAll('href="/docs/"', `href="${base}docs/"`)
    .replaceAll('href="/app/">Open console', 'href="https://github.com/ahmershahdev/hooklarder/releases/latest">Get the release')
    .replaceAll(' nonce="__HOOKLARDER_NONCE__"', '');
  const hashes = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
    .map((match) => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'");
  const policy = `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; script-src ${hashes.join(' ') || "'none'"}; base-uri 'none'; form-action 'none'`;
  const output = html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`);
  assert.ok(!output.includes('/app/">'));
  if (file !== '404.html') assert.ok(output.includes(`rel="canonical" href="${canonical}/`));
  for (const match of output.matchAll(/(?:href|src)="(\/[^"#]*)"/g)) {
    assert.ok(match[1].startsWith(base));
    const resource = match[1].slice(base.length);
    await readFile(join(directory, resource.endsWith('/') || !resource ? resource + 'index.html' : resource));
  }
  await writeFile(path, output);
}

for (const file of ['robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt']) {
  const path = join(directory, file);
  const content = await readFile(path, 'utf8');
  assert.ok(content.length > 0);
  await writeFile(path, content.replaceAll(defaultSiteUrl, canonical));
}
assert.ok(!(await readdir(directory)).includes('app'));
assert.ok(!(await readdir(join(directory, 'assets'))).some((file) => file.endsWith('.js')));
