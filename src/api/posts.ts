/** A post item as returned by `GET /v1/posts` (only the fields this server reads). */
export interface ApiPostListItem {
    id: number;
    content?: string;
    overallStatus: string;
    scheduledTime?: string;
    platforms?: string[];
}

/** A post as returned by `GET /v1/posts/{id}` (only the fields this server reads). */
export interface ApiPost {
    id: number;
    overallStatus: string;
    scheduledTime?: string;
    publications?: ApiPublication[];
}

interface ApiPublication {
    id: number;
    socialMediaAccountId: number;
    accountUsername?: string;
    platformName: string;
    status: string;
    posts?: ApiPublishedPost[];
}

interface ApiPublishedPost {
    id: number;
    chatId?: string;
    platformPostIdentifier?: string;
    permalink?: string;
    errorMessage?: string;
    content?: string;
    // `path` is the same key upload_media returns; the API's own `key` is only its last segment.
    media?: Array<{ path?: string; filename?: string; contentType?: string }>;
    thumbnail?: { path?: string };
    metrics?: ApiMetrics;
}

/**
 * Body of `PATCH /v1/posts/{id}`. Whatever is left out stays as it is. `attachmentPaths` replaces all attachments of
 * that post item, and replacing them without `thumbnailPath` drops the cover. Removing is explicit: `clearContent` and
 * `removeAttachments`, because an empty `content` or `attachmentPaths` is what a client sends for an unfilled field.
 */
export interface ApiPostPatch {
    scheduledTime?: string;
    posts?: Array<{
        id: number;
        content?: string;
        clearContent?: boolean;
        attachmentPaths?: string[];
        removeAttachments?: boolean;
        thumbnailPath?: string;
    }>;
}

interface ApiMetrics {
    impressions?: number;
    engagements?: number;
    likes?: number;
    shares?: number;
    comments?: number;
    profileClicks?: number;
    lastUpdatedTime?: string;
    // The platform's own fields, passed through as is: keys vary by platform and post type.
    platformAnalytics?: Record<string, unknown> | null;
}

const SNIPPET_LENGTH = 80;

/** One line per item of the post, so the agent can pick the postEntryId without another call. */
export function describeItems(post: ApiPost): string {
    return (post.publications ?? []).flatMap((pub) => (pub.posts ?? []).map((p) => {
        const account = pub.accountUsername ? ` @${pub.accountUsername}` : '';
        const chat = p.chatId ? `, chat ${p.chatId}` : '';
        const text = p.content
            ? `, text "${p.content.length > SNIPPET_LENGTH ? `${p.content.slice(0, SNIPPET_LENGTH)}...` : p.content}"`
            : '';
        return `- postEntryId ${p.id}: ${pub.platformName}${account} (accountId ${pub.socialMediaAccountId})${chat}${text}`;
    })).join('\n');
}

/** Compact view of a post in a list: one row per post, across all its platforms. */
export interface PostSummary {
    id: number;
    status: string;
    scheduledTime?: string;
    platforms: string[];
    content?: string;
}

/**
 * A post with its outcome on each account. Media are summarised without their URLs: those are short-lived
 * presigned links of no use in a chat.
 */
export interface PostDetails {
    id: number;
    status: string;
    scheduledTime?: string;
    publications: Array<{
        publicationId: number;
        accountId: number;
        platform: string;
        username?: string;
        status: string;
        posts: Array<{
            id: number;
            url?: string;
            platformPostId?: string;
            chatId?: string;
            content?: string;
            error?: string;
            media: Array<{ key?: string; filename?: string; contentType?: string }>;
            // Media key of the cover image, when one is set.
            thumbnail?: string;
            metrics?: ApiMetrics;
        }>;
    }>;
}

export function toPostSummary(post: ApiPostListItem): PostSummary {
    return {
        id: post.id,
        status: post.overallStatus,
        scheduledTime: post.scheduledTime,
        platforms: post.platforms ?? [],
        content: post.content,
    };
}

export function toPostDetails(post: ApiPost): PostDetails {
    return {
        id: post.id,
        status: post.overallStatus,
        scheduledTime: post.scheduledTime,
        publications: (post.publications ?? []).map((pub) => ({
            publicationId: pub.id,
            accountId: pub.socialMediaAccountId,
            platform: pub.platformName,
            username: pub.accountUsername,
            status: pub.status,
            posts: (pub.posts ?? []).map((p) => ({
                id: p.id,
                url: p.permalink,
                platformPostId: p.platformPostIdentifier,
                chatId: p.chatId,
                content: p.content,
                error: p.errorMessage,
                media: (p.media ?? []).map((m) => ({ key: m.path, filename: m.filename, contentType: m.contentType })),
                thumbnail: p.thumbnail?.path,
                metrics: p.metrics,
            })),
        })),
    };
}
