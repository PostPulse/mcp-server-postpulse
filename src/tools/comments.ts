import { z } from 'zod';
import { AxiosInstance } from 'axios';
import { createApiClient } from '../api/client';
import { ApiPost, describeItems } from '../api/posts';
import { ApiComment, CommentDetails, toCommentDetails } from '../api/comments';

const postIdInput = z.coerce.number().int().positive().describe('The post id from schedule_post, list_posts or get_post');

export const addCommentTool = {
    name: 'add_comment',
    description: 'Add a comment under one of the user\'s posts, written by the account the post is published from. Comments are supported on LinkedIn; for another platform the API\'s answer says whether it supports them. The post may be published, scheduled or a draft. A comment to a post that is not published yet waits for it and goes out by itself a few seconds after the post does, so add_comment can follow schedule_post at once, with the postId and postEntryId from its result. A comment on a published post goes out within seconds. A published comment is deleted on the platform by delete_comment with deleteFromPlatform: true, where the platform supports it. If the post fails, its waiting comments fail too; a failed comment leaves the post as it is. The result is the comment with its commentId and status, as list_comments shows it. A refusal of the API (e.g. the platform has no comments, the text is too long for it, the post was not published) comes back with its reason, and then no comment is added.',
    inputSchema: z.object({
        postId: postIdInput,
        postEntryId: z.coerce.number().int().positive().optional().describe('The item to comment on: postEntryId from schedule_post, or the id of an entry in publications[].posts[] of get_post. Not needed when the post has a single item'),
        text: z.string().describe('The text of the comment, e.g. a link. The platform\'s length limit applies'),
    }),
};

export const listCommentsTool = {
    name: 'list_comments',
    description: 'List the comments added through PostPulse under a post, in the order they were added; comments other people left on the platform are not listed. Each has commentId (for delete_comment), postId, postEntryId (the item it is under), accountId, platform, text, status, platformCommentId once it is published, error and errorKind if it failed, and createdTime. Status SCHEDULED: waits for its post to be published, or for its turn right after that; IN_PROGRESS: being published; COMPLETED: published; FAILED: not published, error says why. Without postEntryId, the comments under all items of the post are listed.',
    inputSchema: z.object({
        postId: postIdInput,
        postEntryId: z.coerce.number().int().positive().optional().describe('Only the comments under this item: postEntryId from schedule_post, or the id of an entry in publications[].posts[] of get_post'),
    }),
};

export const deleteCommentTool = {
    name: 'delete_comment',
    description: 'Delete a comment. By default it is deleted from PostPulse only: one that is not published yet, so it never goes out, or a failed one. A published comment is then refused with error code comment_published and stays on the platform. deleteFromPlatform: true also deletes a published comment on the social network, and then from PostPulse. This cannot be undone: tell the user which comment will be deleted and get their confirmation first. A comment that is not on the platform is deleted from PostPulse either way. Error code platform_deletion_not_supported means PostPulse cannot delete comments on that platform and nothing was deleted: the user can delete it on the platform itself. Error code platform_deletion_failed means the platform did not delete it, nothing was deleted in PostPulse, and retrying is safe. Error code comment_in_progress means it is being published right now and nothing changed; list_comments shows the outcome within a minute.',
    inputSchema: z.object({
        commentId: z.coerce.number().int().positive().describe('commentId from add_comment or list_comments'),
        // Not coerced: z.coerce.boolean() turns the string "false" into true, which would delete the comment on the platform.
        deleteFromPlatform: z.boolean().optional().describe('Also delete the published comment on the social network. Default: false'),
    }),
};

function errorResult(text: string) {
    return { content: [{ type: 'text' as const, text }], isError: true };
}

function apiErrorText(error: any): string {
    return `Error: ${error.message} ${error.response?.data ? JSON.stringify(error.response.data) : ''}`;
}

function clientOf(extra: any): AxiosInstance {
    return createApiClient((extra as any)?.authInfo?.token || '');
}

