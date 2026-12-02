import { describe, it, expect } from 'vitest';
import { buildGoogleAuthUrl, parseGoogleAuthRedirect } from '../firebase/api.js';
import { GOOGLE_WEB_CLIENT_ID } from '../firebase/config.js';

const REDIRECT = 'https://bclmnbflflgjhhhflcafdchjdmkdimmm.chromiumapp.org/';

describe('login com escolha de conta', () => {
  it('pede a tela "Escolha uma conta" com o cliente Web', () => {
    const url = new URL(buildGoogleAuthUrl({ clientId: GOOGLE_WEB_CLIENT_ID, redirectUri: REDIRECT, state: 's1' }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(GOOGLE_WEB_CLIENT_ID).toMatch(/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
  });

  it('lê o access_token do retorno', () => {
    expect(parseGoogleAuthRedirect(`${REDIRECT}#access_token=ya29.abc&state=s1&token_type=Bearer`, 's1')).toBe('ya29.abc');
  });

  it('recusa state trocado e erro do Google', () => {
    expect(() => parseGoogleAuthRedirect(`${REDIRECT}#access_token=x&state=outro`, 's1')).toThrow(/state/);
    expect(() => parseGoogleAuthRedirect(`${REDIRECT}#error=access_denied&state=s1`, 's1')).toThrow(/access_denied/);
  });
});
