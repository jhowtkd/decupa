export async function writeBufferFully(
  file: { write(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesWritten: number }> },
  buffer: Uint8Array,
  position: number,
  signal?: AbortSignal,
): Promise<void> {
  let written = 0;
  while (written < buffer.byteLength) {
    signal?.throwIfAborted();
    const result = await file.write(buffer, written, buffer.byteLength - written, position + written);
    if (result.bytesWritten <= 0) throw new Error("não foi possível escrever a parte inteira");
    written += result.bytesWritten;
  }
}
