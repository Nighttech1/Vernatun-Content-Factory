import { BlobReader, ZipReader, type FileEntry } from "@zip.js/zip.js";

const maxBytes = 8 * 1024 ** 3;
const mimeByExtension: Record<string, string> = {
  mov: "video/quicktime", mp4: "video/mp4", m4v: "video/mp4", mkv: "video/x-matroska",
  webm: "video/webm", avi: "video/x-msvideo",
  wav: "audio/wav", m4a: "audio/mp4", mp3: "audio/mpeg", ogg: "audio/ogg",
  opus: "audio/ogg", flac: "audio/flac", aac: "audio/aac",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};

export type ZipSource = { name: string; size: number; mime: string; entry: FileEntry };

async function isOggRecording(entry: FileEntry) {
  const prefix = new Uint8Array(4);
  let count = 0;
  const done = new Error("Read Ogg signature");
  try {
    await entry.getData(new WritableStream<Uint8Array>({
      write(chunk) {
        const part = chunk.subarray(0, prefix.length - count);
        prefix.set(part, count);
        count += part.length;
        if (count === prefix.length) throw done;
      },
    }), {useWebWorkers: false, preventClose: true});
  } catch (error) {
    if (error !== done) throw error;
  }
  return String.fromCharCode(...prefix) === "OggS";
}

export async function readSourceZip(file: Blob, onSources: (sources: ZipSource[]) => Promise<void>) {
  const reader = new ZipReader(new BlobReader(file));
  try {
    const sources: ZipSource[] = [];
    const recordings: ZipSource[] = [];
    let entries = 0, bytes = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      if (++entries > 512) throw new Error("В ZIP больше 512 записей. Разделите архив.");
      if (entry.directory) continue;
      const path = entry.filename.split(/[\\/]/);
      if (path.some(segment => segment === "__MACOSX" || segment.startsWith("."))) continue;
      const name = path.at(-1)?.replace(/[\x00-\x1f\x7f]/g, "").trim() || "";
      const extension = name.includes(".") ? name.split(".").at(-1)?.toLowerCase() : undefined;
      const size = entry.uncompressedSize;
      let mime = extension && mimeByExtension[extension];
      if (name && !extension && !entry.encrypted && size >= 4 && size <= maxBytes && await isOggRecording(entry)) {
        mime = "audio/ogg";
      }
      if (!mime) continue;
      if (entry.encrypted) throw new Error("Выберите ZIP без пароля.");
      if (!Number.isSafeInteger(size) || size < 1) continue;
      bytes += size;
      if (name.length > 200 || sources.length + recordings.length >= 32 || bytes > maxBytes)
        throw new Error("В одном ZIP допустимо до 32 исходников общим размером до 8 ГиБ. Имя файла до 200 символов.");
      // Existing ZIP resume keys use positions in the list of files recognized by extension.
      (extension ? sources : recordings).push({name, size, mime, entry});
    }
    sources.push(...recordings);
    if (!sources.length) throw new Error("В ZIP нет поддерживаемых видео, фото или аудио.");
    await onSources(sources);
  } finally {
    await reader.close();
  }
}

export async function transferZipSource(
  source: ZipSource, offset: number, chunkSize: number, signal: AbortSignal,
  send: (chunk: Uint8Array<ArrayBuffer>, offset: number) => Promise<void>,
) {
  const buffer = new Uint8Array(chunkSize);
  let filled = 0, produced = 0, uploaded = offset;
  const stream = new WritableStream<Uint8Array>({
    async write(input) {
      signal.throwIfAborted();
      const skip = Math.min(input.length, Math.max(0, offset - produced));
      produced += input.length;
      if (produced > source.size) throw new Error("Размер файла внутри ZIP не совпадает с заявленным.");
      for (let start = skip; start < input.length;) {
        const count = Math.min(chunkSize - filled, input.length - start);
        buffer.set(input.subarray(start, start + count), filled);
        start += count;
        filled += count;
        // Commit the last chunk only after ZIP CRC and length verification.
        if (filled === chunkSize && uploaded + filled < source.size) {
          await send(buffer, uploaded);
          uploaded += filled;
          filled = 0;
        }
      }
    },
  });
  await source.entry.getData(stream, {signal, checkSignature: true, useWebWorkers: false});
  if (produced !== source.size || uploaded + filled !== source.size)
    throw new Error("Файл внутри ZIP повреждён.");
  if (filled) await send(buffer.subarray(0, filled), uploaded);
}
