import { PublicPage } from '@integrata/ui';

/** No session (never signed in, signed out, or the link was old or used). */
export function SignedOut() {
  const link = new URLSearchParams(window.location.search).get('reason') === 'link';
  return (
    <PublicPage brand="Integrata Ledger" title={link ? 'That link has expired' : 'You are signed out'}
      sub={link ? 'Links from SmartAppt Gold work once, within two minutes.' : undefined}
      foot={<span>Integratatech.ai Pvt Ltd · <a href="/api/health">Service status</a> · <a href="/api/v1/openapi.json">API</a></span>}>
      <p>Open Integrata Ledger from SmartAppt Gold: <strong>Accounting</strong>, then <strong>Open in Integrata Ledger</strong>.
        Ledger's own sign-in with your Integrata account is coming next.</p>
    </PublicPage>
  );
}
