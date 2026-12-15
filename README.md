# Reachable CAD – scan walkthroughs

Published with GitHub Pages: `https://reachablecad.github.io/rcad-walkthroughs/`

## Add a walkthrough
1. In **RCAD Walkthrough**, use **Web export** on the job. It writes a folder to `C:\RCAD\Exports`.
2. Rename the folder to a short web-friendly name, e.g. `job-1235`, and upload it to this repository's root.
3. Add an entry to `jobs.json`:
   ```json
   { "folder": "job-1235", "title": "1235 – Address", "date": "2026-12-20", "setups": 6, "crs": "" }
   ```
4. Commit. GitHub Pages updates in a minute or two.

## Embed in Google Sites
Insert → **Embed** → **By URL** → `https://reachablecad.github.io/rcad-walkthroughs/job-1234/`
(or Pages → **Full page embed**). Inside the embed, the ⛶ button opens the walkthrough in its own tab.

Note: this repository is public, so anyone can view and download its scan files.
