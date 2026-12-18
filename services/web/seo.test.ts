import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';

const origin = 'https://ahmershahdev.github.io/hooklarder';
const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

it('publishes canonical public pages and keeps private event routes outside the index', async () => {
  const [home, docs, app, sitemap, robots, llms, full] = await Promise.all([
    read('./index.html'), read('./docs/index.html'), read('./app/index.html'), read('./public/sitemap.xml'),
    read('./public/robots.txt'), read('./public/llms.txt'), read('./public/llms-full.txt'),
  ]);
  expect(home).toContain('rel="canonical" href="' + origin + '/"');
  expect(docs).toContain('rel="canonical" href="' + origin + '/docs/"');
  expect(app).toContain('noindex, nofollow');
  const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
  expect(urls).toEqual([origin + '/', origin + '/docs/']);
  expect(robots).toContain('Disallow: /app');
  expect(robots).toContain('Disallow: /api/');
  expect(robots).toContain('Sitemap: ' + origin + '/sitemap.xml');
  expect(llms).toContain(origin + '/llms-full.txt');
  expect(full).toContain('GET /api/events/{id}');
});

it('provides valid application and documentation breadcrumb JSON-LD', async () => {
  const parse = (html: string) => JSON.parse(html.match(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/s)![1]!);
  expect(parse(await read('./index.html'))['@graph']).toEqual(expect.arrayContaining([
    expect.objectContaining({ '@type': 'SoftwareApplication', name: 'HookLarder', url: origin + '/' }),
  ]));
  expect(parse(await read('./docs/index.html'))).toMatchObject({
    '@type': 'BreadcrumbList',
    itemListElement: [{ position: 1, item: origin + '/' }, { position: 2, item: origin + '/docs/' }],
  });
});
