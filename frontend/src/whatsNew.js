// The link from the release notes dialog to the website's What's New page,
// which shows each release with screenshots and how to turn a feature on.
//
// The running version goes in the part of the address after "#". Browsers do
// not send that part to the site, so mdnest.dev never learns which version an
// install runs; the page reads it in the browser to mark what is new.

const WHATS_NEW = 'https://mdnest.dev/whats-new';
const UPSTREAM = /^https:\/\/github\.com\/mahsanamin\/mdnest\//i;
const VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/;

// whatsNewUrl returns the page's address for this install, or '' when the
// page does not describe the release on offer: an install that checks a fork
// for updates (UPDATE_CHECK_REPO) gets that fork's releases, which the page
// knows nothing about.
export function whatsNewUrl(release, runningVersion) {
  if (!release || !UPSTREAM.test(release.url || '')) return '';
  return whatsNewPageUrl(runningVersion);
}

// whatsNewPageUrl is the same page for the Features screen, which links to it
// on every version, with or without a newer release on offer.
export function whatsNewPageUrl(runningVersion) {
  const m = VERSION.exec(String(runningVersion || '').trim());
  return m ? `${WHATS_NEW}#from=${m[1]}` : WHATS_NEW;
}
