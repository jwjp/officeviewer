// Page and list numbers in the formats OpenDocument names by example.

const SERIES = {
  "가": "가나다라마바사아자차카타파하",
  "ㄱ": "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ",
  "①": "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳",
  "一": "一二三四五六七八九十",
};

function letters(number) {
  let text = "";
  for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    text = String.fromCharCode(97 + ((rest - 1) % 26)) + text;
  }
  return text;
}

function roman(number) {
  const parts = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let rest = number;
  let text = "";
  for (const [value, sign] of parts) {
    while (rest >= value) {
      text += sign;
      rest -= value;
    }
  }
  return text;
}

/** `format` is ODF's style:num-format, such as "1", "a", "I" or "가, 나, 다, ...". */
export function formatNumber(number, format) {
  if (!format) return "";
  if (number < 1 || number > 5000) return String(number);
  if (format === "a") return letters(number);
  if (format === "A") return letters(number).toUpperCase();
  if (format === "i") return roman(number);
  if (format === "I") return roman(number).toUpperCase();
  if (/^0+1/.test(format)) return String(number).padStart(/^0+1/.exec(format)[0].length, "0");
  return SERIES[format[0]]?.[number - 1] ?? String(number);
}
