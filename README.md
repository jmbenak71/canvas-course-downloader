# Canvas Course Downloader

A bookmarklet for Canvas LMS. One click inside a course saves its **published module content** into a single ZIP, organized by module, with Canvas Pages converted to PDF.

**Install page:** https://jmbenak71.github.io/canvas-course-downloader/

## What it downloads

```
<Course code> - <Course name>/
├─ 01 - Start Here/
│   ├─ 01 - Syllabus.pdf        (file)
│   └─ 02 - Welcome.pdf         (page → PDF)
├─ 02 - Week 1/ …
├─ Module Links.html            (external URLs, LTI tools, embedded media)
└─ _Download Report.txt         (skipped / failed items)
```

- **Only content in published modules.** Files and Pages are included only when they are published *and* placed in a published module item. Nothing outside the Modules is downloaded.
- **Never downloads the "LMC Student Resources" module,** whatever year is on the end of its name (for example `LMC Student Resources 25-26`).
- **Left out by design:** Quizzes, Discussions, and Assignments.
- **Pages → PDF** with selectable text and embedded images. If a page can't be converted, it's saved as HTML and listed in the report.
- **Size check before starting:** shows the total size and largest files, and lets you skip files above a size limit.
- External links, LTI tools, and embedded videos can't be downloaded, so they're listed in `Module Links.html`.

## Install

1. Open the [install page](https://jmbenak71.github.io/canvas-course-downloader/) and drag **Course Downloader** to your bookmarks bar.
2. Or create a bookmark by hand and paste the contents of [`bookmarklet.txt`](bookmarklet.txt) into its URL field.

## Use

1. Open any page in a Canvas course where you're the teacher.
2. Click **Course Downloader**. A panel opens in the lower right.
3. Review the size summary, optionally set a size limit, and click **Start download**.

## Requirements

The bookmarklet loads three libraries from `cdn.jsdelivr.net` at run time:

| Library | Version | Used for |
|---|---|---|
| JSZip | 3.10.1 | Building the ZIP (required) |
| pdfmake | 0.2.23 | Building PDFs |
| html-to-pdfmake | 3.0.0 | Converting page HTML for pdfmake |

If your Canvas instance's Content Security Policy blocks that host, the panel says so and stops. A Canvas admin can allow it under **Admin → Settings → Security**. If only the PDF libraries are blocked, pages are saved as HTML.

Very large courses (over about 1.5 GB) can exhaust browser memory; use the size limit for those.

## Files

| File | Purpose |
|---|---|
| `src/Canvas_Course_Downloader.js` | Readable, commented source |
| `bookmarklet.txt` | Minified, URL-encoded `javascript:` bookmarklet |
| `index.html` | Install page (served by GitHub Pages) |

## Rebuilding the bookmarklet

```bash
npx terser src/Canvas_Course_Downloader.js -c -m --comments false -o min.js
python3 -c "import urllib.parse;print('javascript:'+urllib.parse.quote(open('min.js').read().strip(),safe=\"()=;,!*'~/:._-\"))" > bookmarklet.txt
```

Then replace the bookmarklet in `index.html` (the link's `href` and the copy button's string).
