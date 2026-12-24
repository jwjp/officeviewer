// The parts of spreadsheet number formats that charts use.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const general = (value) => {
  const size = Math.abs(value);
  if (size && (size >= 1e12 || size < 1e-5)) return value.toExponential(2).replace(/\.?0+e/, "e").replace("e", "E");
  return String(Number(value.toPrecision(10)));
};

function dateText(value, code) {
  // Day 60 is the leap day of 1900 that never was.
  const date = new Date(Math.round((value - 25569 + (value < 60 ? 1 : 0)) * 86400000));
  const [year, month, day, hour, minute, second] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  const noon = /am\/pm|a\/p/i.test(code);
  const pad = (number, length) => String(number).padStart(length, "0");
  let before = "";
  return code.replace(/"([^"]*)"|\\(.)|am\/pm|a\/p|y+|m+|d+|h+|s+|./gi, (part, quoted, single, at) => {
    if (quoted !== undefined || single !== undefined) return quoted ?? single;
    const kind = part[0].toLowerCase();
    const { length } = part;
    if (/^a/i.test(part) && length > 1) return hour < 12 ? "AM" : "PM";
    if (kind === "y") return length > 2 ? pad(year, 4) : pad(year % 100, 2);
    if (kind === "d") return length > 3 ? DAYS[date.getUTCDay()] : length === 3 ? DAYS[date.getUTCDay()].slice(0, 3) : pad(day, length);
    if (kind === "h") before = "h";
    if (kind === "h") return pad(noon ? hour % 12 || 12 : hour, length);
    if (kind === "s") return pad(second, length);
    if (kind === "m") {
      // After hours or before seconds it stands for minutes.
      const minutes = before === "h" || /^m+[^a-z]*s/i.test(code.slice(at));
      before = "";
      if (minutes) return pad(minute, length);
      return length > 3 ? MONTHS[month] : length === 3 ? MONTHS[month].slice(0, 3) : pad(month + 1, length);
    }
    return part;
  });
}

export function formatValue(value, code = "General") {
  if (!Number.isFinite(value)) return "";
  const sections = code.match(/(?:"[^"]*"|\\.|[^;])+/g) ?? ["General"];
  let section = sections[0];
  let number = value;
  if (value < 0 && sections.length > 1) {
    section = sections[1];
    number = -value;
  } else if (value === 0 && sections.length > 2) section = sections[2];
  section = section.replace(/\[\$([^\]-]*)[^\]]*\]/g, '"$1"').replace(/\[[^\]]*\]/g, "").replace(/_./g, " ").replace(/\*./g, "");
  if (/^\s*(general|standard)\s*$/i.test(section)) return general(number);
  const bare = section.replace(/"[^"]*"|\\./g, "");
  if (/[ymdhs]/i.test(bare) && !/[0#]/.test(bare)) return dateText(value, section).trim();
  if (/general/i.test(bare)) return section.replace(/"([^"]*)"/g, "$1").replace(/general/i, general(number));
  if (!/[0#?]/.test(bare)) return section.replace(/"([^"]*)"|\\(.)/g, (_, quoted, single) => quoted ?? single).trim();

  const digits = /[0#?][0#?,]*(?:\.[0#?]*)?,*(?:E[+-]0+)?/i.exec(bare)?.[0] ?? "0";
  if (bare.includes("%")) number *= 100;
  const shrink = /,+(?=$|[^0#?,])/.exec(digits)?.[0].length ?? 0;
  number /= 1000 ** shrink;
  const [whole, part = ""] = digits.replace(/,+$/, "").split(/E/i)[0].split(".");
  const [most, least] = [part.length, part.replace(/[#?]/g, "").length];
  let text;
  if (/E/i.test(digits)) {
    const [base, power] = Math.abs(number).toExponential(most).split("e");
    text = `${base}E${power[0]}${power.slice(1).padStart(/0+$/.exec(digits)[0].length, "0")}`;
  } else {
    text = Math.abs(number).toFixed(Math.min(most, 20));
    if (most > least) text = text.replace(new RegExp(`\\.?0{1,${most - least}}$`), (zeros) => (zeros[0] === "." && least ? zeros : ""));
    let [front, back] = text.split(".");
    front = front.padStart((whole.match(/0/g) ?? []).length, "0");
    if (!/0/.test(whole) && front === "0") front = "";
    if (whole.includes(",")) front = front.replace(/\B(?=(\d{3})+$)/g, ",");
    text = back ? `${front}.${back}` : front;
  }
  if (number < 0 && /[1-9]/.test(text)) text = `-${text}`;
  let placed = false;
  return section.replace(/"([^"]*)"|\\(.)|[0#?][0#?,.]*(?:E[+-]0+)?/gi, (_, quoted, single) => {
    if (quoted !== undefined || single !== undefined) return quoted ?? single;
    if (placed) return "";
    placed = true;
    return text;
  }).trim();
}
