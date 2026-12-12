/**
 * X GraphQL API client for xfeed
 * Adapted from bird reference implementation
 */

import { randomBytes, randomUUID } from "node:crypto";
import { ClientTransaction, handleXMigration } from "x-client-transaction-id";

import type {
  ActionResult,
  ApiError,
  ApiErrorType,
  BookmarkFolder,
  BookmarkFolderMutationResult,
  CreateTweetResponse,
  CurrentUserResult,
  GetTweetResult,
  GraphqlTweetResult,
  NotificationData,
  NotificationIcon,
  NotificationInstruction,
  NotificationsResult,
  OperationName,
  SearchResult,
  TimelineResult,
  TimelineResultV2,
  TweetData,
  TweetResult,
  XClientOptions,
  UploadMediaResult,
  UserData,
} from "./types";

import { extractMedia } from "./media";
import { PageError, pageResults, readPage, type Page } from "./page";
import {
  firstText,
  extractArticleText,
  mapTweetResult,
  parseTweetsFromInstructions,
} from "./posts";
import { mapProfile, type ProfileResponse } from "./profile";
import {
  ALTERNATE_QUERY_IDS,
  QUERY_IDS,
  runtimeQueryIds,
  TARGET_QUERY_ID_OPERATIONS,
} from "./query-ids";
import {
  bottomCursor,
  findTweet,
  tweetGroups,
  unwrapTweet,
  timelineInstructions,
  type TimelineData,
  type TimelineOperation,
  type TimelineInstruction,
} from "./timeline";

const X_API_BASE = "https://x.com/i/api/graphql";
const X_GRAPHQL_POST_URL = "https://x.com/i/api/graphql";
const X_UPLOAD_URL = "https://upload.twitter.com/i/media/upload.json";
const X_MEDIA_METADATA_URL =
  "https://x.com/i/api/1.1/media/metadata/create.json";
const X_STATUS_UPDATE_URL = "https://x.com/i/api/1.1/statuses/update.json";

// User action REST v1.1 endpoints
const X_FRIENDSHIPS_CREATE_URL =
  "https://x.com/i/api/1.1/friendships/create.json";
const X_FRIENDSHIPS_DESTROY_URL =
  "https://x.com/i/api/1.1/friendships/destroy.json";
