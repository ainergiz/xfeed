# xfeed

[![CI](https://github.com/ainergiz/xfeed/actions/workflows/ci.yml/badge.svg)](https://github.com/ainergiz/xfeed/actions/workflows/ci.yml)

Read X in your terminal with Vim-style navigation, inline photos, and a keyboard-controlled image viewer. Browse your timeline, threads, profiles, and bookmarks or open a public post without signing in.

## Try it in Rex

Use [Bun](https://bun.sh) 1.3.14 or later on macOS or Linux. From a checkout of this repo, run the following to open a two-photo post from NASA Earth.

```sh
bun install --frozen-lockfile
bun run start --preview https://x.com/NASAEarth/status/2130437266988269906
```

Press **i** or click a thumbnail to enlarge it. Use **←** and **→** to switch images, **a** to read the full image description, and **Esc** to return. Press **q** to quit.

`--preview` accepts public X post and profile URLs, including shared `x.com/i/status/…` links. It uses only the posts X includes on the public page. Some pages require a login. Preview mode skips browser detection and saved credentials.

To use the checkout from any directory, run `bun run build && bun link` once. Run `bun run build` after editing the source. To unregister the local command, run `bun unlink` from the checkout.

## Sign in and browse

Run `bun run start` from the checkout. For the published version, install with `bun install -g xfeed` and run `xfeed`.

On first launch, select a browser where you’re signed in to X or enter your session cookies manually. xfeed saves login information locally in `~/.config/xfeed/config.json`. Treat this file as private. Use `--reset-auth` to clear saved login information and choose again.

| Key | Action |
| --- | --- |
| `j` / `k` | Move between posts |
| `Enter` / `Esc` | Open a post or go back |
| `i` | View the selected post’s media |
| `1` / `2` | Switch between For You and Following |
| `Tab` / `Shift+Tab` | Cycle through timeline, bookmarks, and notifications |
| `g` | Open an X URL from a main screen |
| `l` / `b` | Like or bookmark a post |
| `r` | Refresh |
| `.` | Toggle the shortcut bar |

See the [keyboard reference](docs/keybindings.md) for gallery controls, profile photos, and bookmark notes.

## Images

[OpenTUI](https://opentui.com/docs/components/image/) detects the terminal's graphics support. [Rex](https://www.superlogical.com/rex/changelog) uses Kitty graphics. OpenTUI can also use Sixel or colored Unicode blocks. For a terminal that reports the wrong capabilities, try `OPENTUI_IMAGE_PROTOCOL=blocks bun run start`.

The feed loads small previews of visible attachments and shows up to four thumbnails per post. Sensitive media stays hidden until you open it. The viewer can browse all attachments. Video and GIF previews show a still frame. Press **o** in the viewer to play them externally or open a photo in Quick Look on macOS or the default browser on Linux.

Press **d** in the viewer to save the current photo or the highest-quality available MP4 to `~/Downloads/xfeed/`. Existing files are preserved. In a signed-in post detail view, **d** saves all attachments on the post.

To load images only when you ask for them, launch with `--no-images` or set the following in `~/.config/xfeed/preferences.toml`.

```toml
[media]
inline = false
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and tests. The [X response guide](docs/api-response-structure.md) describes the local client, post parser, and media handling.

xfeed is independent of X Corp. It uses undocumented interfaces that can change without notice. Using them may put your account at risk.

## Credits and license

Built with [OpenTUI](https://github.com/anomalyco/opentui) and Bun. The local X client draws on Peter Steinberger's Bird. The CLI bundles the repo’s copy of sweet-cookie. No Bird installation or checkout is required.

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES)
