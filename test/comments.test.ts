import assert from 'node:assert/strict';
import * as clientModule from '../src/api/client';
import {
    addCommentTool,
    deleteCommentTool,
    handleAddComment,
    handleDeleteComment,
    handleListComments,
    listCommentsTool,
} from '../src/tools/comments';

let calls: Array<{ method: string; url: string; params?: any; body?: any }> = [];
let posts: Record<string, any> = {};
// Comments of each item, by the item id the API calls postId.
let commentsByItem: Record<number, any[]> = {};
// Which post (schedule) each item belongs to, as the API reports it in scheduleId.
let scheduleOfItem: Record<number, number> = {};
let failures: Record<string, { status: number; data: any }> = {};
// Status of a comment the API creates.
let createdStatus = 'SCHEDULED';

function httpError(status: number, data: any) {
    return Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });
}

function failIfAsked(key: string) {
    const failure = failures[key];
    if (failure) throw httpError(failure.status, failure.data);
}

function apiComment(id: number, itemId: number, text: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        postId: itemId,
        scheduleId: scheduleOfItem[itemId],
        accountId: 1706,
        platform: 'LINKEDIN',
        text,
        status: 'SCHEDULED',
        platformCommentIdentifier: null,
        errorMessage: null,
        errorKind: null,
        createdTime: '2026-12-02T10:00:00Z',
        ...extra,
    };
}

(clientModule as any).createApiClient = () => ({
    get: async (url: string, config?: { params?: any }) => {
        calls.push({ method: 'GET', url, ...(config?.params && { params: config.params }) });
        if (url === '/v1/comments') {
            failIfAsked(`GET comments ${config?.params?.postId}`);
            return { data: commentsByItem[config?.params?.postId] ?? [] };
        }
        failIfAsked(`GET ${url}`);
        if (url in posts) return { data: posts[url] };
        throw httpError(404, { error: 'Posting schedule not found' });
    },
    post: async (url: string, body: any) => {
        calls.push({ method: 'POST', url, body });
        failIfAsked('POST');
        return { data: apiComment(51, body.postId, body.text, { status: createdStatus }) };
    },
    delete: async (url: string, config?: { params?: any }) => {
        calls.push({ method: 'DELETE', url, params: config?.params });
        failIfAsked('DELETE');
        return { data: '' };
    },
});

// One item: a LinkedIn post.
const single = {
    id: 555,
    overallStatus: 'SCHEDULED',
    publications: [{
        id: 50, socialMediaAccountId: 1706, accountUsername: 'jane', platformName: 'LINKEDIN', status: 'SCHEDULED',
        posts: [{ id: 7001, content: 'New product is out' }],
    }],
};

// Three items: LinkedIn, and Telegram to two chats.
const several = {
    id: 556,
    overallStatus: 'SCHEDULED',
    publications: [
        {
            id: 60, socialMediaAccountId: 1706, accountUsername: 'jane', platformName: 'LINKEDIN', status: 'SCHEDULED',
            posts: [{ id: 7101, content: 'LinkedIn text' }],
        },
        {
            id: 61, socialMediaAccountId: 2139, platformName: 'TELEGRAM', status: 'SCHEDULED',
            posts: [{ id: 7102, chatId: '-1001', content: 'Telegram text' }, { id: 7103, chatId: '-1002' }],
        },
    ],
};

const empty = { id: 557, overallStatus: 'SCHEDULED', publications: [] };

function reset() {
    calls = [];
    failures = {};
    createdStatus = 'SCHEDULED';
    posts = { '/v1/posts/555': single, '/v1/posts/556': several, '/v1/posts/557': empty };
    scheduleOfItem = { 7001: 555, 7101: 556, 7102: 556, 7103: 556, 9001: 900 };
    commentsByItem = {};
}

function textOf(result: any): string {
    return result.content[0].text;
}

/** The JSON that follows the sentences of an add_comment answer. */
function commentOf(result: any): any {
    const text = textOf(result);
    return JSON.parse(text.slice(text.indexOf('{')));
}

