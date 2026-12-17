# Website

The home page and the docs of Sakuya (called pi-ml-research until recently), as static HTML. `build.py` turns `content/*.md` (the docs, in the order of `NAV`) and the templates in the script into `_site/`; `assets/` holds the styles, the script, the logo and the screenshots.

```bash
uv run --with markdown python website/build.py
python3 -m http.server 8000 -d website/_site      # http://localhost:8000
```

- **Edit a page:** change its file in `content/`. The first `# Title` line is replaced by the page title from `NAV` in `build.py`, which also sets the sidebar. A line `{{download}}` becomes the download buttons.
- **Download button:** it links to the releases page, and `assets/site.js` points it at the `.dmg`, `.exe` and `.AppImage` of the latest stable release through the GitHub API.
- **Screenshots:** `assets/shot-light.jpg` and `shot-dark.jpg`, from the app with demo data. The logo is `ui/src/renderer/public/icon-256.png`.
- **Publishing:** `.github/workflows/pages.yml` builds on pull requests and publishes a push to `dev` to GitHub Pages. Links are all relative, so the site works under `/<repo>/`.
