// Windows character sets, as fonts name them in RTF files and metafiles.
export const CHARSETS = { 0: 1252, 77: 10000, 128: 932, 129: 949, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250 };
const ENCODINGS = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 866: "ibm866", 874: "windows-874", 10000: "macintosh", 65001: "utf-8" };

export function decoderFor(page) {
  try {
    return new TextDecoder(ENCODINGS[page] ?? `windows-${page}`);
  } catch { /* Not a code page browsers know. */
    return new TextDecoder("windows-1252");
  }
}
