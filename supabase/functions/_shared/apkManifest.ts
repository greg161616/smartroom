const ZIP_END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP_CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const ZIP_LOCAL_FILE_HEADER = 0x04034b50;
const NO_STRING = 0xffffffff;
const MAX_MANIFEST_SIZE = 4 * 1024 * 1024;
const MAX_CENTRAL_DIRECTORY_SIZE = 16 * 1024 * 1024;

export type AndroidApkMetadata = {
  packageName: string;
  versionName: string;
  versionCode: number;
  minSdkVersion: number;
};

function u16(view: DataView, offset: number) {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number) {
  return view.getUint32(offset, true);
}

async function extractManifest(apk: Uint8Array) {
  const view = new DataView(apk.buffer, apk.byteOffset, apk.byteLength);
  const searchStart = Math.max(0, apk.byteLength - 22 - 0xffff);
  let endOffset = -1;
  for (let offset = apk.byteLength - 22; offset >= searchStart; offset -= 1) {
    if (u32(view, offset) === ZIP_END_OF_CENTRAL_DIRECTORY) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error('APK ZIP directory is missing.');

  const entryCount = u16(view, endOffset + 10);
  let entryOffset = u32(view, endOffset + 16);
  const decoder = new TextDecoder();
  for (let index = 0; index < entryCount; index += 1) {
    if (u32(view, entryOffset) !== ZIP_CENTRAL_DIRECTORY_ENTRY) {
      throw new Error('APK ZIP directory is corrupt.');
    }
    const method = u16(view, entryOffset + 10);
    const compressedSize = u32(view, entryOffset + 20);
    const uncompressedSize = u32(view, entryOffset + 24);
    const nameLength = u16(view, entryOffset + 28);
    const extraLength = u16(view, entryOffset + 30);
    const commentLength = u16(view, entryOffset + 32);
    const localOffset = u32(view, entryOffset + 42);
    const name = decoder.decode(apk.subarray(entryOffset + 46, entryOffset + 46 + nameLength));
    if (name === 'AndroidManifest.xml') {
      if (u32(view, localOffset) !== ZIP_LOCAL_FILE_HEADER) {
        throw new Error('APK manifest ZIP entry is corrupt.');
      }
      const localNameLength = u16(view, localOffset + 26);
      const localExtraLength = u16(view, localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = apk.subarray(dataOffset, dataOffset + compressedSize);
      if (compressed.byteLength !== compressedSize) throw new Error('APK manifest is truncated.');
      return decodeManifestEntry(compressed, method, uncompressedSize);
    }
    entryOffset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error('APK does not contain AndroidManifest.xml.');
}

async function decodeManifestEntry(compressed: Uint8Array, method: number, uncompressedSize: number) {
  if (uncompressedSize > MAX_MANIFEST_SIZE || compressed.byteLength > MAX_MANIFEST_SIZE) {
    throw new Error('APK manifest exceeds the supported size limit.');
  }
  let manifest: Uint8Array;
  if (method === 0) {
    manifest = compressed;
  } else if (method === 8) {
    const compressedCopy = new Uint8Array(new ArrayBuffer(compressed.byteLength));
    compressedCopy.set(compressed);
    const stream = new Blob([compressedCopy.buffer])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    manifest = new Uint8Array(await new Response(stream).arrayBuffer());
  } else {
    throw new Error('APK manifest uses an unsupported compression method.');
  }
  if (manifest.byteLength !== uncompressedSize) throw new Error('APK manifest integrity check failed.');
  return manifest;
}

function parseStringPool(bytes: Uint8Array, view: DataView, offset: number, size: number) {
  const stringCount = u32(view, offset + 8);
  const flags = u32(view, offset + 16);
  const stringsStart = u32(view, offset + 20);
  const utf8 = (flags & 0x100) !== 0;
  const strings: string[] = [];

  for (let index = 0; index < stringCount; index += 1) {
    let stringOffset = offset + stringsStart + u32(view, offset + u16(view, offset + 2) + index * 4);
    if (stringOffset >= offset + size) throw new Error('APK manifest string pool is corrupt.');
    let byteLength: number;
    if (utf8) {
      const firstLength = bytes[stringOffset++];
      const charLength = firstLength & 0x80
        ? ((firstLength & 0x7f) << 8) | bytes[stringOffset++]
        : firstLength;
      const firstByteLength = bytes[stringOffset++];
      byteLength = firstByteLength & 0x80
        ? ((firstByteLength & 0x7f) << 8) | bytes[stringOffset++]
        : firstByteLength;
      if (charLength < 0) throw new Error('APK manifest string length is invalid.');
      strings.push(new TextDecoder().decode(bytes.subarray(stringOffset, stringOffset + byteLength)));
    } else {
      const firstLength = u16(view, stringOffset);
      stringOffset += 2;
      const charLength = firstLength & 0x8000
        ? ((firstLength & 0x7fff) << 16) | u16(view, stringOffset)
        : firstLength;
      if (firstLength & 0x8000) stringOffset += 2;
      byteLength = charLength * 2;
      strings.push(new TextDecoder('utf-16le').decode(bytes.subarray(stringOffset, stringOffset + byteLength)));
    }
  }
  return strings;
}

function parseAndroidManifest(manifest: Uint8Array): AndroidApkMetadata {
  const bytes = new Uint8Array(manifest.buffer, manifest.byteOffset, manifest.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || u16(view, 0) !== 0x0003 || u32(view, 4) !== bytes.byteLength) {
    throw new Error('APK Android manifest has an invalid binary XML header.');
  }

  let strings: string[] = [];
  let packageName = '';
  let versionName = '';
  let versionCode = 0;
  let minSdkVersion = 1;
  for (let offset = 8; offset + 8 <= bytes.byteLength;) {
    const type = u16(view, offset);
    const headerSize = u16(view, offset + 2);
    const chunkSize = u32(view, offset + 4);
    if (headerSize < 8 || chunkSize < headerSize || offset + chunkSize > bytes.byteLength) {
      throw new Error('APK Android manifest contains a malformed XML chunk.');
    }
    if (type === 0x0001) {
      strings = parseStringPool(bytes, view, offset, chunkSize);
    } else if (type === 0x0102 && strings.length) {
      const elementName = strings[u32(view, offset + 20)];
      if (elementName === 'manifest' || elementName === 'uses-sdk') {
        const attributeStart = u16(view, offset + 24);
        const attributeSize = u16(view, offset + 26);
        const attributeCount = u16(view, offset + 28);
        if (attributeSize < 20) throw new Error('APK manifest attributes are malformed.');
        const attributesOffset = offset + 16 + attributeStart;
        for (let index = 0; index < attributeCount; index += 1) {
          const attributeOffset = attributesOffset + index * attributeSize;
          const name = strings[u32(view, attributeOffset + 4)];
          const rawValue = u32(view, attributeOffset + 8);
          const valueType = bytes[attributeOffset + 15];
          const data = u32(view, attributeOffset + 16);
          const value = rawValue !== NO_STRING
            ? strings[rawValue]
            : valueType === 0x03
              ? strings[data]
              : String(data);
          if (elementName === 'manifest') {
            if (name === 'package') packageName = value;
            if (name === 'versionName') versionName = value;
            if (name === 'versionCode') versionCode = Number(value);
          } else if (name === 'minSdkVersion') {
            minSdkVersion = Number(value);
          }
        }
      }
    }
    offset += chunkSize;
  }

  if (
    !packageName
    || !versionName
    || !Number.isSafeInteger(versionCode)
    || versionCode < 1
    || !Number.isSafeInteger(minSdkVersion)
    || minSdkVersion < 1
  ) {
    throw new Error('APK manifest is missing valid package or version metadata.');
  }
  return {packageName, versionName, versionCode, minSdkVersion};
}

export async function readAndroidApkMetadata(apk: Uint8Array): Promise<AndroidApkMetadata> {
  return parseAndroidManifest(await extractManifest(apk));
}

export async function readAndroidApkMetadataFromRanges(
  fileSize: number,
  readRange: (start: number, end: number) => Promise<Uint8Array>,
): Promise<AndroidApkMetadata> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 22) {
    throw new Error('APK is too small to contain a ZIP directory.');
  }
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tailStart = fileSize - tailLength;
  const tail = await readRange(tailStart, fileSize - 1);
  if (tail.byteLength !== tailLength) throw new Error('APK ZIP directory tail is truncated.');
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let endOffset = -1;
  for (let offset = tail.byteLength - 22; offset >= 0; offset -= 1) {
    if (
      u32(tailView, offset) === ZIP_END_OF_CENTRAL_DIRECTORY
      && offset + 22 + u16(tailView, offset + 20) <= tail.byteLength
    ) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error('APK ZIP directory is missing.');

  const diskNumber = u16(tailView, endOffset + 4);
  const directoryDisk = u16(tailView, endOffset + 6);
  const diskEntryCount = u16(tailView, endOffset + 8);
  const entryCount = u16(tailView, endOffset + 10);
  const directorySize = u32(tailView, endOffset + 12);
  const directoryOffset = u32(tailView, endOffset + 16);
  const directoryEndOffset = tailStart + endOffset;
  if (
    diskNumber !== 0
    || directoryDisk !== 0
    || diskEntryCount !== entryCount
    || entryCount === 0xffff
    || entryCount === 0
    || directorySize === 0xffffffff
    || directoryOffset === 0xffffffff
    || directorySize === 0
    || directorySize > MAX_CENTRAL_DIRECTORY_SIZE
    || directoryOffset + directorySize > directoryEndOffset
  ) {
    throw new Error('APK ZIP directory uses unsupported or invalid offsets.');
  }

  const directory = await readRange(directoryOffset, directoryOffset + directorySize - 1);
  if (directory.byteLength !== directorySize) throw new Error('APK ZIP directory is truncated.');
  const directoryView = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const decoder = new TextDecoder();
  let entryOffset = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (entryOffset + 46 > directory.byteLength
      || u32(directoryView, entryOffset) !== ZIP_CENTRAL_DIRECTORY_ENTRY) {
      throw new Error('APK ZIP directory is corrupt.');
    }
    const method = u16(directoryView, entryOffset + 10);
    const compressedSize = u32(directoryView, entryOffset + 20);
    const uncompressedSize = u32(directoryView, entryOffset + 24);
    const nameLength = u16(directoryView, entryOffset + 28);
    const extraLength = u16(directoryView, entryOffset + 30);
    const commentLength = u16(directoryView, entryOffset + 32);
    const localOffset = u32(directoryView, entryOffset + 42);
    const nextEntryOffset = entryOffset + 46 + nameLength + extraLength + commentLength;
    if (nextEntryOffset > directory.byteLength) throw new Error('APK ZIP entry is truncated.');
    const name = decoder.decode(directory.subarray(entryOffset + 46, entryOffset + 46 + nameLength));
    if (name === 'AndroidManifest.xml') {
      if (
        compressedSize > MAX_MANIFEST_SIZE
        || uncompressedSize > MAX_MANIFEST_SIZE
        || localOffset + 30 > fileSize
      ) {
        throw new Error('APK manifest entry has invalid size or offset.');
      }
      const localHeader = await readRange(localOffset, localOffset + 29);
      if (localHeader.byteLength !== 30) throw new Error('APK manifest ZIP entry is truncated.');
      const localView = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
      if (u32(localView, 0) !== ZIP_LOCAL_FILE_HEADER) {
        throw new Error('APK manifest ZIP entry is corrupt.');
      }
      const localNameLength = u16(localView, 26);
      const localExtraLength = u16(localView, 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const dataEndOffset = dataOffset + compressedSize;
      if (!Number.isSafeInteger(dataEndOffset) || dataEndOffset > fileSize) {
        throw new Error('APK manifest data is truncated.');
      }
      const compressed = await readRange(dataOffset, dataEndOffset - 1);
      if (compressed.byteLength !== compressedSize) throw new Error('APK manifest data is truncated.');
      return parseAndroidManifest(await decodeManifestEntry(compressed, method, uncompressedSize));
    }
    entryOffset = nextEntryOffset;
  }
  throw new Error('APK does not contain AndroidManifest.xml.');
}