const X_MUTES_CREATE_URL = "https://x.com/i/api/1.1/mutes/users/create.json";
const X_MUTES_DESTROY_URL = "https://x.com/i/api/1.1/mutes/users/destroy.json";
const SETTINGS_SCREEN_NAME_REGEX = /"screen_name":"([^"]+)"/;
const SETTINGS_USER_ID_REGEX = /"user_id"\s*:\s*"(\d+)"/;
const SETTINGS_NAME_REGEX = /"name":"([^"\\]*(?:\\.[^"\\]*)*)"/;

interface TweetDetailData {
  tweetResult?: { result?: GraphqlTweetResult };
  tweet_result_by_rest_id?: { result?: GraphqlTweetResult };
  threaded_conversation_with_injections_v2?: {
    instructions?: TimelineInstruction[];
  };
}

export class XClient {
  private authToken: string;
  private ct0: string;
  private cookieHeader: string;
  private userAgent: string;
  private timeoutMs?: number;
  private quoteDepth: number;
  private clientUuid: string;
  private clientDeviceId: string;
  private clientUserId?: string;
  private clientTransaction?: ClientTransaction;
  private transactionInitPromise?: Promise<void>;
  private onSessionExpired?: () => void;
  private sessionExpiredFired = false;
  private readonly pageQueryIds = new Map<OperationName, string>();

  constructor(options: XClientOptions) {
    if (!options.cookies.authToken || !options.cookies.ct0) {
      throw new Error("Both authToken and ct0 cookies are required");
    }
    this.authToken = options.cookies.authToken;
    this.ct0 = options.cookies.ct0;
    this.cookieHeader =
      options.cookies.cookieHeader ||
      `auth_token=${this.authToken}; ct0=${this.ct0}`;
    this.userAgent =
      options.userAgent ||
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.quoteDepth = this.normalizeQuoteDepth(options.quoteDepth);
    this.clientUuid = randomUUID();
    this.clientDeviceId = randomUUID();
    this.onSessionExpired = options.onSessionExpired;
  }

  /**
   * Notify that session has expired. Only fires once.
   */
  private notifySessionExpired(): void {
    if (this.sessionExpiredFired || !this.onSessionExpired) {
      return;
    }
    this.sessionExpiredFired = true;
    this.onSessionExpired();
  }

  /**
   * Set the session expired callback.
   * Useful for setting up the callback after the client is created.
   */
  setOnSessionExpired(callback: () => void): void {
    this.onSessionExpired = callback;
  }

  /**
   * Get the auth cookies used by this client.
   * Useful for persisting tokens to avoid repeated keychain prompts.
   */
  getCookies(): { authToken: string; ct0: string } {
    return { authToken: this.authToken, ct0: this.ct0 };
  }

  private normalizeQuoteDepth(value?: number): number {
    if (value === undefined || value === null) {
      return 1; // Default to 1 level of quoted tweets
    }
    if (!Number.isFinite(value)) {
      return 1;
    }
    return Math.max(0, Math.floor(value));
  }

  private async getQueryId(operationName: OperationName): Promise<string> {
    const cached =
      this.pageQueryIds.get(operationName) ??
      (await runtimeQueryIds.getQueryId(operationName));
    return cached ?? QUERY_IDS[operationName];
  }

  /** Only after all known read IDs return 404, try X's own first page.
   * Session pages and their operation IDs stay in memory, per client. */
  private async readFallbackPage(page: Page) {
    try {
      const html = await readPage(page, {
        cookie: this.cookieHeader,
        userAgent: this.userAgent,
      });
      const results = [...pageResults(html)];
      for (const { operation, queryId } of results) {
        if (
          queryId &&
          (operation === "HomeTimeline" ||
            operation === "HomeLatestTimeline" ||
            operation === "Bookmarks" ||
            operation === "TweetDetail" ||
            operation === "UserByScreenName")
        ) {
          this.pageQueryIds.set(operation, queryId);
        }
      }
      return { results };
    } catch (error) {
      if (
        error instanceof PageError &&
        [401, 403, 429].includes(error.status)
      ) {
        return { results: [], error: error.message };
      }
      return { results: [] };
    }
  }

  private async refreshQueryIds(): Promise<void> {
    if (process.env.NODE_ENV === "test") {
      return;
    }
    try {
      await runtimeQueryIds.refresh(TARGET_QUERY_ID_OPERATIONS, {
        force: true,
      });
    } catch {
      // ignore refresh failures; callers will fall back to baked-in IDs
    }
  }

  private async getTweetDetailQueryIds(): Promise<string[]> {
    const primary = await this.getQueryId("TweetDetail");
    return Array.from(
      new Set([primary, "97JF30KziU00483E_8elBA", "aFvUsJm2c-oDkJV75blV6g"])
    );
  }

  private async getSearchTimelineQueryIds(): Promise<string[]> {
    const primary = await this.getQueryId("SearchTimeline");
    return Array.from(
      new Set([
        primary,
        "M1jEez78PEfVfbQLvlWMvQ",
        "5h0kNbk3ii97rmfY6CdgAA",
        "Tp1sewRU1AsZpBWhqCZicQ",
      ])
    );
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit
  ): Promise<Response> {
    if (!this.timeoutMs || this.timeoutMs <= 0) {
      return fetch(url, init);
    }

    // Keep the deadline active while response.json()/text() reads the body.
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout;
    return fetch(url, { ...init, signal });
  }

  private getHeaders(): Record<string, string> {
    return this.getJsonHeaders();
  }

  /**
   * Ensure ClientTransaction is initialized for generating valid transaction IDs.
   * Uses lazy initialization - only fetches homepage when first needed.
   */
  private async ensureClientTransaction(): Promise<void> {
    if (this.clientTransaction) return;

    if (!this.transactionInitPromise) {
      this.transactionInitPromise = (async () => {
        try {
          const document = await handleXMigration();
          this.clientTransaction = await ClientTransaction.create(document);
        } catch (error) {
          // Log error but don't fail - we'll fall back to random transaction IDs
          console.error(
            "[xfeed] Failed to initialize ClientTransaction:",
            error
          );
        }
      })();
    }

    await this.transactionInitPromise;
  }

  /**
   * Generate a transaction ID for a specific API request.
   * Uses ClientTransaction when available, falls back to random hex.
   */
  private async generateTransactionId(
    method: string,
    path: string
  ): Promise<string> {
    await this.ensureClientTransaction();

    if (this.clientTransaction) {
      try {
        return await this.clientTransaction.generateTransactionId(method, path);
      } catch (error) {
        // Fall back to random on error
        console.error("[xfeed] Failed to generate transaction ID:", error);
      }
    }

    // Fallback to random hex
    return randomBytes(16).toString("hex");
  }

  /**
   * Legacy sync method for backwards compatibility.
   * Used by getBaseHeaders for requests that don't need the special transaction ID.
   */
  private createRandomTransactionId(): string {
    return randomBytes(16).toString("hex");
  }

  private getBaseHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "*/*",
      "accept-language": "en-US,en;q=0.9",
      authorization:
        "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA",
      "x-csrf-token": this.ct0,
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": "en",
      "x-client-uuid": this.clientUuid,
      "x-twitter-client-deviceid": this.clientDeviceId,
      "x-client-transaction-id": this.createRandomTransactionId(),
      cookie: this.cookieHeader,
      "user-agent": this.userAgent,
      origin: "https://x.com",
      referer: "https://x.com/",
    };

    if (this.clientUserId) {
      headers["x-twitter-client-user-id"] = this.clientUserId;
    }

    return headers;
  }

  private getJsonHeaders(): Record<string, string> {
    return {
      ...this.getBaseHeaders(),
      "content-type": "application/json",
    };
  }

  private getUploadHeaders(): Record<string, string> {
    return this.getBaseHeaders();
  }

  private mediaCategoryForMime(mimeType: string): string | null {
    if (mimeType.startsWith("image/")) {
      if (mimeType === "image/gif") {
        return "tweet_gif";
      }
      return "tweet_image";
    }
    if (mimeType.startsWith("video/")) {
      return "tweet_video";
    }
    return null;
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Parse HTTP response into a typed ApiError
   */
  private parseApiError(
    status: number,
    body: string,
    headers?: Headers
  ): ApiError {
    const errorType = this.classifyHttpError(status, body);
    const message = this.getErrorMessage(errorType, status, body);

    // Notify session expired
    if (errorType === "auth_expired") {
      this.notifySessionExpired();
    }

    const error: ApiError = {
      type: errorType,
      message,
      statusCode: status,
    };

    // Extract rate limit info from headers or body
    if (errorType === "rate_limit" && headers) {
      const resetHeader = headers.get("x-rate-limit-reset");
      const retryAfterHeader = headers.get("retry-after");

      if (resetHeader) {
        error.rateLimitReset = Number.parseInt(resetHeader, 10);
      }
      if (retryAfterHeader) {
        error.retryAfter = Number.parseInt(retryAfterHeader, 10);
      }

      // If no headers, estimate 15 minutes (X's typical window)
      if (!error.retryAfter && !error.rateLimitReset) {
        error.retryAfter = 900; // 15 minutes
      }
    }

    return error;
  }

  /**
   * Classify an HTTP error by status code and body content
   */
  private classifyHttpError(status: number, body: string): ApiErrorType {
    // Rate limiting
    if (status === 429) {
      return "rate_limit";
    }

    // Auth errors
    if (status === 401 || status === 403) {
      return "auth_expired";
    }

    // Not found
    if (status === 404) {
      return "not_found";
    }

    // Service unavailable
    if (status === 503 || status === 502 || status === 500) {
      return "unavailable";
    }

    // Check body for specific error patterns
    const lowerBody = body.toLowerCase();
    if (
      lowerBody.includes("rate limit") ||
      lowerBody.includes("too many requests")
    ) {
      return "rate_limit";
    }
    if (
      lowerBody.includes("unauthorized") ||
      lowerBody.includes("forbidden") ||
      lowerBody.includes("bad authentication")
    ) {
      return "auth_expired";
    }

    return "unknown";
  }

  /**
   * Get user-friendly error message based on error type
   */
  private getErrorMessage(
    errorType: ApiErrorType,
    status: number,
    body: string
  ): string {
    switch (errorType) {
      case "rate_limit":
        return "Rate limited by X. Please wait before trying again.";
      case "auth_expired":
        return "Session expired. Please log into x.com and restart xfeed.";
      case "network_error":
        return "Network error. Check your connection and try again.";
      case "not_found":
        return "Content not found or has been deleted.";
      case "unavailable":
        return "X is temporarily unavailable. Please try again later.";
      default:
        // Include some detail for unknown errors
        return `Request failed (${status}): ${body.slice(0, 100)}`;
    }
  }

  /**
   * Parse a network/fetch error into ApiError
   */
  private parseNetworkError(error: unknown): ApiError {
    const message = error instanceof Error ? error.message : String(error);
    const lowerMessage = message.toLowerCase();

    // Check for timeout
    if (lowerMessage.includes("abort") || lowerMessage.includes("timeout")) {
      return {
        type: "network_error",
        message: "Request timed out. Please try again.",
      };
    }

    // Check for network errors
    if (
      lowerMessage.includes("network") ||
      lowerMessage.includes("enotfound") ||
      lowerMessage.includes("econnrefused") ||
      lowerMessage.includes("econnreset") ||
      lowerMessage.includes("etimedout") ||
      lowerMessage.includes("fetch failed") ||
      lowerMessage.includes("socket")
    ) {
      return {
        type: "network_error",
        message: "Network error. Check your connection and try again.",
      };
    }

    return {
      type: "unknown",
      message: `Request failed: ${message}`,
    };
  }

  async uploadMedia(input: {
    data: Uint8Array;
    mimeType: string;
    alt?: string;
  }): Promise<UploadMediaResult> {
    const category = this.mediaCategoryForMime(input.mimeType);
    if (!category) {
      return {
        success: false,
        error: `Unsupported media type: ${input.mimeType}`,
      };
    }

    try {
      const initParams = new URLSearchParams({
        command: "INIT",
        total_bytes: String(input.data.byteLength),
        media_type: input.mimeType,
        media_category: category,
      });

      const initResp = await this.fetchWithTimeout(X_UPLOAD_URL, {
        method: "POST",
        headers: this.getUploadHeaders(),
        body: initParams,
      });

      if (!initResp.ok) {
        const text = await initResp.text();
        return {
          success: false,
          error: `HTTP ${initResp.status}: ${text.slice(0, 200)}`,
        };
      }

      const initBody = (await initResp.json()) as {
        media_id_string?: string;
        media_id?: string | number;
      };
      const mediaId =
        typeof initBody.media_id_string === "string"
          ? initBody.media_id_string
          : initBody.media_id !== undefined
            ? String(initBody.media_id)
            : undefined;
      if (!mediaId) {
        return {
          success: false,
          error: "Media upload INIT did not return media_id",
        };
      }

      const chunkSize = 5 * 1024 * 1024;
      let segmentIndex = 0;
      for (
        let offset = 0;
        offset < input.data.byteLength;
        offset += chunkSize
      ) {
        const chunk = input.data.slice(
          offset,
          Math.min(input.data.byteLength, offset + chunkSize)
        );
        const form = new FormData();
        form.set("command", "APPEND");
        form.set("media_id", mediaId);
        form.set("segment_index", String(segmentIndex));
        form.set("media", new Blob([chunk], { type: input.mimeType }), "media");

        const appendResp = await this.fetchWithTimeout(X_UPLOAD_URL, {
          method: "POST",
          headers: this.getUploadHeaders(),
          body: form,
        });

        if (!appendResp.ok) {
          const text = await appendResp.text();
          return {
            success: false,
            error: `HTTP ${appendResp.status}: ${text.slice(0, 200)}`,
          };
        }
        segmentIndex += 1;
      }

      const finalizeParams = new URLSearchParams({
        command: "FINALIZE",
        media_id: mediaId,
      });
      const finalizeResp = await this.fetchWithTimeout(X_UPLOAD_URL, {
        method: "POST",
        headers: this.getUploadHeaders(),
        body: finalizeParams,
      });

      if (!finalizeResp.ok) {
        const text = await finalizeResp.text();
        return {
          success: false,
          error: `HTTP ${finalizeResp.status}: ${text.slice(0, 200)}`,
        };
      }

      const finalizeBody = (await finalizeResp.json()) as {
        processing_info?: {
          state?: string;
          check_after_secs?: number;
          error?: { message?: string; name?: string };
        };
      };

      const info = finalizeBody.processing_info;
      if (info?.state && info.state !== "succeeded") {
        let attempts = 0;
        while (attempts < 20) {
          if (info.state === "failed") {
            const msg =
              info.error?.message ||
              info.error?.name ||
              "Media processing failed";
            return { success: false, error: msg };
          }
          const delaySecs = Number.isFinite(info.check_after_secs)
            ? Math.max(1, info.check_after_secs as number)
            : 2;
          await this.sleep(delaySecs * 1000);

          const statusUrl = `${X_UPLOAD_URL}?${new URLSearchParams({
            command: "STATUS",
            media_id: mediaId,
          }).toString()}`;
          const statusResp = await this.fetchWithTimeout(statusUrl, {
            method: "GET",
            headers: this.getUploadHeaders(),
          });

          if (!statusResp.ok) {
            const text = await statusResp.text();
            return {
              success: false,
              error: `HTTP ${statusResp.status}: ${text.slice(0, 200)}`,
            };
          }

          const statusBody = (await statusResp.json()) as {
            processing_info?: {
              state?: string;
              check_after_secs?: number;
              error?: { message?: string; name?: string };
            };
          };
          if (!statusBody.processing_info) {
            break;
          }
          info.state = statusBody.processing_info.state;
          info.check_after_secs = statusBody.processing_info.check_after_secs;
          info.error = statusBody.processing_info.error;
          if (info.state === "succeeded") {
            break;
          }
          attempts += 1;
        }
      }

      if (input.alt && input.mimeType.startsWith("image/")) {
        const metaResp = await this.fetchWithTimeout(X_MEDIA_METADATA_URL, {
          method: "POST",
          headers: this.getJsonHeaders(),
          body: JSON.stringify({
            media_id: mediaId,
            alt_text: { text: input.alt },
          }),
        });
        if (!metaResp.ok) {
          const text = await metaResp.text();
          return {
            success: false,
            error: `HTTP ${metaResp.status}: ${text.slice(0, 200)}`,
          };
        }
      }

      return { success: true, mediaId };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private buildArticleFeatures(): Record<string, boolean> {
    return {
      rweb_video_screen_enabled: true,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: true,
      rweb_tipjar_consumption_enabled: true,
      verified_phone_label_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      premium_content_api_read_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: false,
      responsive_web_jetfuel_frame: true,
      post_ctas_fetch_enabled: true,
      responsive_web_grok_share_attachment_enabled: true,
      articles_preview_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      responsive_web_grok_show_grok_translated_post: false,
      responsive_web_grok_analysis_button_from_backend: true,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      responsive_web_grok_image_annotation_enabled: true,
      responsive_web_grok_imagine_annotation_enabled: true,
      responsive_web_grok_community_note_auto_translation_is_enabled: false,
      responsive_web_enhance_cards_enabled: false,
    };
  }

  private buildTweetDetailFeatures(): Record<string, boolean> {
    return {
      ...this.buildArticleFeatures(),
      responsive_web_graphql_exclude_directive_enabled: true,
      communities_web_enable_tweet_community_results_fetch: true,
      responsive_web_twitter_article_plain_text_enabled: true,
      responsive_web_twitter_article_seed_tweet_detail_enabled: true,
      responsive_web_twitter_article_seed_tweet_summary_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      verified_phone_label_enabled: false,
    };
  }

  private buildArticleFieldToggles(): Record<string, boolean> {
    return {
      withPayments: false,
      withAuxiliaryUserLabels: false,
      withArticleRichContentState: true,
      withArticlePlainText: true,
      withGrokAnalyze: false,
      withDisallowedReplyControls: false,
    };
  }

  private buildSearchFeatures(): Record<string, boolean> {
    // Features updated to match X web UI as of 2026-01-04
    return {
      rweb_video_screen_enabled: false,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: false,
      rweb_tipjar_consumption_enabled: true,
      verified_phone_label_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_graphql_exclude_directive_enabled: true,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      premium_content_api_read_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: true,
      responsive_web_jetfuel_frame: true,
      post_ctas_fetch_enabled: true,
      responsive_web_grok_share_attachment_enabled: true,
      responsive_web_grok_annotations_enabled: false,
      articles_preview_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      responsive_web_grok_show_grok_translated_post: false,
      responsive_web_grok_analysis_button_from_backend: true,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      responsive_web_grok_image_annotation_enabled: true,
      responsive_web_grok_imagine_annotation_enabled: true,
      responsive_web_grok_community_note_auto_translation_is_enabled: false,
      responsive_web_enhance_cards_enabled: false,
    };
  }

  private buildTimelineFeatures(): Record<string, boolean> {
    return {
      ...this.buildSearchFeatures(),
      responsive_web_home_pinned_timelines_enabled: true,
      blue_business_profile_image_shape_enabled: true,
      responsive_web_text_conversations_enabled: false,
      tweetypie_unmention_optimization_enabled: true,
      vibe_api_enabled: true,
      responsive_web_twitter_blue_verified_badge_is_enabled: true,
      interactive_text_enabled: true,
      longform_notetweets_richtext_consumption_enabled: true,
      responsive_web_media_download_video_enabled: false,
      responsive_web_twitter_article_plain_text_enabled: true,
      responsive_web_twitter_article_seed_tweet_detail_enabled: true,
      responsive_web_twitter_article_seed_tweet_summary_enabled: true,
    };
  }

  private buildTimelineFieldToggles(): Record<string, boolean> {
    return {
      withArticlePlainText: true,
      withArticleRichContentState: false,
    };
  }

  private async fetchUserArticlePlainText(
    userId: string,
    tweetId: string
  ): Promise<{ title?: string; plainText?: string }> {
    const variables = {
      userId,
      count: 20,
      includePromotedContent: true,
      withVoice: true,
      withQuickPromoteEligibilityTweetFields: true,
      withBirdwatchNotes: true,
      withCommunity: true,
      withSafetyModeUserFields: true,
      withSuperFollowsUserFields: true,
      withDownvotePerspective: false,
      withReactionsMetadata: false,
      withReactionsPerspective: false,
      withSuperFollowsTweetFields: true,
      withSuperFollowsReplyCount: false,
      withClientEventToken: false,
    };

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(this.buildArticleFeatures()),
      fieldToggles: JSON.stringify(this.buildArticleFieldToggles()),
    });

    const queryId = await this.getQueryId("UserArticlesTweets");
    const url = `${X_API_BASE}/${queryId}/UserArticlesTweets?${params.toString()}`;

    try {
      const response = await this.fetchWithTimeout(url, {
        method: "GET",
        headers: this.getHeaders(),
      });
      if (!response.ok) {
        return {};
      }

      const data = (await response.json()) as {
        data?: {
          user?: {
            result?: {
              timeline?: {
                timeline?: {
                  instructions?: TimelineInstruction[];
                };
              };
            };
          };
        };
      };

      const instructions =
        data.data?.user?.result?.timeline?.timeline?.instructions ?? [];
      const result = findTweet(instructions, tweetId);
      if (!result) return {};
      const article = result.article;
      const details = article?.article_results?.result;
      return {
        title: firstText(details?.title, article?.title),
        plainText: firstText(details?.plain_text, article?.plain_text),
      };
    } catch {
      return {};
    }

    return {};
  }

  private async fetchTweetDetail(
    tweetId: string,
    cursor?: string
  ): Promise<
    { success: true; data: TweetDetailData } | { success: false; error: string }
  > {
    const variables: Record<string, unknown> = {
      focalTweetId: tweetId,
      withFocalTweet: true,
      with_rux_injections: false,
      rankingMode: "Relevance",
      includePromotedContent: true,
      withCommunity: true,
      withQuickPromoteEligibilityTweetFields: true,
      withBirdwatchNotes: true,
      withVoice: true,
    };

    if (cursor) {
      variables.cursor = cursor;
    }

    const features = {
      ...this.buildTweetDetailFeatures(),
      articles_preview_enabled: true,
      articles_rest_api_enabled: true,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      rweb_video_timestamps_enabled: true,
      responsive_web_grok_annotations_enabled: false,
    };

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    });

    try {
      const parseResponse = async (response: Response) => {
        if (!response.ok) {
          const text = await response.text();
          return {
            success: false as const,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: TweetDetailData;
          errors?: Array<{ message: string; code?: number }>;
        };

        // Unavailable siblings can produce errors alongside a usable thread.
        const instructions =
          data.data?.threaded_conversation_with_injections_v2?.instructions;
        const direct =
          data.data?.tweetResult ?? data.data?.tweet_result_by_rest_id;
        if (
          data.errors?.length &&
          !unwrapTweet(direct?.result)?.rest_id &&
          tweetGroups(instructions).next().done
        ) {
          return {
            success: false as const,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        return { success: true as const, data: data.data ?? {} };
      };

      let lastError: string | undefined;

      const tryOnce = async () => {
        const queryIds = await this.getTweetDetailQueryIds();

        for (const queryId of queryIds) {
          const url = `${X_API_BASE}/${queryId}/TweetDetail?${params.toString()}`;
          const response = await this.fetchWithTimeout(url, {
            method: "GET",
            headers: this.getHeaders(),
          });

          if (response.status !== 404) {
            return parseResponse(response);
          }

          await response.body?.cancel();

          const postResponse = await this.fetchWithTimeout(
            `${X_API_BASE}/${queryId}/TweetDetail`,
            {
              method: "POST",
              headers: this.getHeaders(),
              body: JSON.stringify({ variables, features, queryId }),
            }
          );

          if (postResponse.status !== 404) {
            return parseResponse(postResponse);
          }

          await postResponse.body?.cancel();
          lastError = "HTTP 404";
        }

        return {
          success: false as const,
          error: lastError ?? "Unknown error fetching tweet detail",
        };
      };

      const firstAttempt = await tryOnce();
      if (firstAttempt.success) {
        return firstAttempt;
      }

      if (firstAttempt.error === "HTTP 404") {
        this.pageQueryIds.delete("TweetDetail");
        if (!cursor && /^\d+$/.test(tweetId)) {
          const page = await this.readFallbackPage({
            type: "tweet",
            username: "i",
            tweetId,
          });
          if (page.error) return { success: false, error: page.error };
          const detail: TweetDetailData = {};
          for (const { data } of page.results) {
            const direct = data.tweet_result_by_rest_id;
            if (unwrapTweet(direct?.result)?.rest_id === tweetId)
              detail.tweet_result_by_rest_id = direct;
            const thread = data.threaded_conversation_with_injections_v2;
            if (thread && findTweet(thread.instructions, tweetId))
              detail.threaded_conversation_with_injections_v2 = thread;
          }
          if (
            detail.threaded_conversation_with_injections_v2 ||
            detail.tweet_result_by_rest_id
          ) {
            return { success: true, data: detail };
          }
        }
        await this.refreshQueryIds();
        return tryOnce();
      }

      return firstAttempt;
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get tweet details by ID
   */
  async getTweet(tweetId: string): Promise<GetTweetResult> {
    const response = await this.fetchTweetDetail(tweetId);
    if (!response.success) {
      return response;
    }

    const tweetResult =
      unwrapTweet(
        (response.data.tweetResult ?? response.data.tweet_result_by_rest_id)
          ?.result
      ) ??
      findTweet(
        response.data.threaded_conversation_with_injections_v2?.instructions,
        tweetId
      );

    const mapped = mapTweetResult(tweetResult, this.quoteDepth);
    if (mapped) {
      if (tweetResult?.article) {
        const title = firstText(
          tweetResult.article.article_results?.result?.title,
          tweetResult.article.title
        );
        const articleText = extractArticleText(tweetResult);
        if (title && (!articleText || articleText.trim() === title.trim())) {
          const userId = tweetResult.core?.user_results?.result?.rest_id;
          if (userId) {
            const fallback = await this.fetchUserArticlePlainText(
              userId,
              tweetId
            );
            if (fallback.plainText) {
              mapped.text = fallback.title
                ? `${fallback.title}\n\n${fallback.plainText}`
                : fallback.plainText;
            }
          }
        }
      }
      return { success: true, tweet: mapped };
    }
    return { success: false, error: "Tweet not found in response" };
  }

  /**
   * Post a new tweet
   */
  async tweet(text: string, mediaIds?: string[]): Promise<TweetResult> {
    const variables = {
      tweet_text: text,
      dark_request: false,
      media: {
        media_entities: (mediaIds ?? []).map((id) => ({
          media_id: id,
          tagged_users: [],
        })),
        possibly_sensitive: false,
      },
      semantic_annotation_ids: [],
    };

    const features = {
      rweb_video_screen_enabled: true,
      creator_subscriptions_tweet_preview_api_enabled: true,
      premium_content_api_read_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: false,
      responsive_web_jetfuel_frame: true,
      responsive_web_grok_share_attachment_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      responsive_web_grok_show_grok_translated_post: false,
      responsive_web_grok_analysis_button_from_backend: true,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: false,
      rweb_tipjar_consumption_enabled: true,
      verified_phone_label_enabled: false,
      articles_preview_enabled: true,
      responsive_web_grok_community_note_auto_translation_is_enabled: false,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      responsive_web_grok_image_annotation_enabled: true,
      responsive_web_grok_imagine_annotation_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    };

    return this.createTweet(variables, features);
  }

  /**
   * Reply to an existing tweet
   */
  async reply(
    text: string,
    replyToTweetId: string,
    mediaIds?: string[]
  ): Promise<TweetResult> {
    const variables = {
      tweet_text: text,
      reply: {
        in_reply_to_tweet_id: replyToTweetId,
        exclude_reply_user_ids: [],
      },
      dark_request: false,
      media: {
        media_entities: (mediaIds ?? []).map((id) => ({
          media_id: id,
          tagged_users: [],
        })),
        possibly_sensitive: false,
      },
      semantic_annotation_ids: [],
    };

    const features = {
      rweb_video_screen_enabled: true,
      creator_subscriptions_tweet_preview_api_enabled: true,
      premium_content_api_read_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: false,
      responsive_web_jetfuel_frame: true,
      responsive_web_grok_share_attachment_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      responsive_web_grok_show_grok_translated_post: false,
      responsive_web_grok_analysis_button_from_backend: true,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: false,
      rweb_tipjar_consumption_enabled: true,
      verified_phone_label_enabled: false,
      articles_preview_enabled: true,
      responsive_web_grok_community_note_auto_translation_is_enabled: false,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      responsive_web_grok_image_annotation_enabled: true,
      responsive_web_grok_imagine_annotation_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    };

    return this.createTweet(variables, features);
  }

  private async createTweet(
    variables: Record<string, unknown>,
    features: Record<string, boolean>
  ): Promise<TweetResult> {
    await this.ensureClientUserId();
    let queryId = await this.getQueryId("CreateTweet");
    let urlWithOperation = `${X_API_BASE}/${queryId}/CreateTweet`;

    const buildBody = () => JSON.stringify({ variables, features, queryId });
    let body = buildBody();

    try {
      const headers = {
        ...this.getHeaders(),
        referer: "https://x.com/compose/post",
      };
      let response = await this.fetchWithTimeout(urlWithOperation, {
        method: "POST",
        headers,
        body,
      });

      if (response.status === 404) {
        await this.refreshQueryIds();
        queryId = await this.getQueryId("CreateTweet");
        urlWithOperation = `${X_API_BASE}/${queryId}/CreateTweet`;
        body = buildBody();

        response = await this.fetchWithTimeout(urlWithOperation, {
          method: "POST",
          headers: {
            ...this.getHeaders(),
            referer: "https://x.com/compose/post",
          },
          body,
        });

        if (response.status === 404) {
          const retry = await this.fetchWithTimeout(X_GRAPHQL_POST_URL, {
            method: "POST",
            headers: {
              ...this.getHeaders(),
              referer: "https://x.com/compose/post",
            },
            body,
          });

          if (!retry.ok) {
            const text = await retry.text();
            return {
              success: false,
              error: `HTTP ${retry.status}: ${text.slice(0, 200)}`,
            };
          }

          const data = (await retry.json()) as CreateTweetResponse;

          if (data.errors && data.errors.length > 0) {
            const fallback = await this.tryStatusUpdateFallback(
              data.errors,
              variables
            );
            if (fallback) {
              return fallback;
            }
            return { success: false, error: this.formatErrors(data.errors) };
          }

          const tweetId =
            data.data?.create_tweet?.tweet_results?.result?.rest_id;
          if (tweetId) {
            return { success: true, tweetId };
          }

          return { success: false, error: "Tweet created but no ID returned" };
        }
      }

      if (!response.ok) {
        const text = await response.text();
        return {
          success: false,
          error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
      }

      const data = (await response.json()) as CreateTweetResponse;

      if (data.errors && data.errors.length > 0) {
        const fallback = await this.tryStatusUpdateFallback(
          data.errors,
          variables
        );
        if (fallback) {
          return fallback;
        }
        return {
          success: false,
          error: this.formatErrors(data.errors),
        };
      }

      const tweetId = data.data?.create_tweet?.tweet_results?.result?.rest_id;
      if (tweetId) {
        return {
          success: true,
          tweetId,
        };
      }

      return {
        success: false,
        error: "Tweet created but no ID returned",
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private formatErrors(
    errors: Array<{ message: string; code?: number }>
  ): string {
    return errors
      .map((error) =>
        typeof error.code === "number"
          ? `${error.message} (${error.code})`
          : error.message
      )
      .join(", ");
  }

  private statusUpdateInputFromCreateTweetVariables(
    variables: Record<string, unknown>
  ): {
    text: string;
    inReplyToTweetId?: string;
    mediaIds?: string[];
  } | null {
    const text =
      typeof variables.tweet_text === "string" ? variables.tweet_text : null;
    if (!text) {
      return null;
    }

    const reply = variables.reply;
    const inReplyToTweetId =
      reply &&
      typeof reply === "object" &&
      typeof (reply as { in_reply_to_tweet_id?: unknown })
        .in_reply_to_tweet_id === "string"
        ? (reply as { in_reply_to_tweet_id: string }).in_reply_to_tweet_id
        : undefined;

    const media = variables.media;
    const mediaEntities =
      media && typeof media === "object"
        ? (media as { media_entities?: unknown }).media_entities
        : undefined;

    const mediaIds = Array.isArray(mediaEntities)
      ? mediaEntities
          .map((entity) =>
            entity &&
            typeof entity === "object" &&
            "media_id" in (entity as Record<string, unknown>)
              ? (entity as { media_id?: unknown }).media_id
              : undefined
          )
          .filter(
            (value): value is string | number =>
              typeof value === "string" || typeof value === "number"
          )
          .map((value) => String(value))
      : undefined;

    return {
      text,
      inReplyToTweetId,
      mediaIds: mediaIds && mediaIds.length > 0 ? mediaIds : undefined,
    };
  }

  private async postStatusUpdate(input: {
    text: string;
    inReplyToTweetId?: string;
    mediaIds?: string[];
  }): Promise<TweetResult> {
    const params = new URLSearchParams();
    params.set("status", input.text);
    if (input.inReplyToTweetId) {
      params.set("in_reply_to_status_id", input.inReplyToTweetId);
      params.set("auto_populate_reply_metadata", "true");
    }
    if (input.mediaIds && input.mediaIds.length > 0) {
      params.set("media_ids", input.mediaIds.join(","));
    }

    try {
      const response = await this.fetchWithTimeout(X_STATUS_UPDATE_URL, {
        method: "POST",
        headers: {
          ...this.getBaseHeaders(),
          "content-type": "application/x-www-form-urlencoded",
          referer: "https://x.com/compose/post",
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const text = await response.text();
        return {
          success: false,
          error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
      }

      const data = (await response.json()) as {
        id_str?: string;
        id?: string | number;
        errors?: Array<{ message: string; code?: number }>;
      };

      if (data.errors && data.errors.length > 0) {
        return { success: false, error: this.formatErrors(data.errors) };
      }

      const tweetId =
        typeof data.id_str === "string"
          ? data.id_str
          : data.id !== undefined
            ? String(data.id)
            : undefined;

      if (tweetId) {
        return { success: true, tweetId };
      }
      return { success: false, error: "Tweet created but no ID returned" };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async tryStatusUpdateFallback(
    errors: Array<{ message: string; code?: number }>,
    variables: Record<string, unknown>
  ): Promise<TweetResult | null> {
    if (!errors.some((error) => error.code === 226)) {
      return null;
    }
    const input = this.statusUpdateInputFromCreateTweetVariables(variables);
    if (!input) {
      return null;
    }

    const fallback = await this.postStatusUpdate(input);
    if (fallback.success) {
      return fallback;
    }

    return {
      success: false,
      error: `${this.formatErrors(errors)} | fallback: ${
        fallback.error ?? "Unknown error"
      }`,
    };
  }

  private async ensureClientUserId(): Promise<void> {
    if (process.env.NODE_ENV === "test") {
      return;
    }
    if (this.clientUserId) {
      return;
    }
    const result = await this.getCurrentUser();
    if (result.success && result.user?.id) {
      this.clientUserId = result.user.id;
    }
  }

  /**
   * Search for tweets matching a query
   */
  async search(
    query: string,
    count = 20,
    product: "Latest" | "Top" = "Latest"
  ): Promise<SearchResult> {
    const variables = {
      rawQuery: query,
      count,
      querySource: "typed_query",
      product,
    };

    const features = this.buildSearchFeatures();
    // Without withArticlePlainText X returns only the title and preview of
    // article posts, which leaves them with title-only text
    const fieldToggles = this.buildTimelineFieldToggles();

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
    });

    const tryOnce = async () => {
      let lastError: string | undefined;
      let had404 = false;
      const queryIds = await this.getSearchTimelineQueryIds();

      for (const queryId of queryIds) {
        const url = `${X_API_BASE}/${queryId}/SearchTimeline?${params.toString()}`;

        try {
          const response = await this.fetchWithTimeout(url, {
            method: "POST",
            headers: this.getHeaders(),
            body: JSON.stringify({ features, fieldToggles, queryId }),
          });

          if (response.status === 404) {
            had404 = true;
            lastError = `HTTP ${response.status}`;
            continue;
          }

          if (!response.ok) {
            const text = await response.text();
            return {
              success: false as const,
              error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
              had404,
            };
          }

          const data = (await response.json()) as {
            data?: {
              search_by_raw_query?: {
                search_timeline?: {
                  timeline?: {
                    instructions?: TimelineInstruction[];
                  };
                };
              };
            };
            errors?: Array<{ message: string }>;
          };

          if (data.errors && data.errors.length > 0) {
            return {
              success: false as const,
              error: data.errors.map((e) => e.message).join(", "),
              had404,
            };
          }

          const instructions =
            data.data?.search_by_raw_query?.search_timeline?.timeline
              ?.instructions;
          const tweets = parseTweetsFromInstructions(
            instructions,
            this.quoteDepth
          );

          return { success: true as const, tweets, had404 };
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }

      return {
        success: false as const,
        error: lastError ?? "Unknown error fetching search results",
        had404,
      };
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true, tweets: firstAttempt.tweets };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true, tweets: secondAttempt.tweets };
      }
      return { success: false, error: secondAttempt.error };
    }

    return { success: false, error: firstAttempt.error };
  }

  /**
   * Fetch the account associated with the current cookies
   */
  async getCurrentUser(): Promise<CurrentUserResult> {
    const candidateUrls = [
      "https://x.com/i/api/account/settings.json",
      "https://api.twitter.com/1.1/account/settings.json",
      "https://x.com/i/api/account/verify_credentials.json?skip_status=true&include_entities=false",
      "https://api.twitter.com/1.1/account/verify_credentials.json?skip_status=true&include_entities=false",
    ];

    let lastError: string | undefined;

    for (const url of candidateUrls) {
      try {
        const response = await this.fetchWithTimeout(url, {
          method: "GET",
          headers: this.getHeaders(),
        });

        if (!response.ok) {
          const text = await response.text();
          lastError = `HTTP ${response.status}: ${text.slice(0, 200)}`;
          continue;
        }

        let data: Record<string, unknown>;
        try {
          data = (await response.json()) as Record<string, unknown>;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          continue;
        }

        // Settings and verification endpoints can return different ID fields.
        // Prefer strings so that large IDs never lose precision in JS.
        const nested = data?.user as Record<string, unknown> | undefined;
        const username = firstText(
          typeof data?.screen_name === "string" ? data.screen_name : undefined,
          typeof nested?.screen_name === "string"
            ? nested.screen_name
            : undefined
        );
        const name = typeof data?.name === "string" ? data.name : nested?.name;
        const ids = [
          data?.user_id_str,
          data?.id_str,
          data?.user_id,
          data?.id,
          nested?.id_str,
          nested?.id,
        ];
        const userId =
          ids.find((value) => typeof value === "string" && value.length > 0) ??
          ids.find((value) => Number.isSafeInteger(value));

        if (username && userId) {
          this.clientUserId = String(userId);
          return {
            success: true,
            user: {
              id: this.clientUserId,
              username,
              name: typeof name === "string" && name ? name : username,
            },
          };
        }

        lastError = "Could not determine current user from response";
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }

    const profilePages = [
      "https://x.com/settings/account",
      "https://twitter.com/settings/account",
    ];
    for (const page of profilePages) {
      try {
        const response = await this.fetchWithTimeout(page, {
          headers: {
            cookie: this.cookieHeader,
            "user-agent": this.userAgent,
          },
        });

        if (!response.ok) {
          lastError = `HTTP ${response.status} (settings page)`;
          continue;
        }

        const html = await response.text();
        const usernameMatch = SETTINGS_SCREEN_NAME_REGEX.exec(html);
        const idMatch = SETTINGS_USER_ID_REGEX.exec(html);
        const nameMatch = SETTINGS_NAME_REGEX.exec(html);

        const username = usernameMatch?.[1];
        const userId = idMatch?.[1];
        const name = nameMatch?.[1]?.replace(/\\"/g, '"');

        if (username && userId) {
          this.clientUserId = userId;
          return {
            success: true,
            user: {
              id: userId,
              username,
              name: name || username,
            },
          };
        }

        lastError = "Could not parse settings page for user info";
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      success: false,
      error: lastError ?? "Unknown error fetching current user",
    };
  }

  /**
   * Get replies to a tweet by ID
   * @param tweetId The tweet ID to get replies for
   * @param cursor Pagination cursor from previous response's nextCursor
   */
  async getReplies(tweetId: string, cursor?: string): Promise<SearchResult> {
    const response = await this.fetchTweetDetail(tweetId, cursor);
    if (!response.success) {
      return response;
    }

    const instructions =
      response.data.threaded_conversation_with_injections_v2?.instructions;

    const replies: TweetData[] = [];
    const seen = new Set<string>();
    for (const group of tweetGroups(instructions)) {
      const tweets = group
        .map((result) => mapTweetResult(result, this.quoteDepth))
        .filter((tweet): tweet is TweetData => !!tweet);
      for (const reply of tweets) {
        if (reply.inReplyToStatusId !== tweetId || seen.has(reply.id)) continue;
        seen.add(reply.id);
        reply.nestedReplyPreview = tweets.find(
          (item) => item.inReplyToStatusId === reply.id
        );
        replies.push(reply);
      }
    }

    // Extract pagination cursor for loading more replies
    const nextCursor = bottomCursor(instructions);

    return { success: true, tweets: replies, nextCursor };
  }

  /**
   * Get full conversation thread for a tweet ID
   */
  async getThread(tweetId: string): Promise<SearchResult> {
    const response = await this.fetchTweetDetail(tweetId);
    if (!response.success) {
      return response;
    }

    const instructions =
      response.data.threaded_conversation_with_injections_v2?.instructions;
    const tweets = parseTweetsFromInstructions(instructions, this.quoteDepth);

    const target = tweets.find((t) => t.id === tweetId);
    const rootId = target?.conversationId || tweetId;
    // A module can precede its parent, and current replies sometimes only
    // include the parent link. Traverse the links once, independent of order.
    const connected = new Set([tweetId, rootId]);
    const children = new Map<string, string[]>();
    for (const tweet of tweets) {
      if (tweet.conversationId === rootId) connected.add(tweet.id);
      const parent = tweet.inReplyToStatusId;
      if (!parent) continue;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(tweet.id);
    }
    // Set iteration also visits newly added IDs, once per ID even with cycles.
    for (const parent of connected) {
      for (const child of children.get(parent) ?? []) connected.add(child);
    }
    const thread = tweets.filter((tweet) => connected.has(tweet.id));

    thread.sort((a, b) => {
      const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
      return aTime - bTime;
    });

    return { success: true, tweets: thread };
  }

  private buildBookmarksFeatures(): Record<string, boolean> {
    return {
      ...this.buildSearchFeatures(),
      graphql_timeline_v2_bookmark_timeline: true,
      blue_business_profile_image_shape_enabled: true,
      responsive_web_text_conversations_enabled: false,
      tweetypie_unmention_optimization_enabled: true,
      vibe_api_enabled: true,
      responsive_web_twitter_blue_verified_badge_is_enabled: true,
      interactive_text_enabled: true,
      longform_notetweets_richtext_consumption_enabled: true,
      responsive_web_media_download_video_enabled: false,
    };
  }

  /** All feed tabs share one request, retry and post-mapping path. Only a
   * missing operation warrants another ID. Never retry an auth or rate limit
   * response with another ID or turn a schema change into an empty timeline. */
  private async fetchTimeline(
    operation: TimelineOperation,
    variables: Record<string, unknown>,
    features: Record<string, boolean>,
    fieldToggles?: Record<string, boolean>
  ): Promise<TimelineResult> {
    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    });
    if (fieldToggles) params.set("fieldToggles", JSON.stringify(fieldToggles));

    for (let attempt = 0; attempt < 2; attempt++) {
      const ids = new Set([
        await this.getQueryId(operation),
        QUERY_IDS[operation],
        ...(ALTERNATE_QUERY_IDS[operation] ?? []),
      ]);
      for (const id of ids) {
        try {
          const response = await this.fetchWithTimeout(
            `${X_API_BASE}/${id}/${operation}?${params}`,
            { method: "GET", headers: this.getHeaders() }
          );
          if (response.status === 404) {
            await response.body?.cancel();
            continue;
          }
          if (!response.ok) {
            return {
              success: false,
              error: `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`,
            };
          }
          const body = (await response.json()) as {
            data?: TimelineData;
            errors?: Array<{ message: string }>;
          };
          const instructions = timelineInstructions(operation, body.data);
          const tweets = parseTweetsFromInstructions(
            instructions,
            this.quoteDepth
          );
          if (body.errors?.length && !tweets.length) {
            return {
              success: false,
              error: body.errors.map((e) => e.message).join(", "),
            };
          }
          if (!instructions) {
            return {
              success: false,
              error: "X returned an unrecognized timeline response.",
            };
          }
          return {
            success: true,
            tweets,
            nextCursor: bottomCursor(instructions),
          };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      if (attempt === 0) {
        this.pageQueryIds.delete(operation);
        if (
          !variables.cursor &&
          (operation === "Bookmarks" ||
            operation === "HomeTimeline" ||
            operation === "HomeLatestTimeline")
        ) {
          const page = await this.readFallbackPage({
            type: operation === "Bookmarks" ? "bookmarks" : "home",
          });
          if (page.error) return { success: false, error: page.error };
          // Both home tabs share a response shape. Match the operation so
          // the For You page cannot be shown as Following (or vice versa).
          const named = page.results.find(
            (item) => item.operation === operation
          );
          const instructions = timelineInstructions(operation, named?.data);
          if (instructions) {
            return {
              success: true,
              tweets: parseTweetsFromInstructions(
                instructions,
                this.quoteDepth
              ),
              nextCursor: bottomCursor(instructions),
            };
          }
        }
        await this.refreshQueryIds();
      }
    }
    return {
      success: false,
      error: `HTTP 404: X did not recognize ${operation} after refreshing its query ID.`,
    };
  }

  async getBookmarks(count = 20, cursor?: string): Promise<TimelineResult> {
    return this.fetchTimeline(
      "Bookmarks",
      {
        count,
        cursor,
        includePromotedContent: false,
        withDownvotePerspective: false,
        withReactionsMetadata: false,
        withReactionsPerspective: false,
      },
      this.buildBookmarksFeatures()
    );
  }

  async getHomeTimeline(count = 20, cursor?: string): Promise<TimelineResult> {
    return this.fetchHome("HomeTimeline", count, cursor);
  }

  async getHomeLatestTimeline(
    count = 20,
    cursor?: string
  ): Promise<TimelineResult> {
    return this.fetchHome("HomeLatestTimeline", count, cursor);
  }

  private fetchHome(
    operation: "HomeTimeline" | "HomeLatestTimeline",
    count: number,
    cursor?: string
  ) {
    return this.fetchTimeline(
      operation,
      {
        count,
        includePromotedContent: true,
        withCommunity: true,
        ...(cursor ? { cursor } : { requestContext: "launch" }),
      },
      this.buildTimelineFeatures(),
      this.buildTimelineFieldToggles()
    );
  }

  /**
   * Get the "For You" timeline with typed error handling
   * Returns ApiError with rate limit info, auth status, etc.
   */
  async getHomeTimelineV2(
    count = 20,
    cursor?: string
  ): Promise<TimelineResultV2> {
    const result = await this.getHomeTimeline(count, cursor);
    if (result.success) {
      return result;
    }
    return {
      success: false,
      error: this.stringErrorToApiError(result.error),
    };
  }

  /**
   * Get the "Following" timeline with typed error handling
   * Returns ApiError with rate limit info, auth status, etc.
   */
  async getHomeLatestTimelineV2(
    count = 20,
    cursor?: string
  ): Promise<TimelineResultV2> {
    const result = await this.getHomeLatestTimeline(count, cursor);
    if (result.success) {
      return result;
    }
    return {
      success: false,
      error: this.stringErrorToApiError(result.error),
    };
  }

  /**
   * Get bookmarks with typed error handling
   */
  async getBookmarksV2(count = 20, cursor?: string): Promise<TimelineResultV2> {
    const result = await this.getBookmarks(count, cursor);
    if (result.success) {
      return result;
    }
    return {
      success: false,
      error: this.stringErrorToApiError(result.error ?? "Unknown error"),
    };
  }

  // The folder endpoint does not accept a count parameter.
  async getBookmarkFolderTimeline(
    folderId: string,
    _count = 20,
    cursor?: string
  ): Promise<TimelineResult> {
    return this.fetchTimeline(
      "BookmarkFolderTimeline",
      {
        bookmark_collection_id: folderId,
        cursor,
        includePromotedContent: true,
      },
      this.buildBookmarksFeatures()
    );
  }

  /**
   * Get bookmark folder timeline with typed error handling
   */
  async getBookmarkFolderTimelineV2(
    folderId: string,
    count = 20,
    cursor?: string
  ): Promise<TimelineResultV2> {
    const result = await this.getBookmarkFolderTimeline(
      folderId,
      count,
      cursor
    );
    if (result.success) {
      return result;
    }
    return {
      success: false,
      error: this.stringErrorToApiError(result.error ?? "Unknown error"),
    };
  }

  private async getNotificationsQueryIds(): Promise<string[]> {
    const primary = await this.getQueryId("NotificationsTimeline");
    return Array.from(new Set([primary, "Ev6UMJRROInk_RMH2oVbBg"]));
  }

  /**
   * Get the authenticated user's notifications
   */
  async getNotifications(
    count = 20,
    cursor?: string
  ): Promise<NotificationsResult> {
    const variables: Record<string, unknown> = {
      timeline_type: "All",
      count,
    };

    if (cursor) {
      variables.cursor = cursor;
    }

    const features = this.buildTimelineFeatures();

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    });

    const tryOnce = async () => {
      let lastError: ApiError | undefined;
      let had404 = false;
      const queryIds = await this.getNotificationsQueryIds();

      for (const queryId of queryIds) {
        const url = `${X_API_BASE}/${queryId}/NotificationsTimeline?${params.toString()}`;

        try {
          const response = await this.fetchWithTimeout(url, {
            method: "GET",
            headers: this.getHeaders(),
          });

          if (response.status === 404) {
            had404 = true;
            lastError = {
              type: "not_found",
              message: `HTTP ${response.status}`,
              statusCode: 404,
            };
            continue;
          }

          if (!response.ok) {
            const text = await response.text();
            return {
              success: false as const,
              error: this.stringErrorToApiError(
                `HTTP ${response.status}: ${text.slice(0, 200)}`
              ),
              had404,
            };
          }

          const data = (await response.json()) as {
            data?: {
              viewer_v2?: {
                user_results?: {
                  result?: {
                    notification_timeline?: {
                      timeline?: {
                        instructions?: NotificationInstruction[];
                      };
                    };
                  };
                };
              };
            };
            errors?: Array<{ message: string }>;
          };

          if (data.errors && data.errors.length > 0) {
            return {
              success: false as const,
              error: {
                type: "unknown" as const,
                message: data.errors.map((e) => e.message).join(", "),
              },
              had404,
            };
          }

          const instructions =
            data.data?.viewer_v2?.user_results?.result?.notification_timeline
              ?.timeline?.instructions;

          const notifications =
            this.parseNotificationsFromInstructions(instructions);
          const unreadSortIndex = this.extractUnreadSortIndex(instructions);
          const { topCursor, bottomCursor } =
            this.extractNotificationCursors(instructions);

          return {
            success: true as const,
            notifications,
            unreadSortIndex,
            topCursor,
            bottomCursor,
            had404,
          };
        } catch (error) {
          lastError = {
            type: "network_error",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }

      return {
        success: false as const,
        error: lastError ?? {
          type: "unknown" as const,
          message: "Unknown error fetching notifications",
        },
        had404,
      };
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return {
        success: true,
        notifications: firstAttempt.notifications,
        unreadSortIndex: firstAttempt.unreadSortIndex,
        topCursor: firstAttempt.topCursor,
        bottomCursor: firstAttempt.bottomCursor,
      };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return {
          success: true,
          notifications: secondAttempt.notifications,
          unreadSortIndex: secondAttempt.unreadSortIndex,
          topCursor: secondAttempt.topCursor,
          bottomCursor: secondAttempt.bottomCursor,
        };
      }
      return { success: false, error: secondAttempt.error };
    }

    return { success: false, error: firstAttempt.error };
  }

  /**
   * Parse notification entries from timeline instructions
   */
  private parseNotificationsFromInstructions(
    instructions: NotificationInstruction[] | undefined
  ): NotificationData[] {
    const notifications: NotificationData[] = [];

    for (const instruction of instructions ?? []) {
      if (instruction.type !== "TimelineAddEntries") continue;

      for (const entry of instruction.entries ?? []) {
        const itemContent = entry.content?.itemContent;
        if (itemContent?.itemType !== "TimelineNotification") continue;

        const notification: NotificationData = {
          id: itemContent.id ?? entry.entryId ?? "",
          icon:
            (itemContent.notification_icon as NotificationIcon) ?? "bird_icon",
          message: itemContent.rich_message?.text ?? "",
          url: itemContent.notification_url?.url ?? "",
          timestamp: itemContent.timestamp_ms ?? "",
          sortIndex: entry.sortIndex ?? "",
        };

        // Extract target tweet if present
        const targetObject = itemContent.template?.target_objects?.[0];
        if (targetObject?.tweet_results?.result) {
          const tweet = mapTweetResult(
            unwrapTweet(targetObject.tweet_results.result),
            0
          );
          if (tweet) {
            notification.targetTweet = tweet;
          }
        }

        // Extract from_users
        const fromUsers = itemContent.template?.from_users ?? [];
        if (fromUsers.length > 0) {
          notification.fromUsers = fromUsers
            .map((u): UserData | undefined => {
              const userResult = u.user_results?.result;
              const id = userResult?.rest_id;
              const username =
                userResult?.core?.screen_name ??
                userResult?.legacy?.screen_name;
              const name =
                userResult?.core?.name ?? userResult?.legacy?.name ?? username;
              if (!id || !username) return undefined;
              return { id, username, name: name ?? username };
            })
            .filter((u): u is UserData => u !== undefined);
        }

        notifications.push(notification);
      }
    }

    return notifications;
  }

  /**
   * Extract the unread sort index from instructions
   */
  private extractUnreadSortIndex(
    instructions: NotificationInstruction[] | undefined
  ): string | undefined {
    for (const instruction of instructions ?? []) {
      if (
        instruction.type === "TimelineMarkEntriesUnreadGreaterThanSortIndex"
      ) {
        return instruction.sort_index;
      }
    }
    return undefined;
  }

  /**
   * Extract cursors from notification timeline instructions
   */
  private extractNotificationCursors(
    instructions: NotificationInstruction[] | undefined
  ): { topCursor?: string; bottomCursor?: string } {
    let topCursor: string | undefined;
    let bottomCursor: string | undefined;

    for (const instruction of instructions ?? []) {
      if (instruction.type !== "TimelineAddEntries") continue;

      for (const entry of instruction.entries ?? []) {
        if (entry.content?.cursorType === "Top" && entry.content.value) {
          topCursor = entry.content.value;
        }
        if (entry.content?.cursorType === "Bottom" && entry.content.value) {
          bottomCursor = entry.content.value;
        }
      }
    }

    return { topCursor, bottomCursor };
  }

  /**
   * Convert a string error to a typed ApiError
   * Analyzes the error message to determine the error type
   */
  private stringErrorToApiError(errorString: string): ApiError {
    const lowerError = errorString.toLowerCase();

    // Check for rate limiting
    if (
      lowerError.includes("429") ||
      lowerError.includes("rate limit") ||
      lowerError.includes("too many requests")
    ) {
      return {
        type: "rate_limit",
        message: "Rate limited by X. Please wait before trying again.",
        statusCode: 429,
        retryAfter: 900, // Default 15 minutes
      };
    }

    // Check for auth errors
    if (
      lowerError.includes("401") ||
      lowerError.includes("403") ||
      lowerError.includes("unauthorized") ||
      lowerError.includes("forbidden") ||
      lowerError.includes("bad authentication")
    ) {
      this.notifySessionExpired();
      return {
        type: "auth_expired",
        message: "Session expired. Please log into x.com and restart xfeed.",
        statusCode: lowerError.includes("401") ? 401 : 403,
      };
    }

    // Check for network errors
    if (
      lowerError.includes("network") ||
      lowerError.includes("enotfound") ||
      lowerError.includes("econnrefused") ||
      lowerError.includes("econnreset") ||
      lowerError.includes("etimedout") ||
      lowerError.includes("fetch failed") ||
      lowerError.includes("socket") ||
      lowerError.includes("timeout") ||
      lowerError.includes("abort")
    ) {
      return {
        type: "network_error",
        message: "Network error. Check your connection and try again.",
      };
    }

    // Check for not found
    if (lowerError.includes("404") || lowerError.includes("not found")) {
      return {
        type: "not_found",
        message: "Content not found or has been deleted.",
        statusCode: 404,
      };
    }

    // Check for service unavailable
    if (
      lowerError.includes("503") ||
      lowerError.includes("502") ||
      lowerError.includes("500") ||
      lowerError.includes("unavailable")
    ) {
      return {
        type: "unavailable",
        message: "X is temporarily unavailable. Please try again later.",
      };
    }

    // Unknown error
    return {
      type: "unknown",
      message: errorString,
    };
  }

  private async getUserByScreenNameQueryIds(): Promise<string[]> {
    const primary = await this.getQueryId("UserByScreenName");
    return Array.from(
      new Set([primary, "7mjxD3-C6BxitPMVQ6w0-Q", "sLVLhk0bGj3MVFEKTdax1w"])
    );
  }

  private buildUserProfileFeatures(): Record<string, boolean> {
    return {
      ...this.buildSearchFeatures(),
      hidden_profile_subscriptions_enabled: true,
      rweb_tipjar_consumption_enabled: true,
      responsive_web_graphql_exclude_directive_enabled: true,
      verified_phone_label_enabled: false,
      subscriptions_verification_info_is_identity_verified_enabled: true,
      subscriptions_verification_info_verified_since_enabled: true,
      highlights_tweets_tab_ui_enabled: true,
      responsive_web_twitter_article_notes_tab_enabled: true,
      subscriptions_feature_can_gift_premium: true,
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      responsive_web_graphql_timeline_navigation_enabled: true,
    };
  }

  /**
   * Get a user profile by screen name (handle without @)
   */
  async getUserByScreenName(
    screenName: string
  ): Promise<import("./types").UserProfileResult> {
    const variables = {
      screen_name: screenName,
      screenName,
      withIdentity: true,
      withSafetyModeUserFields: true,
      withSuperFollowsUserFields: true,
    };

    const features = this.buildUserProfileFeatures();
    const fieldToggles = {
      withAuxiliaryUserLabels: false,
    };

    const tryOnce = async () => {
      let lastError: string | undefined;
      let had404 = false;
      const queryIds = await this.getUserByScreenNameQueryIds();

      for (const queryId of queryIds) {
        const params = new URLSearchParams({
          variables: JSON.stringify(variables),
          features: JSON.stringify(features),
          fieldToggles: JSON.stringify(fieldToggles),
        });
        const url = `${X_API_BASE}/${queryId}/UserByScreenName?${params.toString()}`;

        try {
          const response = await this.fetchWithTimeout(url, {
            method: "GET",
            headers: this.getHeaders(),
          });

          if (response.status === 404) {
            had404 = true;
            lastError = `HTTP ${response.status}`;
            continue;
          }

          if (!response.ok) {
            const text = await response.text();
            return {
              success: false as const,
              error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
              had404,
            };
          }

          const data = (await response.json()) as ProfileResponse;
          const result =
            data.data?.user_result_by_screen_name?.result ??
            data.data?.user?.result;
          if (!result || result.__typename === "UserUnavailable") {
            return {
              success: false as const,
              error:
                data.errors?.map((e) => e.message).join(", ") ||
                "User not found or unavailable",
              had404,
            };
          }

          const user = mapProfile(result);
          if (!user) {
            lastError = "Incomplete user data";
            continue;
          }

          return { success: true as const, user, had404 };
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }

      return {
        success: false as const,
        error: lastError ?? "Unknown error fetching user profile",
        had404,
      };
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true, user: firstAttempt.user };
    }

    if (firstAttempt.had404 && firstAttempt.error === "HTTP 404") {
      this.pageQueryIds.delete("UserByScreenName");
      const page = await this.readFallbackPage({
        type: "profile",
        username: screenName,
      });
      if (page.error) return { success: false, error: page.error };
      for (const { data } of page.results.reverse()) {
        const profile = data.user_result_by_screen_name?.result;
        const user = profile && mapProfile(profile);
        if (user?.username.toLowerCase() === screenName.toLowerCase())
          return { success: true, user };
      }
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true, user: secondAttempt.user };
      }
      return { success: false, error: secondAttempt.error };
    }

    return { success: false, error: firstAttempt.error };
  }

  /**
   * Get tweets from a specific user via REST API
   * Fallback method when GraphQL fails
   */
  private async getUserTweetsViaRest(
    userId: string,
    count: number
  ): Promise<import("./types").UserTweetsResult> {
    const params = new URLSearchParams({
      user_id: userId,
      count: String(count),
      include_rts: "true",
      exclude_replies: "false",
      tweet_mode: "extended",
    });

    const urls = [
      `https://x.com/i/api/1.1/statuses/user_timeline.json?${params.toString()}`,
      `https://api.twitter.com/1.1/statuses/user_timeline.json?${params.toString()}`,
    ];

    let lastError: string | undefined;

    for (const url of urls) {
      try {
        const response = await this.fetchWithTimeout(url, {
          method: "GET",
          headers: this.getHeaders(),
        });

        if (!response.ok) {
          const text = await response.text();
          lastError = `HTTP ${response.status}: ${text.slice(0, 200)}`;
          continue;
        }

        const data = (await response.json()) as Array<{
          id_str?: string;
          full_text?: string;
          text?: string;
          created_at?: string;
          retweet_count?: number;
          favorite_count?: number;
          reply_count?: number;
          conversation_id_str?: string;
          in_reply_to_status_id_str?: string;
          user?: {
            id_str?: string;
            screen_name?: string;
            name?: string;
          };
          extended_entities?: NonNullable<
            GraphqlTweetResult["legacy"]
          >["extended_entities"];
          possibly_sensitive?: boolean;
        }>;

        const tweets: import("./types").TweetData[] = [];
        for (const tweet of data) {
          const id = tweet.id_str;
          const text = tweet.full_text || tweet.text || "";
          const media = extractMedia(tweet);
          if (!id || (!text && !media)) continue;

          tweets.push({
            id,
            text,
            author: {
              username: tweet.user?.screen_name || "",
              name: tweet.user?.name || "",
            },
            authorId: tweet.user?.id_str,
            createdAt: tweet.created_at,
            replyCount: tweet.reply_count,
            retweetCount: tweet.retweet_count,
            likeCount: tweet.favorite_count,
            conversationId: tweet.conversation_id_str,
            inReplyToStatusId: tweet.in_reply_to_status_id_str || undefined,
            media,
          });
        }

        return { success: true, tweets };
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }

    return {
      success: false,
      error: lastError ?? "Unknown error fetching user tweets via REST",
    };
  }

  /**
   * Get tweets from a specific user by their ID
   * @param userId The user's numeric ID
   * @param count Number of tweets to fetch (default 20)
   */
  async getUserTweets(
    userId: string,
    count = 20,
    screenName?: string
  ): Promise<import("./types").UserTweetsResult> {
    const variables = {
      userId,
      count,
      includePromotedContent: false,
      withQuickPromoteEligibilityTweetFields: true,
      withVoice: true,
      withV2Timeline: true,
    };

    const features = this.buildTimelineFeatures();
    const fieldToggles = {
      withArticlePlainText: false,
    };

    const result = await this.fetchTimeline(
      "UserTweets",
      variables,
      features,
      fieldToggles
    );
    if (result.success || !result.error.startsWith("HTTP 404")) return result;
    if (screenName) {
      const page = await this.readFallbackPage({
        type: "profile",
        username: screenName,
      });
      if (page.error) return { success: false, error: page.error };
      for (const { data } of page.results) {
        const instructions = timelineInstructions("UserTweets", data);
        if (instructions)
          return {
            success: true,
            tweets: parseTweetsFromInstructions(
              instructions,
              this.quoteDepth
            ).slice(0, count),
          };
      }
    }
    return this.getUserTweetsViaRest(userId, count);
  }

  /**
   * Get the current user's liked tweets
   * @param count Number of tweets to fetch (default 20)
   */
  async getLikes(count = 20): Promise<import("./types").UserTweetsResult> {
    // Get current user ID first
    const userResult = await this.getCurrentUser();
    if (!userResult.success || !userResult.user) {
      return {
        success: false,
        error: userResult.error ?? "Could not determine current user",
      };
    }

    const variables = {
      userId: userResult.user.id,
      count,
      includePromotedContent: false,
      withClientEventToken: false,
      withBirdwatchNotes: false,
      withVoice: true,
    };

    const features = this.buildTimelineFeatures();

    return this.fetchTimeline("Likes", variables, features);
  }

  /**
   * Get user's tweets and replies (includes reply tweets)
   * @param userId Target user's ID
   * @param count Number of tweets to fetch (default 20)
   * @param screenName Optional screen name for search fallback when GraphQL fails
   *
   * Uses the UserTweetsAndReplies GraphQL endpoint with a search-based
   * fallback (from:screenName) since the GraphQL endpoint is unreliable.
   */
  async getUserReplies(
    userId: string,
    count = 20,
    screenName?: string
  ): Promise<import("./types").UserTweetsResult> {
    const variables = {
      userId,
      count,
      includePromotedContent: true,
      withCommunity: true,
      withVoice: true,
    };

    const features = this.buildSearchFeatures();
    const fieldToggles = {
      withArticlePlainText: false,
    };

    const result = await this.fetchTimeline(
      "UserTweetsAndReplies",
      variables,
      features,
      fieldToggles
    );
    if (result.success || !result.error.startsWith("HTTP 404")) return result;
    return this.getUserRepliesViaSearch(userId, count, screenName);
  }

  /**
   * Fallback for getUserReplies using the search API.
   * Uses provided screenName or resolves it from userId.
   */
  private async getUserRepliesViaSearch(
    userId: string,
    count: number,
    screenName?: string
  ): Promise<import("./types").UserTweetsResult> {
    const name = screenName ?? (await this.resolveScreenName(userId));
    if (!name) {
      return {
        success: false,
        error:
          "Could not resolve userId to screenName for search fallback. Pass screenName to getUserReplies().",
      };
    }

    const searchResult = await this.search(`from:${name}`, count);
    if (!searchResult.success || !searchResult.tweets) {
      return {
        success: false,
        error: searchResult.error ?? "Search fallback failed",
      };
    }

    return { success: true, tweets: searchResult.tweets };
  }

  /**
   * Resolve a userId to a screenName using the UserByRestId GraphQL endpoint.
   */
  private async resolveScreenName(userId: string): Promise<string | null> {
    const queryId = "FJ17ptkJuQAZGWilcySi5w";
    const variables = { userId, withSafetyModeUserFields: true };
    const features = this.buildUserProfileFeatures();

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    });
    const url = `${X_API_BASE}/${queryId}/UserByRestId?${params.toString()}`;

    try {
      const response = await this.fetchWithTimeout(url, {
        method: "GET",
        headers: this.getBaseHeaders(),
      });

      if (!response.ok) {
        return null;
      }

      // biome-ignore lint/suspicious/noExplicitAny: X API response varies
      const data = (await response.json()) as any;
      const result = data?.data?.user?.result;
      return (
        ((result?.legacy?.screen_name ?? result?.core?.screen_name) as
          | string
          | undefined) ?? null
      );
    } catch {
      // Give up
    }

    return null;
  }

  /**
   * Get user's media tweets (photos and videos)
   * @param userId Target user's ID
   * @param count Number of tweets to fetch (default 20)
   */
  async getUserMedia(
    userId: string,
    count = 20
  ): Promise<import("./types").UserTweetsResult> {
    const variables = {
      userId,
      count,
      includePromotedContent: true,
      withClientEventToken: false,
      withBirdwatchNotes: false,
      withVoice: true,
      withV2Timeline: true,
    };

    const features = this.buildTimelineFeatures();
    const fieldToggles = {
      withArticlePlainText: false,
    };

    return this.fetchTimeline("UserMedia", variables, features, fieldToggles);
  }

  /**
   * Get user's highlighted/pinned tweets
   * @param userId Target user's ID
   * @param count Number of tweets to fetch (default 20)
   */
  async getUserHighlights(
    userId: string,
    count = 20
  ): Promise<import("./types").UserTweetsResult> {
    const variables = {
      userId,
      count,
      includePromotedContent: true,
      withVoice: true,
    };

    const features = this.buildTimelineFeatures();
    const fieldToggles = {
      withArticlePlainText: false,
    };

    return this.fetchTimeline(
      "UserHighlightsTweets",
      variables,
      features,
      fieldToggles
    );
  }

  /**
   * Like a tweet (favorite)
   * @param tweetId The ID of the tweet to like
   */
  async likeTweet(tweetId: string): Promise<ActionResult> {
    return this.executeActionMutation("FavoriteTweet", tweetId);
  }

  /**
   * Unlike a tweet (unfavorite)
   * @param tweetId The ID of the tweet to unlike
   */
  async unlikeTweet(tweetId: string): Promise<ActionResult> {
    return this.executeActionMutation("UnfavoriteTweet", tweetId);
  }

  /**
   * Bookmark a tweet
   * @param tweetId The ID of the tweet to bookmark
   */
  async createBookmark(tweetId: string): Promise<ActionResult> {
    return this.executeActionMutation("CreateBookmark", tweetId);
  }

  /**
   * Remove a bookmark
   * @param tweetId The ID of the tweet to unbookmark
   */
  async deleteBookmark(tweetId: string): Promise<ActionResult> {
    return this.executeActionMutation("DeleteBookmark", tweetId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // User Actions (Follow, Mute)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Execute a user action via REST v1.1 endpoint
   * These endpoints use form-urlencoded body and don't require x-client-transaction-id
   */
  private async executeUserAction(
    endpoint: string,
    userId: string
  ): Promise<ActionResult> {
    try {
      const response = await this.fetchWithTimeout(endpoint, {
        method: "POST",
        headers: {
          ...this.getBaseHeaders(),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `user_id=${userId}`,
      });

      if (!response.ok) {
        const text = await response.text();
        try {
          const json = JSON.parse(text) as {
            errors?: Array<{ message: string; code?: number }>;
          };
          if (json.errors && json.errors.length > 0) {
            return {
              success: false,
              error: json.errors.map((e) => e.message).join(", "),
            };
          }
        } catch {
          // Not JSON, use raw text
        }
        return {
          success: false,
          error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Follow a user
   * @param userId The ID of the user to follow
   */
  async followUser(userId: string): Promise<ActionResult> {
    return this.executeUserAction(X_FRIENDSHIPS_CREATE_URL, userId);
  }

  /**
   * Unfollow a user
   * @param userId The ID of the user to unfollow
   */
  async unfollowUser(userId: string): Promise<ActionResult> {
    return this.executeUserAction(X_FRIENDSHIPS_DESTROY_URL, userId);
  }

  /**
   * Mute a user
   * @param userId The ID of the user to mute
   */
  async muteUser(userId: string): Promise<ActionResult> {
    return this.executeUserAction(X_MUTES_CREATE_URL, userId);
  }

  /**
   * Unmute a user
   * @param userId The ID of the user to unmute
   */
  async unmuteUser(userId: string): Promise<ActionResult> {
    return this.executeUserAction(X_MUTES_DESTROY_URL, userId);
  }

  /**
   * Get the authenticated user's bookmark folders
   */
  async getBookmarkFolders(): Promise<import("./types").BookmarkFoldersResult> {
    const variables = { count: 100 };
    const features = this.buildBookmarksFeatures();

    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    });

    const tryOnce = async () => {
      let lastError: string | undefined;
      let had404 = false;
      const queryId = await this.getQueryId("BookmarkFoldersSlice");

      const url = `${X_API_BASE}/${queryId}/BookmarkFoldersSlice?${params.toString()}`;

      try {
        const response = await this.fetchWithTimeout(url, {
          method: "GET",
          headers: this.getHeaders(),
        });

        if (response.status === 404) {
          had404 = true;
          lastError = `HTTP ${response.status}`;
          return {
            success: false as const,
            error: lastError,
            had404,
          };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false as const,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
            had404,
          };
        }

        const data = (await response.json()) as {
          data?: {
            viewer?: {
              user_results?: {
                result?: {
                  bookmark_collections_slice?: {
                    items?: Array<{
                      id?: string;
                      name?: string;
                    }>;
                  };
                };
              };
            };
          };
          errors?: Array<{ message: string }>;
        };

        const items =
          data.data?.viewer?.user_results?.result?.bookmark_collections_slice
            ?.items;

        // Only fail on errors if there's no usable data (partial errors are OK)
        if (data.errors && data.errors.length > 0 && !items) {
          return {
            success: false as const,
            error: data.errors.map((e) => e.message).join(", "),
            had404,
          };
        }
        const folders: import("./types").BookmarkFolder[] = (items ?? [])
          .filter((item) => item.id && item.name)
          .map((item) => ({
            id: item.id as string,
            name: item.name as string,
          }));

        return { success: true as const, folders, had404 };
      } catch (error) {
        return {
          success: false as const,
          error: error instanceof Error ? error.message : String(error),
          had404,
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true, folders: firstAttempt.folders };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true, folders: secondAttempt.folders };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }

  /**
   * Move a bookmarked tweet to a specific folder
   * @param tweetId The ID of the tweet to move
   * @param folderId The ID of the target folder (bookmark_collection_id)
   */
  async moveBookmarkToFolder(
    tweetId: string,
    folderId: string
  ): Promise<ActionResult> {
    await this.ensureClientUserId();

    const variables = {
      tweet_id: tweetId,
      bookmark_collection_id: folderId,
    };

    const tryOnce = async (): Promise<ActionResult & { had404?: boolean }> => {
      const queryId = await this.getQueryId("bookmarkTweetToFolder");
      const path = `/i/api/graphql/${queryId}/bookmarkTweetToFolder`;
      const url = `https://x.com${path}`;

      // Generate proper transaction ID for this specific request
      const transactionId = await this.generateTransactionId("POST", path);

      try {
        const headers = {
          ...this.getHeaders(),
          "x-client-transaction-id": transactionId,
        };

        const response = await this.fetchWithTimeout(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ variables, queryId }),
        });

        if (response.status === 404) {
          return { success: false, error: "HTTP 404", had404: true };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: Record<string, unknown>;
          errors?: Array<{ message: string; code?: number }>;
        };

        if (data.errors && data.errors.length > 0) {
          return {
            success: false,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }

  /**
   * Create a new bookmark folder
   * @param name The name for the new folder (max 25 characters)
   */
  async createBookmarkFolder(
    name: string
  ): Promise<BookmarkFolderMutationResult> {
    await this.ensureClientUserId();

    const variables = { name };

    const tryOnce = async (): Promise<
      BookmarkFolderMutationResult & { had404?: boolean }
    > => {
      const queryId = await this.getQueryId("createBookmarkFolder");
      const path = `/i/api/graphql/${queryId}/createBookmarkFolder`;
      const url = `https://x.com${path}`;

      const transactionId = await this.generateTransactionId("POST", path);

      try {
        const headers = {
          ...this.getHeaders(),
          "x-client-transaction-id": transactionId,
        };

        const response = await this.fetchWithTimeout(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ variables, queryId }),
        });

        if (response.status === 404) {
          return { success: false, error: "HTTP 404", had404: true };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: {
            bookmark_collection_create?: {
              id?: string;
              name?: string;
            };
          };
          errors?: Array<{ message: string; code?: number }>;
        };

        if (data.errors && data.errors.length > 0) {
          return {
            success: false,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        const created = data.data?.bookmark_collection_create;
        if (created?.id && created?.name) {
          return {
            success: true,
            folder: { id: created.id, name: created.name },
          };
        }

        return { success: false, error: "Invalid response structure" };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true, folder: firstAttempt.folder };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true, folder: secondAttempt.folder };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }

  /**
   * Delete a bookmark folder
   * @param folderId The ID of the folder to delete (bookmark_collection_id)
   */
  async deleteBookmarkFolder(folderId: string): Promise<ActionResult> {
    await this.ensureClientUserId();

    const variables = { bookmark_collection_id: folderId };

    const tryOnce = async (): Promise<ActionResult & { had404?: boolean }> => {
      const queryId = await this.getQueryId("DeleteBookmarkFolder");
      const path = `/i/api/graphql/${queryId}/DeleteBookmarkFolder`;
      const url = `https://x.com${path}`;

      const transactionId = await this.generateTransactionId("POST", path);

      try {
        const headers = {
          ...this.getHeaders(),
          "x-client-transaction-id": transactionId,
        };

        const response = await this.fetchWithTimeout(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ variables, queryId }),
        });

        if (response.status === 404) {
          return { success: false, error: "HTTP 404", had404: true };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: { bookmark_collection_delete?: string };
          errors?: Array<{ message: string; code?: number }>;
        };

        if (data.errors && data.errors.length > 0) {
          return {
            success: false,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        if (data.data?.bookmark_collection_delete === "Done") {
          return { success: true };
        }

        return { success: false, error: "Delete operation failed" };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }

  /**
   * Edit a bookmark folder's name
   * @param folderId The ID of the folder to edit (bookmark_collection_id)
   * @param name The new name for the folder (max 25 characters)
   */
  async editBookmarkFolder(
    folderId: string,
    name: string
  ): Promise<BookmarkFolderMutationResult> {
    await this.ensureClientUserId();

    const variables = { bookmark_collection_id: folderId, name };

    const tryOnce = async (): Promise<
      BookmarkFolderMutationResult & { had404?: boolean }
    > => {
      const queryId = await this.getQueryId("EditBookmarkFolder");
      const path = `/i/api/graphql/${queryId}/EditBookmarkFolder`;
      const url = `https://x.com${path}`;

      const transactionId = await this.generateTransactionId("POST", path);

      try {
        const headers = {
          ...this.getHeaders(),
          "x-client-transaction-id": transactionId,
        };

        const response = await this.fetchWithTimeout(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ variables, queryId }),
        });

        if (response.status === 404) {
          return { success: false, error: "HTTP 404", had404: true };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: {
            bookmark_collection_update?: {
              id?: string;
              name?: string;
            };
          };
          errors?: Array<{ message: string; code?: number }>;
        };

        if (data.errors && data.errors.length > 0) {
          return {
            success: false,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        const updated = data.data?.bookmark_collection_update;
        if (updated?.id && updated?.name) {
          return {
            success: true,
            folder: { id: updated.id, name: updated.name },
          };
        }

        return { success: false, error: "Invalid response structure" };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true, folder: firstAttempt.folder };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true, folder: secondAttempt.folder };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }

  /**
   * Execute a simple action mutation (like, bookmark, etc.)
   * These mutations take only a tweet_id and return a simple success/error response.
   * Note: No features object - X's action mutations only need variables and queryId.
   */
  private async executeActionMutation(
    operationName: OperationName,
    tweetId: string
  ): Promise<ActionResult> {
    await this.ensureClientUserId();

    const variables = { tweet_id: tweetId };

    const tryOnce = async (): Promise<ActionResult & { had404?: boolean }> => {
      const queryId = await this.getQueryId(operationName);
      const path = `/i/api/graphql/${queryId}/${operationName}`;
      const url = `https://x.com${path}`;

      // Generate proper transaction ID for this specific request
      const transactionId = await this.generateTransactionId("POST", path);

      try {
        const headers = {
          ...this.getHeaders(),
          "x-client-transaction-id": transactionId,
        };

        const response = await this.fetchWithTimeout(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ variables, queryId }),
        });

        if (response.status === 404) {
          return { success: false, error: "HTTP 404", had404: true };
        }

        if (!response.ok) {
          const text = await response.text();
          return {
            success: false,
            error: `HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }

        const data = (await response.json()) as {
          data?: Record<string, unknown>;
          errors?: Array<{ message: string; code?: number }>;
        };

        if (data.errors && data.errors.length > 0) {
          return {
            success: false,
            error: data.errors.map((e) => e.message).join(", "),
          };
        }

        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const firstAttempt = await tryOnce();
    if (firstAttempt.success) {
      return { success: true };
    }

    if (firstAttempt.had404) {
      await this.refreshQueryIds();
      const secondAttempt = await tryOnce();
      if (secondAttempt.success) {
        return { success: true };
      }
      return { success: false, error: secondAttempt.error ?? "Unknown error" };
    }

    return { success: false, error: firstAttempt.error ?? "Unknown error" };
  }
}

// Re-export types for convenience
export type {
  ActionResult,
  BookmarkFolder,
  BookmarkFoldersResult,
  CreateTweetResponse,
  CurrentUserResult,
  GetTweetResult,
  GraphqlTweetResult,
  OperationName,
  SearchResult,
  TimelineResult,
  TweetData,
  TweetResult,
  XClientOptions,
  UploadMediaResult,
  UserProfileData,
  UserProfileResult,
  UserTweetsResult,
} from "./types";
