import { chooseBestArticleCandidate } from "./analyze.mjs";
import { fetchWebDocument } from "./extractors/source.mjs";
import { extractWithMiniflux } from "./extractors/miniflux.mjs";
import { extractTelegramEmbed, telegramPostEmbedUrl } from "./adapters/telegram.mjs";

// Defuddle is large and only needed when a reader asks for full text; keep it
// out of the startup chunk and load it alongside the page request.
const loadDefuddle=()=>import("./extractors/defuddle.mjs");

function fullTextResult(article, selection) {
  return {
    content:selection.selected.content,
    baseUrl:selection.selected.metadata?.baseUrl||article.url,
    source:selection.selected.source,
    score:selection.selected.score,
    candidates:selection.candidates.map(c=>({source:c.source,score:c.score,textChars:c.analysis.textChars,coverage:c.coverage})),
  };
}

async function fallbackSelection({ article, api, signal, fetchSource, source }) {
  const miniflux=extractWithMiniflux({entryId:article.id,api,signal});
  const defuddle=(async()=>{
    const [document,{extractWithDefuddle}]=await Promise.all([
      source ? Promise.resolve(source) : fetchSource(article.url,{signal}),
      loadDefuddle(),
    ]);
    return extractWithDefuddle({...document,signal});
  })();
  const results=await Promise.allSettled([miniflux,defuddle]);
  signal?.throwIfAborted();
  const fulfilled=results.filter(r=>r.status==="fulfilled"&&r.value).map(r=>r.value);
  if(!fulfilled.length){
    const failure=results.find(r=>r.status==="rejected");
    throw failure?.reason||new Error("全文抓取失败。");
  }
  return chooseBestArticleCandidate(fulfilled);
}

export async function loadBestFullText({
  article, api, signal,
  fetchSource = (url, options) => fetchWebDocument(url, undefined, options),
}){
  signal?.throwIfAborted();
  const embedUrl = telegramPostEmbedUrl(article?.url);
  if (embedUrl) {
    // Telegram's public post page only returns a JavaScript widget; the embed
    // document carries the message text and fresh signed media. Once it
    // parses, it is authoritative and the slower Miniflux/Defuddle candidates
    // are not needed. Anything else falls back to the normal comparison.
    let source = null;
    try {
      source = await fetchSource(embedUrl,{signal});
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    signal?.throwIfAborted();
    if (source) {
      const telegram = extractTelegramEmbed({ html: source.html, embedUrl });
      if (telegram) return fullTextResult(article, chooseBestArticleCandidate([telegram]));
    }
    return fullTextResult(article, await fallbackSelection({ article, api, signal, fetchSource, source }));
  }
  return fullTextResult(article, await fallbackSelection({ article, api, signal, fetchSource, source: null }));
}
