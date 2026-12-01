# Inter for the social images

`inter-400.woff`, `inter-600.woff` and `inter-700.woff` are Inter (OFL 1.1,
`LICENSE.inter`) from Google Fonts' CSS API, subset to printable ASCII plus
`· ’ ‘ “ ” – — …` (`&text=`), about 19 KB each. Satori (`next/og`) can't use
`next/font`, so the OG images load these files so the wordmark matches the
site (brand design §3.1). They are used on the server only and never sent to
browsers.

To refresh or widen the subset (for example if the copy gains a character
outside it, which Satori would draw in its fallback font):

```sh
curl -s -A "Mozilla/5.0 (Windows NT 6.1) AppleWebKit/534.30 (KHTML, like Gecko) Safari/534.30" \
  "https://fonts.googleapis.com/css2?family=Inter:wght@600&text=<url-encoded characters>"
# then download the font URL it names into inter-600.woff (same for 400, 700)
```