/** The post with the ids of its items: the API's own "posts", publications[].posts[].id. */
async function readPost(client: AxiosInstance, postId: number): Promise<{ post: ApiPost; itemIds: number[] }> {
    const post = (await client.get<ApiPost>(`/v1/posts/${postId}`)).data;
    return { post, itemIds: (post.publications ?? []).flatMap((pub) => (pub.posts ?? []).map((p) => p.id)) };
}

export async function handleAddComment(
    { postId, postEntryId, text }: { postId: number; postEntryId?: number; text: string },
    extra: any,
) {
    if (text.trim() === '') {
        return errorResult('Error: text is empty.');
    }
    const client = clientOf(extra);

    // A comment without postEntryId is for a post with a single item. On a larger post the comment could land under
    // the wrong account or chat, so the agent gets the list of items instead.
    let itemId = postEntryId;
    if (itemId === undefined) {
        let post: ApiPost;
        let itemIds: number[];
        try {
            ({ post, itemIds } = await readPost(client, postId));
        } catch (error: any) {
            return errorResult(apiErrorText(error));
        }
        if (itemIds.length !== 1) {
            return errorResult(itemIds.length === 0
                ? `Error: post ${postId} has no items to comment on.`
                : `Error: post ${postId} has ${itemIds.length} items, so add_comment needs the postEntryId of the item the comment is for. No comment was added. The items:\n${describeItems(post)}`);
        }
        itemId = itemIds[0];
    }

    let comment: CommentDetails;
    try {
        comment = toCommentDetails((await client.post<ApiComment>('/v1/comments', { postId: itemId, text })).data);
    } catch (error: any) {
        return errorResult(apiErrorText(error));
    }
    const lines = [comment.status === 'SCHEDULED'
        ? `Comment ${comment.commentId} added. It goes out a few seconds after its post is published, at once if the post is published already. list_comments shows its status.`
        : `Comment ${comment.commentId} added with status ${comment.status}.`];
    // Only postEntryId reaches the API, so an item of another post is not refused: the comment is already there.
    if (comment.postId !== postId) {
        lines.push(`Note: postEntryId ${itemId} is an item of post ${comment.postId}, not of post ${postId}, so the comment is under post ${comment.postId}. delete_comment deletes it; once it is published, that takes deleteFromPlatform: true.`);
    }
    lines.push(JSON.stringify(comment, null, 2));
    return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
}

export async function handleListComments(
    { postId, postEntryId }: { postId: number; postEntryId?: number },
    extra: any,
) {
    const client = clientOf(extra);
    const comments: CommentDetails[] = [];
    try {
        // The API lists the comments of one item, so a whole post takes one request per item.
        const itemIds = postEntryId !== undefined ? [postEntryId] : (await readPost(client, postId)).itemIds;
        for (const id of itemIds) {
            const response = await client.get<ApiComment[]>('/v1/comments', { params: { postId: id } });
            comments.push(...response.data.map(toCommentDetails));
        }
    } catch (error: any) {
        return errorResult(apiErrorText(error));
    }
    if (comments.length === 0) {
        const where = postEntryId !== undefined ? `item ${postEntryId}` : `post ${postId}`;
        return { content: [{ type: 'text' as const, text: `No comments were added through PostPulse under ${where}.` }] };
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(comments, null, 2) }] };
}

export async function handleDeleteComment(
    { commentId, deleteFromPlatform }: { commentId: number; deleteFromPlatform?: boolean },
    extra: any,
) {
    const client = clientOf(extra);
    // Without the flag the API refuses a published comment, so a success means it was never on the platform. With it,
    // a waiting comment is deleted the same way as a published one, and 204 does not say which one it was.
    const text = deleteFromPlatform
        ? `Comment ${commentId} is deleted from PostPulse, and from the platform if it was published there.`
        : `Comment ${commentId} is deleted from PostPulse. It was not published on the platform, and now it will not be.`;
    try {
        await client.delete(`/v1/comments/${commentId}`, { params: { deleteFromPlatform } });
        return { content: [{ type: 'text' as const, text }] };
    } catch (error: any) {
        return errorResult(apiErrorText(error));
    }
}
