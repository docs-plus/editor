# Design review: the `/download` share image (brand design B7)

`download-og.png` is the image exactly as `downloadOgImage()` renders it
(1200 × 630, rendered with Bun through `next/og`), following §4.6:

- paper background `#fffbeb`;
- the mark at 120 px: today's `BrandMark`. B1's new mark replaces it with no
  change to this file;
- the lockup (§3.1): gap 60 px (0.5 × mark), "TinyDocy" in Inter SemiBold at
  82 px (cap height about 60 px, 0.5 × mark), "by docs.plus" in Inter Regular
  at 49 px (60 %) in the muted grey;
- the headline "Your documents, on your computer." in Inter Bold;
- "Mac · Windows · Linux · Free and open source" in the brand amber
  `#bb4d00`: 4.85 : 1 on the paper (the descriptor's grey is 7.45 : 1), above
  4.5 : 1 even before counting it as large text.

It isn't served yet. OB4's `/download` page wires it with a one-line
`app/download/opengraph-image.tsx`.
