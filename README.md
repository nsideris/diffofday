# Diff of the Day

What changed in AI today, for engineers who build with it.

Read it at [diffofday.com](https://diffofday.com), follow the [RSS feed](https://diffofday.com/feed.xml), or connect the MCP server at `https://diffofday.com/mcp`.

## How it works

- A Next.js app on Vercel. Editions live in Neon (Postgres); the repository holds code only.
- `npm run publish-edition -- <edition.json>` checks an edition with the guard and the spec check, then writes it to Neon.
- Routes: the page and `/editions/<date>`, `/feed.xml`, `/api/editions/latest`, `/api/editions/<date>`, `/api/search?q=`, `/api/episodes`, `/ideas/<date>/<n>/spec.md`, `/playbook/<date>/<n>/spec.md`, `/podcasts.opml` and `/mcp`.
- `scripts/guard.ts` stops a commit, a push or a publish that contains private words or secrets.

Summaries are written in our own words and link to the original source.

## Licence

MIT. See [LICENSE](LICENSE). The code is open; edition content (summaries, ideas, specs) stays © Nikos Sideris.

## Dashboard (local)

The dashboard runs on the editor's computer only. It shows an edition draft before it is public.

1. Run `npm run admin`.
2. Open http://127.0.0.1:4777/.
3. Reorder, edit or remove the top stories. Remove other items if necessary.
4. Select **Save draft** to write the edition file.
5. Select **Publish**, then confirm. The dashboard runs the guard, then publishes the edition.

- The dashboard reads the edition files in `../diffofday-editions`. Set `DIFFOFDAY_EDITIONS` to use a different folder.
- The dashboard reads the database settings from `~/.config/diffofday/neon.env`.
- If the guard blocks an edition, the dashboard publishes nothing and shows the reason.
- An edition can have a maximum of 7 top stories.
