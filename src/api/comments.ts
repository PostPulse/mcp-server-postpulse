/**
 * A comment as returned by `/v1/comments`. In the API a "post" is one item of a posting schedule: its `postId` is the
 * item (postEntryId in this server) and `scheduleId` is the whole post (postId in this server).
 */
export interface ApiComment {
    id: number;
    postId: number;
    scheduleId: number;
    accountId: number;
    platform: string;
    text: string;
    status: string;
    platformCommentIdentifier?: string | null;
    errorMessage?: string | null;
    errorKind?: string | null;
    createdTime: string;
}

/** A comment under the names the other tools of this server use for the post and its items. */
export interface CommentDetails {
    commentId: number;
    postId: number;
    postEntryId: number;
    accountId: number;
    platform: string;
    text: string;
    status: string;
    platformCommentId?: string;
    error?: string;
    errorKind?: string;
    createdTime: string;
}

export function toCommentDetails(comment: ApiComment): CommentDetails {
    return {
        commentId: comment.id,
        postId: comment.scheduleId,
        postEntryId: comment.postId,
        accountId: comment.accountId,
        platform: comment.platform,
        text: comment.text,
        status: comment.status,
        platformCommentId: comment.platformCommentIdentifier ?? undefined,
        error: comment.errorMessage ?? undefined,
        errorKind: comment.errorKind ?? undefined,
        createdTime: comment.createdTime,
    };
}
