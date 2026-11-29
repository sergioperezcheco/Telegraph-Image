export async function onRequest(context) {  // Contents of context object  
    const {
        request, // same as existing Worker API    
        env, // same as existing Worker API    
        params, // if filename includes [id] or [[path]]   
        waitUntil, // same as ctx.waitUntil in existing Worker API    
        next, // used for middleware or to fetch assets    
        data, // arbitrary space for passing data between middlewares 
    } = context;

    const url = new URL(request.url);
    let fileUrl = 'https://telegra.ph/' + url.pathname + url.search
    let telegramImageType;
    if (url.pathname.length > 39) {
        const formdata = new FormData();
        formdata.append("file_id", url.pathname);

        const requestOptions = {
            method: "POST",
            body: formdata,
            redirect: "follow"
        };
        // /file/AgACAgEAAxkDAAMDZt1Gzs4W8dQPWiQJxO5YSH5X-gsAAt-sMRuWNelGOSaEM_9lHHgBAAMCAANtAAM2BA.png
        //get the AgACAgEAAxkDAAMDZt1Gzs4W8dQPWiQJxO5YSH5X-gsAAt-sMRuWNelGOSaEM_9lHHgBAAMCAANtAAM2BA
        console.log(url.pathname.split(".")[0].split("/")[2])
        const filePath = await getFilePath(env, url.pathname.split(".")[0].split("/")[2]);
        console.log(filePath)
        fileUrl = `https://api.telegram.org/file/bot${env.TG_Bot_Token}/${filePath}`;  
        if (filePath && /\.jpe?g$/i.test(filePath)) {
            telegramImageType = 'image/jpeg';
        }

    }

    let response = await fetch(fileUrl, {
        method: request.method,
        headers: request.headers,
        body: request.body,
    })
    console.log(response.ok); // true if the response status is 2xx
    console.log(response.status); // 200
    if (response.ok) {
        if (telegramImageType && response.headers.get('Content-Type') === 'application/octet-stream') {
            response = new Response(response.body, response);
            response.headers.set('Content-Type', telegramImageType);
            response.headers.set('Content-Disposition', 'inline');
        }
        // Referer header equal to the admin page
        console.log(url.origin + "/admin")
        if (request.headers.get('Referer') == url.origin + "/admin") {
            //show the image
            return response;
        }

        if (typeof env.img_url == "undefined" || env.img_url == null || env.img_url == "") { } else {
            //check the record from kv
            const record = await env.img_url.getWithMetadata(params.id);
            console.log("record")
            console.log(record)
            if (record.metadata === null) {

            } else {

                //if the record is not null, redirect to the image
                if (record.metadata.ListType == "White") {
                    return response;
                } else if (record.metadata.ListType == "Block") {
                    console.log("Referer")
                    console.log(request.headers.get('Referer'))
                    if (typeof request.headers.get('Referer') == "undefined" || request.headers.get('Referer') == null || request.headers.get('Referer') == "") {
                        return Response.redirect(url.origin + "/block-img.html", 302)
                    } else {
                        return Response.redirect("https://static-res.pages.dev/teleimage/img-block-compressed.png", 302)
                    }

                } else if (record.metadata.Label == "adult") {
                    if (typeof request.headers.get('Referer') == "undefined" || request.headers.get('Referer') == null || request.headers.get('Referer') == "") {
                        return Response.redirect(url.origin + "/block-img.html", 302)
                    } else {
                        return Response.redirect("https://static-res.pages.dev/teleimage/img-block-compressed.png", 302)
                    }
                }
                //check if the env variables WhiteList_Mode are set
                console.log("env.WhiteList_Mode:", env.WhiteList_Mode)
                if (env.WhiteList_Mode == "true") {
                    //if the env variables WhiteList_Mode are set, redirect to the image
                    return Response.redirect(url.origin + "/whitelist-on.html", 302);
                } else {
                    //if the env variables WhiteList_Mode are not set, redirect to the image
                    return response;
                }
            }

        }

        //get time
        let time = new Date().getTime();

        let apikey = env.ModerateContentApiKey

        if (typeof apikey == "undefined" || apikey == null || apikey == "") {

            if (typeof env.img_url == "undefined" || env.img_url == null || env.img_url == "") {
                console.log("Not enbaled KV")

            } else {
                //add image to kv
                await env.img_url.put(params.id, "", {
                    metadata: { ListType: "None", Label: "None", TimeStamp: time },
                });

            }
        } else {
            const moderationUrl = new URL('https://api.moderatecontent.com/moderate/');
            moderationUrl.searchParams.set('key', apikey);
            moderationUrl.searchParams.set('url', fileUrl);
            let label;
            try {
                const moderation = await fetch(moderationUrl, { redirect: 'error', signal: AbortSignal.timeout(5000) });
                if (moderation.ok) {
                    label = (await moderation.json())?.rating_label;
                } else {
                    console.warn('Image moderation HTTP status:', moderation.status);
                    await moderation.body?.cancel();
                }
            } catch {
                console.warn('Image moderation request or response failed');
            }
            if (!['everyone', 'teen', 'adult'].includes(label)) {
                if (env.WhiteList_Mode === 'true') {
                    await response.body?.cancel();
                    return Response.redirect(url.origin + '/whitelist-on.html', 302);
                }
                // Retry moderation on a later request by serving no cacheable response or KV verdict.
                if (response.headers.get('Content-Type')?.startsWith('image/')) {
                    const fallback = new Response(response.body, response);
                    fallback.headers.set('Cache-Control', 'no-store');
                    fallback.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
                    return fallback;
                }
                await response.body?.cancel();
                return new Response('Image moderation is temporarily unavailable.', {
                    status: 503,
                    headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
                });
            }
            if (env.img_url) {
                await env.img_url.put(params.id, '', {
                    metadata: { ListType: 'None', Label: label, TimeStamp: time },
                });
            }
            if (label === 'adult') {
                await response.body?.cancel();
                const destination = request.headers.get('Referer')
                    ? 'https://static-res.pages.dev/teleimage/img-block-compressed.png'
                    : url.origin + '/block-img.html';
                return Response.redirect(destination, 302);
            }
            if (env.WhiteList_Mode === 'true') {
                await response.body?.cancel();
                return Response.redirect(url.origin + '/whitelist-on.html', 302);
            }

        }
    }
    return response;

}

async function getFilePath(env, file_id) {
    try {
        const url = `https://api.telegram.org/bot${env.TG_Bot_Token}/getFile?file_id=${file_id}`;
        const res = await fetch(url, {
            method: 'GET',
        });

        if (!res.ok) {
            console.error(`HTTP error! status: ${res.status}`);
            return null;
        }

        const responseData = await res.json();
        const { ok, result } = responseData;

        if (ok && result) {
            return result.file_path;
        } else {
            console.error('Error in response data:', responseData);
            return null;
        }
    } catch (error) {
        console.error('Error fetching file path:', error.message);
        return null;
    }
}