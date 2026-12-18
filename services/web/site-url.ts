export const defaultSiteUrl = 'https://ahmershahdev.github.io/hooklarder';

export function publicSiteUrl(configured = process.env.HOOKLARDER_SITE_URL) {
  const url = new URL(configured || defaultSiteUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !/^(?:\/[a-zA-Z0-9._-]+)*\/?$/.test(url.pathname)) throw new Error('Invalid public site URL');
  url.protocol = 'https:';
  const base = url.pathname.replace(/\/+$/, '') + '/';
  return { canonical: url.origin + base.slice(0, -1), base };
}
