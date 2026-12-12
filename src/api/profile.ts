import type { UserProfileData } from "./types";

interface ProfileLinks {
  url?: { urls?: Array<{ expanded_url?: string }> };
}

/** Legacy GraphQL profiles colocate fields under legacy. Current Relay
 * responses split them across core, avatar, banner and relationship objects. */
interface ProfileResult {
  __typename?: string;
  rest_id?: string;
  id?: string;
  is_blue_verified?: boolean;
  core?: { screen_name?: string; name?: string; created_at_ms?: number };
  avatar?: { image_url?: string };
  banner?: { image_url?: string };
  profile_bio?: { description?: string; entities?: ProfileLinks };
  location?: { location?: string };
  verification?: { is_blue_verified?: boolean };
  relationship_counts?: { followers?: number; following?: number };
  relationship_perspectives?: { following?: boolean; muting?: boolean };
  legacy?: {
    screen_name?: string;
    name?: string;
    description?: string;
    followers_count?: number;
    friends_count?: number;
    profile_image_url_https?: string;
    profile_banner_url?: string;
    location?: string;
    created_at?: string;
    url?: string;
    following?: boolean;
    muting?: boolean;
    entities?: ProfileLinks;
  };
}

export interface ProfileResponse {
  data?: {
    user?: { result?: ProfileResult };
    user_result_by_screen_name?: { result?: ProfileResult };
  };
  errors?: Array<{ message: string }>;
}

export function mapProfile(result: ProfileResult): UserProfileData | undefined {
  const { legacy, core } = result;
  const username = core?.screen_name ?? legacy?.screen_name;
  const name = core?.name ?? legacy?.name;
  const id = result.rest_id ?? result.id;
  if (!id || !username || !name) return;
  const avatar = result.avatar?.image_url ?? legacy?.profile_image_url_https;
  const date = new Date(core?.created_at_ms ?? Number.NaN);
  return {
    id,
    username,
    name,
    description: result.profile_bio?.description ?? legacy?.description,
    followersCount:
      result.relationship_counts?.followers ?? legacy?.followers_count,
    followingCount:
      result.relationship_counts?.following ?? legacy?.friends_count,
    isBlueVerified:
      result.verification?.is_blue_verified ?? result.is_blue_verified,
    profileImageUrl: avatar?.replace(
      /_normal\.(jpg|jpeg|png|gif|webp)/i,
      "_400x400.$1"
    ),
    bannerImageUrl: result.banner?.image_url ?? legacy?.profile_banner_url,
    location: result.location?.location ?? legacy?.location,
    websiteUrl:
      result.profile_bio?.entities?.url?.urls?.[0]?.expanded_url ??
      legacy?.entities?.url?.urls?.[0]?.expanded_url ??
      legacy?.url,
    createdAt: Number.isFinite(date.getTime())
      ? date.toISOString()
      : legacy?.created_at,
    following:
      result.relationship_perspectives?.following ?? legacy?.following ?? false,
    muting: result.relationship_perspectives?.muting ?? legacy?.muting ?? false,
  };
}
