# Disclaimer: This project vibecoded with AI

## AMQ Better Song/Artist

Adds separate Song and Artist answer fields to [Anime Music Quiz](https://animemusicquiz.com/) alongside the normal anime field.

## Install

1. Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/).
2. Open [amqBetterSongArtist.user.js](https://github.com/ItzameRL/amq-scripts/raw/main/amqBetterSongArtist.user.js) and confirm installation.

## How it works

- Press `Alt+T` or type `/sa` to toggle the script on or off (starts off by default).
- Enter a song title and one or more artists in the added fields. Suggestions load from AnisongDB and cache for 24 hours.
- Click `×` on a submitted song or artist chip to remove it before answers lock.
- Answers are sent through AMQ chat with an `sa-` prefix (filtered from normal chat) and synced with other players using the script.
- On answer reveal, guesses are graded, shown on each player's avatar, and tracked in a separate S/A standings card.
- In Team mode, early guesses can be shared in team chat, and `/sa points` with `/sa sync` let mid-round joiners catch up on scores.

Normal AMQ quiz fields are left untouched. Submissions are limited by AMQ's 150-character chat cap (145 payload characters after the 5-character `sa-` header, including `||` delimiters between multiple artists).

## Validation examples

Strict mode (`/sa mode 0`) requires exact case, punctuation, and spacing. Lax mode (`/sa mode 1`, default) ignores case, Latin diacritics, whitespace, and special characters.

| AMQ answer | Submission | Strict | Lax | Notes |
| --- | --- | --- | --- | --- |
| `Unravel` | `Unravel` | Yes | Yes | Exact match |
| `Unravel` | `unravel` | No | Yes | Case ignored |
| `Unravel` | `Unravel TV Size` | No | No | Extra text |
| `Re:Re` | `re re` | No | Yes | Case and punctuation ignored |
| `Love & Peace` | `LovePeace` | No | Yes | Punctuation and whitespace ignored |
| `ClariS feat. LiSA` | `ClariS` + `LiSA` | Yes | Yes | Split into matching parts |
| `ClariS feat. LiSA` | `ClariS` | No | No | Missing required artist |
| `ClariS feat. LiSA` | `ClariS` + `LiSA` + `Aimer` | No | No | Extra artist not allowed |
| `Sumire Uesaka` | `Uesaka Sumire` | No | Yes | Two-word artist names may be swapped |

### Artist splitting

Multiple artist submissions must match AMQ's required artists **1-to-1** (no missing, duplicate, or extra entries). For example, if AMQ lists `Artist A feat. Artist B with Artist C, Artist D & Artist E`, all of these work:

1. **Comma-separated (single entry):** `Artist A, Artist B, Artist C, Artist D, Artist E`
2. **Full string (single entry):** `Artist A feat. Artist B with Artist C, Artist D & Artist E`
3. **Separate entries:** `Artist A`, `Artist B`, `Artist C`, `Artist D`, and `Artist E`

Artist strings split on `,`, `:`, `・`, `×` (with optional spaces), and spaced `feat.`, `featuring`, `ft.`, `&`, `and`, `with`, `meets`, and `x`. Because splitting runs on both the AMQ answer and each submitted entry, separators inside a band or duo name (such as spaced `&`) also split.

## Commands

| Command | Action |
| --- | --- |
| `/sa` or `Alt+T` | Toggle S/A mode on/off |
| `/sa dd` | Toggle autocomplete dropdowns |
| `/sa mode 0` | Set Strict mode (exact case and special characters) |
| `/sa mode 1` | Set Lax mode (ignore case, diacritics, and special characters) |
| `/sa team` | Toggle early live guesses in team chat |
| `/sa local` | Toggle local-only mode (do not send `sa-` chat messages) |
| `/sa points` | Broadcast tracked S/A points for mid-round joiners |
| `/sa sync [player]` | Apply a received points snapshot |
| `/sa log [all]` | Show your last 5 S/A answers privately (or all rounds with `all`) |
| `/sa refresh` | Refresh the AnisongDB autocomplete cache |
| `/sa status` | Show version, active settings, and cache counts |
| `/sa help` | Show all commands |