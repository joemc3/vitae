// Stands in for Google Fonts while a test builds a site (NEXT_FONT_GOOGLE_MOCKED_RESPONSES),
// so that the build needs no network. Every stylesheet asked for gets one face of its own;
// under its own family's name; next/font turns the `src` address into a small file that the site then has to load.
module.exports = new Proxy(
  {},
  {
    get: (_, url) =>
      [
        '/* latin */',
        '@font-face {',
        `  font-family: '${new URL(String(url)).searchParams.get('family').split(':')[0]}';`,
        '  font-style: normal;',
        '  font-weight: 400;',
        `  src: url(https://fonts.invalid/${encodeURIComponent(String(url))}.woff2) format('woff2');`,
        '}',
      ].join('\n'),
  }
);
