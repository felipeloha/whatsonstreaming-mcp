# Answer format

Recommendations from the `streaming` tools use this table unless the user asks for other columns:

| Name | Format | Genre | Started | Latest release | Added | IMDb (votes) | Age | Where |

- Name: Markdown link to `imdb_url` (fallback `tmdb_url`).
- Format: Movie / Series; new series "New", new season "S5"; append the language when not English ("S5, German").
- Genre: `genres`, up to 3, shortened (Action & Adventure → Action, Sci-Fi & Fantasy → Sci-Fi, War & Politics → War).
- Started: series `dates.first_air`; movies `dates.first_release`. Never a season start.
- Latest release: series `dates.latest_season.air_date`; movies `dates.digital` (first streaming release).
- Added: from `dates.added_to_service`, as date + service + region ("2026-12-20 Prime Video DE"). "–" when not newly added. The date is the snapshot that first saw the title, so it is approximate when snapshots are far apart: say so.
- Dates as YYYY-MM, Added as YYYY-MM-DD.
- IMDb (votes): `ratings.imdb` (`ratings.imdb_votes` as 12k / 1.2M).
- Age: `age_rating` without prefix ("16", "TV-MA").
- Where: services per region; bold the home region (DE).

Every table keeps all columns, including split or summary tables. Drop a column only when the user asks.

Long results: show the most relevant rows in chat and write the full table to `data/<topic>-<date>.md` (gitignored).

Details on tools, seen list and costs: `.claude/skills/new-releases/SKILL.md`.
