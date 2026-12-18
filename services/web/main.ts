import { fileURLToPath } from 'node:url';
import { parsePort } from '../../packages/config/port.js';
import { AuthGateway } from './auth.js';
import { createOidcProvider } from './oidc.js';
import { readSessionKey, SessionCookies } from './session.js';
import { createWebServer } from './server.js';

const apiOrigin = process.env.API_INTERNAL_URL;
const publicOrigin = process.env.HOOKLARDER_WEB_ORIGIN;
if (!apiOrigin || !publicOrigin) throw new Error('API_INTERNAL_URL and HOOKLARDER_WEB_ORIGIN are required');

const issuer = process.env.HOOKLARDER_OIDC_ISSUER;
const clientId = process.env.HOOKLARDER_OIDC_CLIENT_ID;
const clientSecret = process.env.HOOKLARDER_OIDC_CLIENT_SECRET;
const sessionKey = process.env.HOOKLARDER_SESSION_KEY;
const operator = process.env.HOOKLARDER_WEB_OPERATOR_TOKEN;
const viewer = process.env.HOOKLARDER_WEB_VIEWER_TOKEN;
const clientAuthMethod = process.env.HOOKLARDER_OIDC_CLIENT_AUTH || 'client_secret_basic';
let auth: AuthGateway | undefined;
if ([issuer, clientId, clientSecret, sessionKey, operator, viewer].some(Boolean)) {
  if (!issuer || !clientId || !clientSecret || !sessionKey || !operator || !viewer ||
      (clientAuthMethod !== 'client_secret_basic' && clientAuthMethod !== 'client_secret_post')) {
    throw new Error('Incomplete OIDC configuration');
  }
  auth = new AuthGateway(createOidcProvider({
    issuer, clientId, clientSecret, publicOrigin, clientAuthMethod,
    scope: process.env.HOOKLARDER_OIDC_SCOPE || 'openid',
    roleClaim: process.env.HOOKLARDER_OIDC_ROLE_CLAIM || 'roles',
  }), new SessionCookies(readSessionKey(sessionKey)), new URL(publicOrigin).origin, { operator, viewer });
}

const server = createWebServer({
  directory: fileURLToPath(new URL('./client/', import.meta.url)),
  apiOrigin, publicOrigin, ...(auth ? { auth } : {}),
});
server.listen(parsePort(process.env.WEB_PORT, 3000), '0.0.0.0');
const shutdown = () => server.close();
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
