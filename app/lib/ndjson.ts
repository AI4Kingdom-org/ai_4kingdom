/**
 * 逐行讀取 NDJSON 串流。網路會在任意位置切開資料（一行中間、甚至一個中文字中間），
 * 所以要把未完成的部分留到下一塊再解析，否則被切開的那一行會整行遺失。
 */
export async function readNdjson(body: ReadableStream<Uint8Array>, onData: (data: any) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string) => {
    if (!line.trim()) return;
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      return; // 非 JSON 的行略過
    }
    onData(data);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop() ?? '';
      lines.forEach(parse);
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}