const tests: Array<[string, () => Promise<void>]> = [
    ['add_comment with postEntryId: one POST with the item id as the API\'s postId, no read of the post', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 555, postEntryId: 7001, text: 'Order here: https://example.com' }, {});
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls, [
            { method: 'POST', url: '/v1/comments', body: { postId: 7001, text: 'Order here: https://example.com' } },
        ]);
    }],
    ['add_comment answers with the comment under this server\'s names, without the API\'s nulls', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 555, postEntryId: 7001, text: 'Link' }, {});
        assert.match(textOf(result), /^Comment 51 added\. It goes out a few seconds after its post is published, at once if the post is published already\./);
        assert.doesNotMatch(textOf(result), /Note:/);
        assert.deepEqual(commentOf(result), {
            commentId: 51,
            postId: 555,
            postEntryId: 7001,
            accountId: 1706,
            platform: 'LINKEDIN',
            text: 'Link',
            status: 'SCHEDULED',
            createdTime: '2026-12-02T10:00:00Z',
        });
    }],
    ['add_comment: a comment created in another status is not promised to go out', async () => {
        reset();
        createdStatus = 'FAILED';
        const result: any = await handleAddComment({ postId: 555, postEntryId: 7001, text: 'Link' }, {});
        assert.match(textOf(result), /^Comment 51 added with status FAILED\.\n/);
        assert.doesNotMatch(textOf(result), /goes out/);
    }],
    ['add_comment without postEntryId on a post with one item: reads the post, comments on that item', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 555, text: 'Link' }, {});
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls, [
            { method: 'GET', url: '/v1/posts/555' },
            { method: 'POST', url: '/v1/comments', body: { postId: 7001, text: 'Link' } },
        ]);
    }],
    ['add_comment without postEntryId on a post with several items: lists them, adds nothing', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 556, text: 'Link' }, {});
        assert.equal(result.isError, true);
        assert.equal(textOf(result), 'Error: post 556 has 3 items, so add_comment needs the postEntryId of the item the comment is for. No comment was added. The items:\n'
            + '- postEntryId 7101: LINKEDIN @jane (accountId 1706), text "LinkedIn text"\n'
            + '- postEntryId 7102: TELEGRAM (accountId 2139), chat -1001, text "Telegram text"\n'
            + '- postEntryId 7103: TELEGRAM (accountId 2139), chat -1002');
        assert.deepEqual(calls.filter((c) => c.method === 'POST'), []);
    }],
    ['add_comment with the postEntryId of one of several items comments on that item only', async () => {
        reset();
        await handleAddComment({ postId: 556, postEntryId: 7102, text: 'Link' }, {});
        assert.deepEqual(calls, [{ method: 'POST', url: '/v1/comments', body: { postId: 7102, text: 'Link' } }]);
    }],
    ['add_comment on a post without items: an error, nothing added', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 557, text: 'Link' }, {});
        assert.equal(result.isError, true);
        assert.equal(textOf(result), 'Error: post 557 has no items to comment on.');
        assert.deepEqual(calls.filter((c) => c.method === 'POST'), []);
    }],
    ['add_comment on a post that cannot be read: the API error, nothing added', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 404, text: 'Link' }, {});
        assert.equal(result.isError, true);
        assert.match(textOf(result), /status code 404.*Posting schedule not found/);
        assert.deepEqual(calls.filter((c) => c.method === 'POST'), []);
    }],
    ['add_comment: refusals of the API reach the agent word for word', async () => {
        const refusals = [
            { status: 400, data: { error: 'Comments are not supported on YouTube' } },
            { status: 400, data: { error: 'LinkedIn comment should be less than or equal 1250 characters' } },
            { status: 400, data: { error: 'Post 7001 was not published, so it can\'t be commented on' } },
            { status: 400, data: { error: 'Post 7001 already has 10 comments' } },
            { status: 404, data: { error: 'Post 9821 not found. Pass the id of a post (publications[].posts[].id), not of a schedule' } },
        ];
        for (const refusal of refusals) {
            reset();
            failures.POST = refusal;
            const result: any = await handleAddComment({ postId: 555, postEntryId: 7001, text: 'Link' }, {});
            assert.equal(result.isError, true);
            assert.equal(textOf(result), `Error: Request failed with status code ${refusal.status} ${JSON.stringify(refusal.data)}`);
        }
    }],
    ['add_comment: an empty or blank text is refused before any call', async () => {
        for (const text of ['', '   \n']) {
            reset();
            const result: any = await handleAddComment({ postId: 555, postEntryId: 7001, text }, {});
            assert.equal(result.isError, true);
            assert.equal(textOf(result), 'Error: text is empty.');
            assert.deepEqual(calls, []);
        }
    }],
    ['add_comment: a postEntryId of another post is reported, the comment is not hidden', async () => {
        reset();
        const result: any = await handleAddComment({ postId: 555, postEntryId: 9001, text: 'Link' }, {});
        assert.equal(result.isError, undefined);
        assert.match(textOf(result), /Note: postEntryId 9001 is an item of post 900, not of post 555, so the comment is under post 900\. delete_comment deletes it; once it is published, that takes deleteFromPlatform: true\./);
        assert.equal(commentOf(result).postId, 900);
    }],
    ['list_comments with postEntryId: one GET of that item, comments under this server\'s names', async () => {
        reset();
        commentsByItem[7001] = [
            apiComment(51, 7001, 'First', { status: 'COMPLETED', platformCommentIdentifier: 'urn:li:comment:(urn:li:share:1,2)' }),
            apiComment(52, 7001, 'Second', { status: 'FAILED', errorMessage: 'The post was not published', errorKind: 'PLATFORM' }),
        ];
        const result: any = await handleListComments({ postId: 555, postEntryId: 7001 }, {});
        assert.deepEqual(calls, [{ method: 'GET', url: '/v1/comments', params: { postId: 7001 } }]);
        assert.deepEqual(JSON.parse(textOf(result)), [
            {
                commentId: 51, postId: 555, postEntryId: 7001, accountId: 1706, platform: 'LINKEDIN', text: 'First',
                status: 'COMPLETED', platformCommentId: 'urn:li:comment:(urn:li:share:1,2)', createdTime: '2026-12-02T10:00:00Z',
            },
            {
                commentId: 52, postId: 555, postEntryId: 7001, accountId: 1706, platform: 'LINKEDIN', text: 'Second',
                status: 'FAILED', error: 'The post was not published', errorKind: 'PLATFORM', createdTime: '2026-12-02T10:00:00Z',
            },
        ]);
    }],
    ['list_comments without postEntryId: one GET per item, all comments together in the order of the items', async () => {
        reset();
        commentsByItem[7101] = [apiComment(61, 7101, 'On LinkedIn')];
        commentsByItem[7103] = [apiComment(63, 7103, 'In chat 2'), apiComment(64, 7103, 'In chat 2 again')];
        const result: any = await handleListComments({ postId: 556 }, {});
        assert.deepEqual(calls, [
            { method: 'GET', url: '/v1/posts/556' },
            { method: 'GET', url: '/v1/comments', params: { postId: 7101 } },
            { method: 'GET', url: '/v1/comments', params: { postId: 7102 } },
            { method: 'GET', url: '/v1/comments', params: { postId: 7103 } },
        ]);
        assert.deepEqual(JSON.parse(textOf(result)).map((c: any) => [c.commentId, c.postEntryId]), [[61, 7101], [63, 7103], [64, 7103]]);
    }],
    ['list_comments: no comments is a sentence, not an error', async () => {
        reset();
        const whole: any = await handleListComments({ postId: 555 }, {});
        assert.equal(whole.isError, undefined);
        assert.equal(textOf(whole), 'No comments were added through PostPulse under post 555.');
        const item: any = await handleListComments({ postId: 555, postEntryId: 7001 }, {});
        assert.equal(textOf(item), 'No comments were added through PostPulse under item 7001.');
    }],
    ['list_comments: an error of the post or of one item reaches the agent, without a partial list', async () => {
        reset();
        const post: any = await handleListComments({ postId: 404 }, {});
        assert.equal(post.isError, true);
        assert.match(textOf(post), /status code 404/);

        reset();
        commentsByItem[7101] = [apiComment(61, 7101, 'On LinkedIn')];
        failures['GET comments 7102'] = { status: 404, data: { error: 'Post 7102 not found. Pass the id of a post (publications[].posts[].id), not of a schedule' } };
        const item: any = await handleListComments({ postId: 556 }, {});
        assert.equal(item.isError, true);
        assert.equal(textOf(item), `Error: Request failed with status code 404 ${JSON.stringify(failures['GET comments 7102'].data)}`);
    }],
    ['delete_comment: one DELETE without deleteFromPlatform, and the answer says a published comment stays on the platform', async () => {
        reset();
        const result: any = await handleDeleteComment({ commentId: 51 }, {});
        assert.equal(result.isError, undefined);
        // Axios leaves an undefined parameter out of the URL, so the request is DELETE /v1/comments/51 as it is.
        assert.deepEqual(calls, [{ method: 'DELETE', url: '/v1/comments/51', params: { deleteFromPlatform: undefined } }]);
        assert.equal(textOf(result), 'Comment 51 is deleted from PostPulse. If it was published, it stays on the platform.');

        reset();
        const asFalse: any = await handleDeleteComment({ commentId: 51, deleteFromPlatform: false }, {});
        assert.deepEqual(calls, [{ method: 'DELETE', url: '/v1/comments/51', params: { deleteFromPlatform: false } }]);
        assert.equal(textOf(asFalse), textOf(result));
    }],
    ['delete_comment: deleteFromPlatform reaches the API, and the answer does not claim where the comment was', async () => {
        reset();
        const result: any = await handleDeleteComment({ commentId: 51, deleteFromPlatform: true }, {});
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls, [{ method: 'DELETE', url: '/v1/comments/51', params: { deleteFromPlatform: true } }]);
        assert.equal(textOf(result), 'Comment 51 is deleted from PostPulse, and from the platform if it was published there.');
    }],
    ['delete_comment: every refusal reaches the agent with its code, and the description explains each code', async () => {
        const refusals = [
            { status: 409, data: { error: 'Comment 51 is being published; try again in a minute', code: 'comment_in_progress' } },
            { status: 400, data: { error: 'Can\'t delete the published comment on Threads; delete it without deleteFromPlatform to remove it from PostPulse only', code: 'platform_deletion_not_supported', platforms: ['THREADS'] } },
            { status: 502, data: { error: 'Failed to delete the comment on LinkedIn, nothing was deleted in PostPulse and retrying is safe: 500 Internal Server Error', code: 'platform_deletion_failed', platform: 'LINKEDIN', publicationId: 50 } },
            { status: 404, data: { error: 'Comment 51 not found' } },
        ];
        for (const refusal of refusals) {
            for (const deleteFromPlatform of [undefined, true]) {
                reset();
                failures.DELETE = refusal;
                const result: any = await handleDeleteComment({ commentId: 51, deleteFromPlatform }, {});
                assert.equal(result.isError, true);
                assert.equal(textOf(result), `Error: Request failed with status code ${refusal.status} ${JSON.stringify(refusal.data)}`);
            }
            if ('code' in refusal.data) {
                assert.match(deleteCommentTool.description, new RegExp(`error code ${refusal.data.code}\\b`, 'i'));
            }
        }
    }],
    ['delete_comment: the description asks for the user\'s confirmation before deleting on the platform', async () => {
        assert.match(deleteCommentTool.description, /deleteFromPlatform: true also deletes a published comment on the social network/);
        assert.match(deleteCommentTool.description, /cannot be undone: tell the user which comment will be deleted and get their confirmation first/);
        // As delete_post: what is published stays on the platform by default, and the agent says so
        assert.match(deleteCommentTool.description, /By default a published comment stays on the social network, so tell the user/);
        assert.doesNotMatch(deleteCommentTool.description, /comment_published/);
    }],
    ['schemas: ids are coerced and positive, text is required', async () => {
        assert.deepEqual(addCommentTool.inputSchema.parse({ postId: '555', postEntryId: '7001', text: 'Link' }), {
            postId: 555, postEntryId: 7001, text: 'Link',
        });
        assert.equal(addCommentTool.inputSchema.safeParse({ postId: 555 }).success, false);
        assert.equal(addCommentTool.inputSchema.safeParse({ postId: 0, text: 'Link' }).success, false);
        assert.equal(addCommentTool.inputSchema.safeParse({ postId: 555, postEntryId: 0, text: 'Link' }).success, false);
        assert.equal(addCommentTool.inputSchema.safeParse({ postId: null, text: 'Link' }).success, false);
        assert.equal(listCommentsTool.inputSchema.safeParse({ postId: 555, postEntryId: -1 }).success, false);
        assert.deepEqual(listCommentsTool.inputSchema.parse({ postId: '555' }), { postId: 555 });
        assert.deepEqual(deleteCommentTool.inputSchema.parse({ commentId: '51' }), { commentId: 51 });
        assert.equal(deleteCommentTool.inputSchema.safeParse({ commentId: 0 }).success, false);
    }],
    ['delete_comment schema: deleteFromPlatform is a real boolean, so "false" never means true', async () => {
        const { inputSchema } = deleteCommentTool;
        assert.deepEqual(inputSchema.parse({ commentId: 51, deleteFromPlatform: true }), { commentId: 51, deleteFromPlatform: true });
        assert.deepEqual(inputSchema.parse({ commentId: 51, deleteFromPlatform: false }), { commentId: 51, deleteFromPlatform: false });
        for (const value of ['false', 'true', 0, 1, null]) {
            assert.equal(inputSchema.safeParse({ commentId: 51, deleteFromPlatform: value }).success, false, `deleteFromPlatform: ${JSON.stringify(value)}`);
        }
    }],
];

async function run() {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log(`ok - comments: ${name}`);
        } catch (error) {
            failed++;
            console.error(`not ok - comments: ${name}`);
            console.error(error);
        }
    }
    if (failed > 0) {
        process.exit(1);
    }
}

run();
