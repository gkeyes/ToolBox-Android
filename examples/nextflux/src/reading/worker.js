import { createReadingPipeline } from "./pipeline.mjs";

let current;

function metadataOf(analysis) {
  return { wordCount: analysis.wordCount, titleInBody: analysis.titleInBody };
}

self.addEventListener("message", ({ data }) => {
  try {
    if (data.type === "reading:cancel") {
      if (current && current.id === data.id) current = null;
      return;
    }
    if (data.type === "reading:collect") {
      const pipeline = createReadingPipeline(data);
      const operations = [];
      for (;;) {
        const batch = pipeline.parser.next();
        if (batch.operations.length) operations.push(...batch.operations);
        if (batch.done) break;
      }
      self.postMessage({
        type: "reading:collected",
        id: data.id,
        operations,
        metadata: metadataOf(pipeline.parser.analysis),
      });
      return;
    }
    if (data.type === "reading:start") {
      const pipeline = createReadingPipeline(data);
      current = { id: data.id, parser: pipeline.parser, adapter: pipeline.adapter };
      const batch = current.parser.next();
      batch.metadata = metadataOf(current.parser.analysis);
      self.postMessage({ type: "reading:batch", id: current.id, ...batch });
      if (batch.done) current = null;
      return;
    }
    if (data.type !== "reading:next") return;
    if (!current || data.id !== current.id) return;
    const batch = current.parser.next();
    self.postMessage({ type: "reading:batch", id: current.id, ...batch });
    if (batch.done) current = null;
  } catch {
    const id = data?.id;
    self.postMessage({ type: "reading:error", id, message: "正文安全解析失败，请返回列表重试，或复制链接阅读。" });
    if (current && current.id === id) current = null;
  }
});
