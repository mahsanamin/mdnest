// resolveImgSrc — turn a markdown image href into the <img src> the Preview
// renders. A relative path resolves against the note's directory under
// /api/files/ and carries the session JWT as ?token=, because a browser
// <img> GET cannot set an Authorization header (the auth middleware accepts
// the query-param fallback for exactly this case — same mechanism the Live
// editor's proxyDomURL uses). Absolute http(s)/data:/rooted hrefs pass
// through untouched: the token must never ride along to a foreign host
// (same scoping rule as the Marp export asset inliner).
//
// Pure module (no React, no api.js import) so it is unit-testable standalone;
// Preview.jsx supplies the token from api.js getToken().
//
// Preview never puts the token in its HTML string: raw HTML in a note can
// make the parser read an image's markup as part of another attribute, one
// that points at another host. It marks its file images instead, and
// fileImagesFragment adds the token to them once the HTML is parsed.
//
// "Already absolute" is the SAME test the Live editor's proxyDomURL uses, and
// it must stay that way — the two renderers show the same note, so a src that
// resolves in one and not the other is a broken image in exactly one mode.
// The prefix form this replaced (`startsWith('http')`) treated any filename
// beginning with those letters as an absolute URL, so `![](http-flow.png)` —
// a perfectly ordinary uploaded screenshot — never got its /api/files/ prefix
// and rendered broken in Preview while working in Live. It also missed
// `blob:` and anything uppercased. Require the scheme's colon, and match
// case-insensitively.
const ABSOLUTE_SRC = /^(https?:|data:|blob:|\/)/i;

export function resolveImgSrc(href, baseDir, token) {
  const src = href || '';
  if (!src || ABSOLUTE_SRC.test(src)) return src;
  const resolved = baseDir + src;
  return token ? `${resolved}?token=${encodeURIComponent(token)}` : resolved;
}

// Raw HTML with a quote left open can carry the mark into an address on
// another host, so a note's author can learn it. Preview makes a new one
// whenever the note changes, so a learned mark is no use on a later raw <img>.
const MARK_ATTR = 'data-mdnest-file';

export function newFileMark() {
  return Math.random().toString(36).slice(2);
}

export function markFileImg(imgTag, mark) {
  return imgTag.replace('<img ', `<img ${MARK_ATTR}="${mark}" `);
}

// Parses sanitized HTML off the page, where nothing loads yet, and gives the
// token to the marked images that stay under this server's files API.
export function fileImagesFragment(html, token, mark) {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll(`img[${MARK_ATTR}]`).forEach((img) => {
    const mine = img.getAttribute(MARK_ATTR) === mark;
    img.removeAttribute(MARK_ATTR);
    if (!mine || !token) return;
    const src = img.getAttribute('src') || '';
    let url;
    try {
      url = new URL(src, window.location.href);
    } catch {
      return; // not an address: leave this image and go on with the others
    }
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/files/')) return;
    img.removeAttribute('srcset');
    img.setAttribute('src', `${src}?token=${encodeURIComponent(token)}`);
  });
  return template.content;
}
