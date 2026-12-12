# Reading X responses

The X client lives in [src/api](../src/api). It builds on the MIT-licensed Bird client and runs independently of the archived project. See [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES).

## Entry points

- [client.ts](../src/api/client.ts) requests signed-in data. The home, bookmark and profile tabs share the request, retry and post-mapping code.
- [public-page.ts](../src/api/public-page.ts) reads the initial data embedded in public X pages for `--preview`. It reconstructs the URL from a validated handle and optional numeric post ID. It only decodes JSON strings. It never runs the page scripts or supplies session cookies.
- [page.ts](../src/api/page.ts) decodes the initial Relay results. A shared post link may redirect once to the same post on x.com. The page reader accepts at most 4 MiB of HTML.
- [timeline.ts](../src/api/timeline.ts) reads single entries, replacement entries, and conversation modules. It preserves grouping for nested reply previews. A repeated bottom cursor ends pagination.
- [posts.ts](../src/api/posts.ts) maps both response formats to the same [TweetData](../src/api/types.ts). Unknown or unavailable posts are skipped. The original post owns the text, media, and action target of a repost. The reposting account is in `repostedBy`.

## Field mapping

| Value | Current X web responses | Older responses |
| --- | --- | --- |
| Timeline item | `content.content.tweet_results.result` | `content.itemContent.tweet_results.result` |
| Focal post | `tweet_result_by_rest_id.result` | `tweetResult.result` or conversation entries |
| Body | `details.full_text` | `legacy.full_text` |
| Date | `details.created_at_ms` | `legacy.created_at` |
| Counts | `counts` | `legacy` |
| Author | `core.user_results.result.core` | `core.user_results.result.legacy` |
| Parent | `reply_to_results.rest_id` | `legacy.in_reply_to_status_id_str` |
| Links and mentions | `url_entities`, `mention_entities` | `legacy.entities` |
| Photos and video posters | `media_entities2` | `legacy.extended_entities.media`, then `legacy.entities.media` |
| Profile images | `avatar.image_url`, `banner.image_url` | `legacy.profile_image_url_https`, `legacy.profile_banner_url` |

Article and long-post bodies take precedence over the short text. Visibility wrappers can place the post under `result.tweet`. A quoted post follows the same mapping, up to the configured quote depth. The default depth is one.

## Images

[media.ts](../src/api/media.ts) preserves dimensions, author descriptions, sensitivity flags, and the available MP4 variants. An article cover can supply a preview when a post has no attachments. [images.ts](../src/lib/images.ts) builds image CDN requests, rejects redirects, and limits each preview to 8 MiB and 16 million pixels. The renderer receives encoded bytes. This keeps arbitrary file paths from a response out of OpenTUI's image loader.

## Query identifiers

X rotates operation IDs. [runtime-query-ids.ts](../src/api/runtime-query-ids.ts) checks the public entry modules and their direct static imports for known operation names. It recognizes legacy export objects and Relay descriptors. A partial update keeps existing IDs. The cache is stored at `~/.config/xfeed/query-ids-cache.json` and can be relocated using `XFEED_QUERY_IDS_CACHE`. Signed-out pages may omit account-only operations. Bundled IDs remain available in [query-ids.ts](../src/api/query-ids.ts) and [query-ids.json](../src/api/query-ids.json).

If every known ID for a read returns HTTP 404, the signed-in client can use the initial data from the corresponding X page. It distinguishes For You and Following by operation name. A first page never replaces a requested cursor page. IDs obtained from a signed-in page stay in memory for that client. Access denials and rate limits stop the request.

## Testing changes

Add a minimal fixture to [posts.test.ts](../src/api/posts.test.ts), [page.test.ts](../src/api/page.test.ts) or [client.test.ts](../src/api/client.test.ts). Use invented account and post data. Keep session cookies, raw account responses, and full web bundles out of the repo. Run `bun run test` for the isolated API, UI, and authentication suites.
