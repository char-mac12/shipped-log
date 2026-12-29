# Shipped Log

An [Agent Wrangler](https://github.com/PortSwigger/agent-wrangler) extension that adds a **Shipped** tab to the board:

- **Standup**: yesterday and today, project by project (a project is a board task). It shows what merged, what opened, what's still open, which sessions worked on it and for how long, and, if [Usage Limit Manager](https://github.com/char-mac12/usage-limit-manager) is installed, how much of your 5-hour limit each project used. **Copy standup** puts it on the clipboard as Markdown. Each morning a notification says "Your standup is ready" and has a Copy button.
- **Shipped**: every merged PR, day by day, for the last 7 or 30 days, filterable by project, with lines changed and the session that opened it. With one project picked, **Copy release notes** copies that range's PRs grouped into Features, Fixes, Docs and so on.

The standup is built only from data. Nothing is sent to a model.

## Where the data comes from

- **Which session opened which PR, and when each session was working:** read from each Claude session's own transcript (`~/.claude/projects/…`, sub-agents included). Only real `gh pr create` invocations count. Files are read incrementally, so after the first pass a refresh costs almost nothing.
- **Every PR in those repos** (titles, states, merge times, lines changed): `gh pr list` through the GitHub CLI you're already signed in to. This includes PRs merged by hand or opened outside the board.
- Repos are picked up from the PRs your sessions opened and from each session's own repo. You can add more in the extension's settings ("Also watch these repos").

Data refreshes every 10 minutes, or when you press **Refresh**. State is kept in `<AW data dir>/shipped-log.json`.

If several board sessions share one working folder, their transcripts can't be told apart, so those sessions are left out of the session and hour counts. Their repo's PRs still show.

## Install

Settings → Extensions → **+ Add extension** → Git URL:

```
https://github.com/char-mac12/shipped-log
```

You need the GitHub CLI (`gh`) installed and signed in (`gh auth login`).

## Settings

| Setting | Default | |
|---|---|---|
| Standup notification time | `09:00` | When the morning notification appears, local time. |
| Also watch these repos | – | `owner/repo` names, comma-separated. |

## Development

```
npm test
```

Apache-2.0.
