import { expect, it } from 'vitest';
import { defaultSiteUrl, publicSiteUrl } from './site-url.js';

it('uses the project path by default and root paths for custom domains', () => {
  expect(publicSiteUrl('')).toEqual({ canonical: defaultSiteUrl, base: '/hooklarder/' });
  expect(publicSiteUrl('https://hooklarder.ahmershah.dev/')).toEqual({
    canonical: 'https://hooklarder.ahmershah.dev', base: '/',
  });
  expect(publicSiteUrl('http://hooklarder.ahmershah.dev/')).toEqual({
    canonical: 'https://hooklarder.ahmershah.dev', base: '/',
  });
});

it.each(['ftp://example.test', 'https://example.test?query=1', 'https://user:secret@example.test',
  'https://example.test/#fragment', 'https://example.test//other'])('rejects invalid public site URLs (%s)', (url) => {
  expect(() => publicSiteUrl(url)).toThrow('Invalid public site URL');
});
