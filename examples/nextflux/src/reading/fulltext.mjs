import { chooseBestArticleCandidate } from "./analyze.mjs";
import { fetchWebDocument } from "./extractors/source.mjs";
import { extractWithMiniflux } from "./extractors/miniflux.mjs";
import { extractTelegramEmbed, telegramPostEmbedUrl } from "./adapters/telegram.mjs";

// Defuddle is large and only needed when a reader asks for full text; keep it
// out of the startup chunk and load it alongside the page request.
const loadDefuddle=()=>import("./extractors/defuddle.mjs");

export async function loadBestFullText({
  article, api, signal,
  fetchSource = (url, options) => fetchWebDocument(url, undefined, options),
}){
  signal?.throwIfAborted();
  const embedUrl = telegramPostEmbedUrl(article?.url);
  const miniflux=extractWithMiniflux({entryId:article.id,api,signal});
  const defuddle=(async()=>{
    // Telegram's public post page only returns a JavaScript widget; the embed
    // document carries the message text and a fresh signed video source.
    const [source,{extractWithDefuddle}]=await Promise.all([
      fetchSource(embedUrl || article.url,{signal}),
      loadDefuddle(),
    ]);
    if (embedUrl) {
      const telegram = extractTelegramEmbed({ html: source?.html, embedUrl });
      if (telegram) return telegram;
    }
    return extractWithDefuddle({...source,signal});
  })();
  const results=await Promise.allSettled([miniflux,defuddle]);
  signal?.throwIfAborted();
  const fulfilled=results.filter(r=>r.status==="fulfilled"&&r.value).map(r=>r.value);
  if(!fulfilled.length){
    const failure=results.find(r=>r.status==="rejected");
    throw failure?.reason||new Error("全文抓取失败。");
  }
  // A successful Telegram embed extraction is authoritative: it is the only
  // candidate guaranteed to carry fresh signed media URLs for the post.
  const telegram=fulfilled.find(c=>c.source==="telegram-embed");
  const selection=chooseBestArticleCandidate(telegram?[telegram]:fulfilled);
  return {
    content:selection.selected.content,
    baseUrl:selection.selected.metadata?.baseUrl||article.url,
    source:selection.selected.source,
    score:selection.selected.score,
    candidates:selection.candidates.map(c=>({source:c.source,score:c.score,textChars:c.analysis.textChars,coverage:c.coverage})),
  };
}
