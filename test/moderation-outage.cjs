const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

describe('image moderation', function () {
    let onRequest;

    before(async function () {
        const source = await readFile(path.join(__dirname, '../functions/file/[id].js'));
        ({ onRequest } = await import(`data:text/javascript;base64,${source.toString('base64')}`));
    });

    const photo = 'AgAC' + 'a'.repeat(64) + '.png';
    const archivedPhoto = '01234567890123456789.png';
    const image = 'image bytes';

    async function load(review, metadata = null, id = photo, whiteListMode = undefined) {
        const originalFetch = globalThis.fetch;
        const writes = [];
        let reviews = 0;
        globalThis.fetch = async function (input) {
            const url = new URL(input);
            if (url.hostname === 'api.telegram.org' && url.pathname.endsWith('/getFile')) {
                return Response.json({ ok: true, result: { file_path: 'photos/example.jpg' } });
            }
            if (url.hostname === 'api.telegram.org') {
                return new Response(image, {
                    headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' },
                });
            }
            if (url.hostname === 'telegra.ph') {
                return new Response(image, { headers: { 'Content-Type': 'image/png' } });
            }
            assert.equal(url.hostname, 'api.moderatecontent.com');
            reviews++;
            return review();
        };
        try {
            const response = await onRequest({
                request: new Request(`https://images.example/file/${id}`),
                params: { id },
                env: {
                    TG_Bot_Token: 'test-placeholder',
                    ModerateContentApiKey: 'test-placeholder',
                    WhiteList_Mode: whiteListMode,
                    img_url: {
                        getWithMetadata: async () => ({ metadata }),
                        put: async (_id, _value, options) => writes.push(options.metadata),
                    },
                },
            });
            return { response, writes, reviews };
        } finally {
            globalThis.fetch = originalFetch;
        }
    }

    for (const [name, review] of [
        ['TLS error response', () => new Response('error code: 525\n', { status: 525 })],
        ['invalid JSON', () => new Response('<html>bad gateway</html>')],
        ['missing moderation label', () => Response.json({ error: 'Invalid key' })],
        ['failed request', () => { throw new Error('connection failed'); }],
    ]) {
        it(`serves an uncached image without recording approval on ${name}`, async function () {
            const { response, writes, reviews } = await load(review);
            assert.equal(response.status, 200);
            assert.equal(await response.text(), image);
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            assert.equal(response.headers.get('Cloudflare-CDN-Cache-Control'), 'no-store');
            assert.equal(writes.length, 0);
            assert.equal(reviews, 1);
        });
    }

    it('continues enforcing the whitelist and existing block records during a moderation outage', async function () {
        const unavailable = () => new Response('error code: 525', { status: 525 });
        const pending = await load(unavailable, null, photo, 'true');
        assert.equal(pending.response.status, 302);
        assert.equal(pending.response.headers.get('Location'), 'https://images.example/whitelist-on.html');
        assert.equal(pending.writes.length, 0);
        for (const metadata of [{ ListType: 'Block' }, { ListType: 'None', Label: 'adult' }]) {
            const blocked = await load(unavailable, metadata);
            assert.equal(blocked.response.status, 302);
            assert.equal(blocked.response.headers.get('Location'), 'https://images.example/block-img.html');
            assert.equal(blocked.reviews, 0);
        }
    });

    it('serves reviewed images while the moderation service is offline', async function () {
        for (const [id, metadata] of [[photo, { ListType: 'White' }], [archivedPhoto, { ListType: 'None', Label: 'everyone' }]]) {
            const { response, reviews } = await load(() => assert.fail('unexpected moderation request'), metadata, id);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('Content-Type'), id === photo ? 'image/jpeg' : 'image/png');
            assert.equal(response.headers.get('Content-Disposition'), id === photo ? 'inline' : null);
            assert.equal(await response.text(), image);
            assert.equal(reviews, 0);
        }
    });

    it('blocks an adult-rated image on the first request', async function () {
        const { response, writes } = await load(() => Response.json({ rating_label: 'adult' }));
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('Location'), 'https://images.example/block-img.html');
        assert.equal(writes[0].Label, 'adult');
    });

    it('returns and stores a successfully reviewed image', async function () {
        const { response, writes } = await load(() => Response.json({ rating_label: 'everyone' }));
        assert.equal(response.status, 200);
        assert.equal(await response.text(), image);
        assert.equal(writes[0].Label, 'everyone');
    });
});
